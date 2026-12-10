import { injectGlobalSafetyContext } from "../../film-safety.js";
import { ensureFlowVideoPromptEnhancements } from "../../film-prompt-text.js";
import { parseFilmScript, type ParseResult } from "../../film-script.js";
import { validateFilmScript, type FilmPolicySummary } from "../../film-policy.js";

export type ScriptValidation = {
  ok: boolean;
  parse: ParseResult;
  policy: FilmPolicySummary;
  errors: string[];
};

export function validateAiEpisodeScript(script: string, sceneSeconds = 6): ScriptValidation {
  const errors: string[] = [];
  const parse = parseFilmScript(script);
  if (!parse.scenes.length) errors.push(parse.warnings[0] ?? "No scenes parsed from script.");
  const policy = validateFilmScript(
    parse.scenes.map((s) => ({
      number: s.number,
      prompt: prepareScenePromptForFlow(s.prompt, sceneSeconds),
    })),
  );
  return { ok: errors.length === 0 && parse.scenes.length > 0, parse, policy, errors };
}

/** Match Studio generation path for V3 video scenes. */
export function prepareScenePromptForFlow(prompt: string, sceneSeconds: number): string {
  let t = String(prompt ?? "").replace(/\r\n/g, "\n").trim();
  t = t.replace(/EXACTLY\s+\[[\d.]+\]\s+SECONDS/gi, `EXACTLY ${sceneSeconds} SECONDS`);
  t = t.replace(/EXACTLY\s+\d+\s+SECONDS/gi, `EXACTLY ${sceneSeconds} SECONDS`);
  t = ensureFlowVideoPromptEnhancements(t);
  t = injectGlobalSafetyContext(t);
  return t;
}