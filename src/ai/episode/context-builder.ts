import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_DIR } from "../../chrome.js";
import { getFilmSeries, listFilmSeries } from "../../film-series.js";
import { getSeriesCreative, type SeriesCreativeRecord } from "../series-memory.js";
import { nextEpisodeNo } from "../../film-episode.js";

const LOOKS_FILE = join(HOME_DIR, "characters.json");

export type EpisodeIdeasInput = {
  topic?: string;
  situation?: string;
  character_focus?: string;
  instructions?: string;
  ending?: string;
  constraints?: string;
};

export type BuiltEpisodeContext = {
  series: { id: string; no: string; name: string };
  creative: SeriesCreativeRecord;
  characters: { name: string; look?: string; voice?: string; bible?: string }[];
  next_episode_no: number;
  episode_summaries: { episode_no: number; title: string; synopsis: string; status: string }[];
  guided?: EpisodeIdeasInput;
};

function loadCharacterLooks(): Record<string, { look?: string; voice?: string }> {
  try {
    if (!existsSync(LOOKS_FILE)) return {};
    return JSON.parse(readFileSync(LOOKS_FILE, "utf8")) as Record<string, { look?: string; voice?: string }>;
  } catch {
    return {};
  }
}

export function buildEpisodeContext(seriesId: string, guided?: EpisodeIdeasInput): BuiltEpisodeContext {
  const id = String(seriesId || "").trim();
  const series = getFilmSeries(id);
  if (!series) {
    const names = listFilmSeries().map((s) => s.name).slice(0, 5);
    throw new Error(
      names.length
        ? `Film Series not found. Save the series in Studio first. Known: ${names.join(", ")}`
        : "Film Series not found. Save the series in Studio first.",
    );
  }
  const creative = getSeriesCreative(id);
  const looks = loadCharacterLooks();
  const bibleNames = new Set(creative.characters.map((c) => c.name.toLowerCase()));
  const characters: BuiltEpisodeContext["characters"] = [];
  for (const [key, entry] of Object.entries(looks)) {
    const name = key;
    const bible = creative.characters.find((c) => c.name.toLowerCase() === name.toLowerCase());
    characters.push({
      name: bible?.name ?? name,
      look: typeof entry === "string" ? entry : entry.look,
      voice: typeof entry === "object" ? entry.voice : undefined,
      bible: bible
        ? [bible.personality, bible.speaking_style, bible.relationships, bible.rules].filter(Boolean).join("; ")
        : undefined,
    });
    bibleNames.delete(name.toLowerCase());
  }
  for (const b of creative.characters) {
    if (bibleNames.has(b.name.toLowerCase())) {
      characters.push({
        name: b.name,
        bible: [b.personality, b.appearance, b.clothing, b.speaking_style, b.relationships, b.rules].filter(Boolean).join("; "),
        voice: b.voice,
      });
    }
  }
  const next_episode_no = nextEpisodeNo(id);
  const episode_summaries = creative.episode_history
    .filter((e) => e.status !== "draft" || e.synopsis)
    .map((e) => ({ episode_no: e.episode_no, title: e.title, synopsis: e.synopsis, status: e.status }))
    .slice(-12);

  if (!creative.bible.premise?.trim()) {
    creative.bible.premise = `Comedy series "${series.name}" (No ${series.no}).`;
  }

  return {
    series: { id: series.id, no: series.no, name: series.name },
    creative,
    characters,
    next_episode_no,
    episode_summaries,
    guided: guided && Object.values(guided).some((v) => String(v || "").trim()) ? guided : undefined,
  };
}

function trimPromptText(s: string | undefined, max: number): string {
  const t = String(s ?? "").trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max)}\n…[trimmed — full text is in Studio Creative bible]`;
}

export function contextJsonForPrompt(ctx: BuiltEpisodeContext): string {
  const bible = ctx.creative.bible;
  const compact = {
    series: ctx.series,
    bible: {
      ...bible,
      premise: trimPromptText(bible.premise, 3200),
      story_rules: trimPromptText(bible.story_rules, 3200),
    },
    continuity: ctx.creative.continuity,
    avoid: (ctx.creative.creative_history ?? [])
      .flatMap((h) => [...(h.situations ?? []), ...(h.avoid_topics ?? []), h.selected ?? ""])
      .filter(Boolean)
      .slice(-25),
    characters: ctx.characters.map((c) => ({
      name: c.name,
      mention: `@${c.name}`,
      look: c.look,
      voice: c.voice,
      notes: c.bible,
    })),
    previous_episodes: ctx.episode_summaries,
    next_episode_no: ctx.next_episode_no,
    guided: ctx.guided,
  };
  return JSON.stringify(compact, null, 2);
}