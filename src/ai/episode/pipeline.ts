import { estimateClaudeCostUsd, loadClaudeConfig } from "../claude-config.js";
import { assertClaudeReadyForGeneration, claudeMessages, type ClaudeUsage } from "../providers/claude.js";
import {
  appendCreativeRound,
  appendEpisodeDraft,
  type SeriesCreativeRecord,
} from "../series-memory.js";
import {
  buildEpisodeContext,
  contextJsonForPrompt,
  type BuiltEpisodeContext,
  type EpisodeIdeasInput,
} from "./context-builder.js";
import { parseClaudeJson, salvageJsonObject } from "../json-parse.js";
import { DIRECTOR_SYSTEM, SCRIPTWRITER_SYSTEM, SHOWRUNNER_SYSTEM } from "./prompts.js";
import { hookFromFilmScript } from "../../film-script.js";
import { validateAiEpisodeScript } from "./validators.js";

export type DraftEpisodeSummary = {
  episode_no?: number;
  title?: string;
  hook?: string;
  synopsis?: string;
};

export type AiEpisodeGenerateArgs = {
  series_id: string;
  mode: "autonomous" | "guided";
  topic?: string;
  situation?: string;
  character_focus?: string;
  instructions?: string;
  ending?: string;
  constraints?: string;
  revision?: string;
  draft_episodes?: DraftEpisodeSummary[];
};

export type AiEpisodeResult = {
  ok: boolean;
  episode_no: number;
  title: string;
  /** Opening hook line for Auto Film (scene 1); from Scriptwriter opening_hook. */
  hook: string;
  synopsis: string;
  selected_concept: string;
  script: string;
  scene_count: number;
  validation: { ok: boolean; errors: string[]; warnings: string[] };
  usage: ClaudeUsage;
  estimated_cost_usd: number;
  model: string;
  creative_note?: string;
};

const SHOWRUNNER_JSON_HINT = `Keys: concepts, selected_concept, selected_title, logline, main_characters, comedy_situations, avoid_repeating, unresolved_hooks (optional).`;
const WRITER_JSON_HINT = `Keys: episode_no, title, synopsis, opening_hook, story_premise, full_story, twist, characters, comedy_beats.`;

function parseJsonStep<T extends Record<string, unknown>>(
  step: string,
  text: string,
  salvageKeys?: string[],
): T {
  try {
    return parseClaudeJson(text, step) as T;
  } catch (err) {
    if (salvageKeys?.length) {
      const salvaged = salvageJsonObject(text, salvageKeys);
      if (salvaged) return salvaged as T;
    }
    throw err;
  }
}

async function claudeJsonStep<T extends Record<string, unknown>>(
  step: string,
  schemaHint: string,
  salvageKeys: string[],
  call: () => Promise<{ text: string; usage: ClaudeUsage; model: string }>,
): Promise<{ data: T; usage: ClaudeUsage; model: string }> {
  let res = await call();
  try {
    return { data: parseJsonStep<T>(step, res.text, salvageKeys), usage: res.usage, model: res.model };
  } catch {
    const repair = await claudeMessages({
      system: `You output ONLY one valid JSON object. No markdown, no code fences, no explanation before or after. Escape every double quote inside string values as \\". ${schemaHint}`,
      messages: [
        {
          role: "user",
          content: `The response below is not valid JSON. Return ONLY the corrected JSON object.\n\n---\n${res.text.slice(0, 14_000)}`,
        },
      ],
      max_tokens: 4096,
    });
    const merged = usageAdd(res.usage, repair.usage);
    return {
      data: parseJsonStep<T>(`${step} (repair)`, repair.text, salvageKeys),
      usage: merged,
      model: repair.model,
    };
  }
}

function extractScript(text: string): string {
  const t = text.trim();
  const fence = t.match(/```(?:text)?\s*([\s\S]*?)```/i);
  if (fence && /===\s*SCENE\s+\d+/i.test(fence[1])) return fence[1].trim();
  const ix = t.search(/===\s*SCENE\s+\d{3}\s*===/i);
  if (ix >= 0) return t.slice(ix).trim();
  return t;
}

function mergeDraftSummaries(ctx: BuiltEpisodeContext, drafts?: DraftEpisodeSummary[]): BuiltEpisodeContext {
  if (!drafts?.length) return ctx;
  const byNo = new Map(ctx.episode_summaries.map((e) => [e.episode_no, e]));
  for (const d of drafts) {
    const no = Number(d.episode_no);
    if (!Number.isFinite(no) || no < 1) continue;
    const synopsis = (d.synopsis || d.hook || "").trim();
    if (!synopsis) continue;
    byNo.set(no, {
      episode_no: no,
      title: (d.title || d.hook || `Episode ${no}`).trim(),
      synopsis,
      status: "draft",
    });
  }
  ctx.episode_summaries = [...byNo.values()].sort((a, b) => a.episode_no - b.episode_no).slice(-20);
  return ctx;
}

function sceneTargetCount(seconds: number): number {
  return Math.min(12, Math.max(4, Math.ceil(seconds / 6)));
}

function usageAdd(a: ClaudeUsage, b: ClaudeUsage): ClaudeUsage {
  return { input_tokens: a.input_tokens + b.input_tokens, output_tokens: a.output_tokens + b.output_tokens };
}

export async function generateAiEpisode(args: AiEpisodeGenerateArgs): Promise<AiEpisodeResult> {
  assertClaudeReadyForGeneration();
  const cfg = loadClaudeConfig();
  const guided: EpisodeIdeasInput | undefined =
    args.mode === "guided"
      ? {
          topic: args.topic,
          situation: args.situation,
          character_focus: args.character_focus,
          instructions: args.instructions,
          ending: args.ending,
          constraints: args.constraints,
        }
      : undefined;

  let ctx = buildEpisodeContext(args.series_id, guided);
  ctx = mergeDraftSummaries(ctx, args.draft_episodes);

  const contextJson = contextJsonForPrompt(ctx);
  const scenesWanted = sceneTargetCount(cfg.target_episode_seconds);
  let usage: ClaudeUsage = { input_tokens: 0, output_tokens: 0 };
  let model = cfg.model;

  // —— Showrunner ——
  const showrunnerUser =
    args.mode === "autonomous"
      ? `Series context JSON:\n${contextJson}\n\nPick the next original episode. Target ${cfg.target_episode_seconds}s total (~${scenesWanted} scenes × 6s). Do not repeat plots or comedy situations already in history.`
      : `Series context JSON:\n${contextJson}\n\nDevelop the user's guided idea into the best episode concept. Target ${cfg.target_episode_seconds}s (~${scenesWanted} scenes). User revision note: ${args.revision?.trim() || "(none)"}`;

  const showStep = await claudeJsonStep<{
    selected_concept?: string;
    selected_title?: string;
    logline?: string;
    concepts?: string[];
    comedy_situations?: string[];
    avoid_repeating?: string;
  }>("Showrunner", SHOWRUNNER_JSON_HINT, ["selected_concept", "selected_title"], () =>
    claudeMessages({
      system: `${SHOWRUNNER_SYSTEM}\n\nReply with ONLY one JSON object. No markdown fences. No text before or after the JSON.`,
      messages: [{ role: "user", content: showrunnerUser }],
      max_tokens: 2048,
    }),
  );
  usage = usageAdd(usage, showStep.usage);
  model = showStep.model;
  const showJson = showStep.data;
  const selectedConcept = String(showJson.selected_concept || showJson.logline || "").trim();
  const titleSeed = String(showJson.selected_title || selectedConcept || `Tập ${ctx.next_episode_no}`).trim();

  // —— Scriptwriter ——
  const writerUser = `Series context:\n${contextJson}\n\nSelected concept: ${selectedConcept}\nWorking title: ${titleSeed}\nEpisode number: ${ctx.next_episode_no}\nWrite the full episode story before scene breakdown.`;
  const writerStep = await claudeJsonStep<{
    title?: string;
    synopsis?: string;
    full_story?: string;
    opening_hook?: string;
    twist?: string;
    comedy_beats?: string[];
  }>("Scriptwriter", WRITER_JSON_HINT, ["title", "synopsis", "opening_hook", "full_story"], () =>
    claudeMessages({
      system: `${SCRIPTWRITER_SYSTEM}\n\nReply with ONLY one JSON object. No markdown fences. In full_story use « » for spoken lines, never raw " characters inside JSON strings.`,
      messages: [{ role: "user", content: writerUser }],
      max_tokens: Math.min(4096, cfg.max_output_tokens),
    }),
  );
  usage = usageAdd(usage, writerStep.usage);
  model = writerStep.model;
  const story = writerStep.data;

  const title = String(story.title || titleSeed).trim();
  const synopsis = String(story.synopsis || showJson.logline || selectedConcept).trim();
  const openingHook = String(story.opening_hook ?? "")
    .replace(/\s+/g, " ")
    .trim();

  // —— Director (V3 script) ——
  const hookBlock = openingHook
    ? `OPENING HOOK (verbatim first spoken line in === SCENE 001 ===):\n"${openingHook}"\n\n`
    : "";
  const directorUser = `Episode ${ctx.next_episode_no}: ${title}\nSynopsis: ${synopsis}\n\n${hookBlock}Story:\n${story.full_story || ""}\n\nTwist: ${story.twist || ""}\n\nWrite exactly ${scenesWanted} scenes (=== SCENE 001 === …) for ~${cfg.target_episode_seconds}s total. Use @mentions from context for characters.`;
  let script = "";
  const director = await claudeMessages({
    system: DIRECTOR_SYSTEM,
    messages: [{ role: "user", content: directorUser }],
    max_tokens: cfg.max_output_tokens,
  });
  usage = usageAdd(usage, director.usage);
  model = director.model;
  script = extractScript(director.text);

  let validation = validateAiEpisodeScript(script, 6);
  if (!validation.ok) {
    const repair = await claudeMessages({
      system: DIRECTOR_SYSTEM,
      messages: [
        { role: "user", content: directorUser },
        { role: "assistant", content: script },
        {
          role: "user",
          content: `The script failed validation. Fix ONLY the script and return the full corrected V3 script text.\nErrors:\n- ${validation.errors.join("\n- ")}\n\nWarnings to heed:\n- ${validation.parse.warnings.slice(0, 8).join("\n- ")}`,
        },
      ],
      max_tokens: cfg.max_output_tokens,
    });
    usage = usageAdd(usage, repair.usage);
    script = extractScript(repair.text);
    validation = validateAiEpisodeScript(script, 6);
  }

  const hook = openingHook || hookFromFilmScript(script).trim();

  const result: AiEpisodeResult = {
    ok: validation.ok,
    episode_no: ctx.next_episode_no,
    title,
    hook,
    synopsis,
    selected_concept: selectedConcept,
    script,
    scene_count: validation.parse.scenes.length,
    validation: {
      ok: validation.ok,
      errors: validation.errors,
      warnings: validation.parse.warnings,
    },
    usage,
    estimated_cost_usd: Math.round(estimateClaudeCostUsd(usage.input_tokens, usage.output_tokens) * 10000) / 10000,
    model,
  };

  if (validation.ok) {
    recordDraftMemory(ctx.creative, args.series_id, result, story, showJson);
  }

  return result;
}

function recordDraftMemory(
  _creative: SeriesCreativeRecord,
  seriesId: string,
  result: AiEpisodeResult,
  story: { full_story?: string; comedy_beats?: string[] },
  showJson: { concepts?: string[]; comedy_situations?: string[]; avoid_repeating?: string },
): void {
  appendEpisodeDraft(seriesId, {
    episode_no: result.episode_no,
    title: result.title,
    synopsis: result.synopsis,
    main_plot: story.full_story?.slice(0, 500),
    characters: [],
    comedy_situations: showJson.comedy_situations ?? story.comedy_beats,
    events: [],
    status: "draft",
  });
  appendCreativeRound(seriesId, {
    concepts: showJson.concepts,
    selected: result.selected_concept,
    situations: showJson.comedy_situations,
    avoid_topics: showJson.avoid_repeating ? [showJson.avoid_repeating] : undefined,
  });
}