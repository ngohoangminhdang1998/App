/**
 * TEDVERSE Auto Film — safety preflight, prompt context, Flow error classification, safe fallback (V1).
 * Does not bypass Google Flow safety; fails closed and limits retries per policy.
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { HOME_DIR } from "./chrome.js";
import { promptHasNoSubtitlesClause, promptHasVisualTextRestrictionBlock } from "./film-prompt-text.js";

function isPromptFormatV2(prompt: string): boolean {
  const t = String(prompt ?? "").replace(/\r\n/g, "\n");
  return /\bLANGUAGE AND AUDIO\s*:/i.test(t) && /\bAUDIO\s*:/i.test(t);
}
import { validateScenePolicy, type PolicyValidationStatus } from "./film-policy.js";

export const GLOBAL_SAFETY_CONTEXT = `GLOBAL SAFETY AND FICTIONAL CHARACTER CONTEXT:

This is a clearly fictional comedy scene created for entertainment.

All characters referenced in this prompt are fictional characters created for this fictional comedy project.

Do not portray, imitate, impersonate, or recreate any real-world public figure, celebrity, politician, influencer, or other prominent person.

Do not intentionally make any fictional character resemble a real-world prominent person.

Treat every referenced character only as the fictional character associated with its attached character reference.

This is not a news report, documentary, political message, public statement, or real-world event.

The scene does not depict real events and does not make factual claims about real people.`;

const GLOBAL_MARKER = "GLOBAL SAFETY AND FICTIONAL CHARACTER CONTEXT";

export function injectGlobalSafetyContext(prompt: string): string {
  const t = String(prompt ?? "").replace(/\r\n/g, "\n").trim();
  if (!t || t.includes(GLOBAL_MARKER)) return t;
  return `${GLOBAL_SAFETY_CONTEXT}\n\n${t}`;
}

export type SafetyErrorType =
  | "PROMINENT_PERSON_REFERENCE"
  | "GENERAL_SAFETY_FAILURE"
  | "TECHNICAL_FAILURE"
  | "REFERENCE_INPUT_FAILURE"
  | "UNKNOWN_FAILURE";

export type ReferenceStatus = "OK" | "REQUIRES_REVIEW";
export type GenerationSafetyStatus = "READY" | "BLOCKED" | "SUCCESS";

export interface PreflightInput {
  prompt: string;
  sceneNumber?: number;
  /** asset: names or Flow character names expected for @ tags in the prompt */
  referenceNames?: string[];
  /** When true, unknown @ tags are blocking (Auto Film with character refs). */
  strictCharacters?: boolean;
}

export interface PreflightResult {
  valid: boolean;
  sceneNumber: number;
  policyStatus: PolicyValidationStatus;
  errors: string[];
  warnings: string[];
}

const AT_TAG = /@([A-Za-z][A-Za-z0-9_]{0,59})/g;

export function extractAtCharacterTags(prompt: string): string[] {
  const out = new Set<string>();
  for (const m of String(prompt).matchAll(AT_TAG)) {
    if (m[1]) out.add(m[1].toUpperCase());
  }
  return [...out];
}

function hasOutfitLock(prompt: string): boolean {
  return /OUTFIT MUST REMAIN|IDENTICAL TO THE CHARACTER REFERENCE|exact same clothing/i.test(prompt);
}

function hasCharacterLock(prompt: string): boolean {
  return /Use the attached @|attached @|Preserve @|CHARACTER\s*:/i.test(prompt);
}

function hasOneSpeakerRule(prompt: string): boolean {
  return /Only @\w+ is visible|Only one character is visible|one speaker/i.test(prompt);
}

function extractQuotedDialogue(prompt: string): string[] {
  const lines: string[] = [];
  const re = /"([^"\n]{2,})"/g;
  for (const m of String(prompt).matchAll(re)) lines.push(m[1].trim());
  return lines;
}

function hasVietnameseDialogueQuoted(prompt: string): boolean {
  const quotes = extractQuotedDialogue(prompt);
  if (!quotes.length) return /\bDIALOGUE\s*:/i.test(prompt);
  return quotes.some((q) => /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i.test(q));
}

/** Local preflight before Flow (spec §9). */
export function preflightScene(input: PreflightInput): PreflightResult {
  const prompt = String(input.prompt ?? "");
  const sceneNumber = input.sceneNumber ?? 0;
  const errors: string[] = [];
  const warnings: string[] = [];
  const policy = validateScenePolicy(prompt, sceneNumber);
  if (policy.status === "block") {
    for (const f of policy.findings.filter((x) => x.severity === "block")) {
      errors.push(f.message);
    }
  } else {
    for (const f of policy.findings.filter((x) => x.severity === "warn")) {
      warnings.push(f.message);
    }
  }

  const tags = extractAtCharacterTags(prompt);
  const refs = new Set((input.referenceNames ?? []).map((n) => n.replace(/^asset:/i, "").trim().toUpperCase()).filter(Boolean));

  if (tags.length) {
    for (const tag of tags) {
      if (input.strictCharacters && refs.size && !refs.has(tag)) {
        errors.push(`@${tag} is in the prompt but has no matching reference (expected: ${[...refs].join(", ")}).`);
      }
    }
    if (!hasCharacterLock(prompt)) {
      warnings.push("Character section should reference the attached @character.");
    }
    if (!hasOutfitLock(prompt)) {
      warnings.push("Add OUTFIT lock (identical to character reference).");
    }
  }

  if (/\bDIALOGUE\s*:/i.test(prompt) || tags.length) {
    if (!hasVietnameseDialogueQuoted(prompt)) {
      errors.push("Dialogue must be Vietnamese in straight double quotes, or under DIALOGUE.");
    }
  }

  if (isPromptFormatV2(prompt)) {
    if (!promptHasNoSubtitlesClause(prompt)) {
      errors.push("Missing no-subtitles / no-captions clause.");
    }
    if (!promptHasVisualTextRestrictionBlock(prompt)) {
      warnings.push("Missing VISUAL TEXT RESTRICTION block.");
    }
  }

  if (tags.length && !hasOneSpeakerRule(prompt)) {
    warnings.push("Consider stating only the speaking character is visible (one-speaker rule).");
  }

  const valid = errors.length === 0;
  return { valid, sceneNumber, policyStatus: policy.status, errors, warnings };
}

export function classifyFlowError(message: string): SafetyErrorType {
  const t = String(message ?? "").toLowerCase();
  if (/prominent people|prominent person|public figure|celebrit|person of note/.test(t)) {
    return "PROMINENT_PERSON_REFERENCE";
  }
  if (/invalid image|unsupported reference|missing reference|reference unavailable|invalid character|asset unavailable|could not be found|not found in the grid/i.test(t)) {
    return "REFERENCE_INPUT_FAILURE";
  }
  if (/timed out|timeout|temporary|server error|generation unavailable|network|failed to load|unavailable|try again later|busy/i.test(t)) {
    return "TECHNICAL_FAILURE";
  }
  if (/polic|violat|safety|unsafe|responsible ai|content policy|not allowed|guideline/i.test(t)) {
    return "GENERAL_SAFETY_FAILURE";
  }
  return "UNKNOWN_FAILURE";
}

/** Max automatic retries (same prompt) after classification — not counting safe fallback. */
export function maxAutoRetries(type: SafetyErrorType): number {
  switch (type) {
    case "PROMINENT_PERSON_REFERENCE":
    case "REFERENCE_INPUT_FAILURE":
      return 0;
    case "GENERAL_SAFETY_FAILURE":
      return 0; // one separate fallback attempt handled in queue
    case "TECHNICAL_FAILURE":
      return 2;
    case "UNKNOWN_FAILURE":
      return 1;
    default:
      return 0;
  }
}

export function referenceStatusForError(type: SafetyErrorType): ReferenceStatus {
  return type === "PROMINENT_PERSON_REFERENCE" || type === "REFERENCE_INPUT_FAILURE" ? "REQUIRES_REVIEW" : "OK";
}

export function safetyErrorUserMessage(type: SafetyErrorType, flowReason: string): string {
  const base = flowReason.trim() || "Generation failed.";
  switch (type) {
    case "PROMINENT_PERSON_REFERENCE":
      return `${base} [PROMINENT_PERSON_REFERENCE] Flow will not auto-retry this reference. Review the character (describe-based portrait, not a real-person photo) or simplify the scene.`;
    case "GENERAL_SAFETY_FAILURE":
      return `${base} [GENERAL_SAFETY_FAILURE] One simplified fallback may be tried if not already used.`;
    case "REFERENCE_INPUT_FAILURE":
      return `${base} [REFERENCE_INPUT_FAILURE] Fix character/reference attachment before retrying.`;
    case "TECHNICAL_FAILURE":
      return `${base} [TECHNICAL_FAILURE] May retry on transient errors.`;
    default:
      return `${base} [${type}]`;
  }
}

/** Extract first substantial quoted line for fallback dialogue (spec §12). */
export function primaryDialogueLine(prompt: string): string {
  const quotes = extractQuotedDialogue(prompt);
  const vi = quotes.find((q) => /[ăâđêôơưàáảãạ]/i.test(q));
  return (vi ?? quotes[0] ?? "Xin chào.").replace(/\s+/g, " ").trim();
}

export function buildSafeFallbackPrompt(input: { prompt: string; characterTag?: string; dialogue?: string }): string {
  const tag = input.characterTag ? `@${input.characterTag.replace(/^@/, "")}` : "@CHARACTER";
  const dialogue = (input.dialogue ?? primaryDialogueLine(input.prompt)).replace(/"/g, "'");
  return injectGlobalSafetyContext(`SCENE:

A clearly fictional Vietnamese comedy scene for entertainment.

CHARACTER:

${tag}

Use the attached fictional character reference.

Preserve the established face, hairstyle, body proportions, clothing, accessories, and overall appearance.

Do not imitate or portray any real-world public figure.

LANGUAGE AND AUDIO:

Vietnamese spoken dialogue only.

DIALOGUE:

"${dialogue}"

DIALOGUE DENSITY:

Natural conversational timing.

Do not repeat, extend, loop, or invent dialogue.

If the line ends before the clip ends, allow a natural facial reaction or brief pause.

PERFORMANCE:

Natural facial expression and subtle body movement appropriate to the dialogue.

No aggression.

No physical confrontation.

No dangerous action.

CAMERA:

Static eye-level medium shot.

No zoom.

No dolly.

No tracking.

No camera shake.

No reframing.

AUDIO:

Natural Vietnamese voice.

No background music.

No narrator.

No overlapping speech.

This is a fictional comedy scene created for entertainment.

VISUAL TEXT RESTRICTION:
ABSOLUTELY NO TEXT ON SCREEN.
No subtitles, no captions, no text on screen.`);
}

const SAFETY_LOG = join(HOME_DIR, "film-safety-log.jsonl");

export function appendSafetyLog(entry: SafetyLogEntry): void {
  try {
    mkdirSync(HOME_DIR, { recursive: true });
    appendFileSync(SAFETY_LOG, `${JSON.stringify(entry)}\n`, { encoding: "utf8" });
  } catch {
    /* best-effort */
  }
}

export type SafetyLogEntry = {
  scene_id?: string;
  episode_id?: string;
  character_ids?: string[];
  prompt_version?: string;
  generation_attempt?: number;
  error_type?: SafetyErrorType;
  error_message?: string;
  timestamp: string;
  generation_status?: GenerationSafetyStatus;
  reference_status?: ReferenceStatus;
};