/**
 * TedVerse Prompt Format V3 — on-screen text policy (templates + runtime guard).
 */

export const PROMPT_V3_VISUAL_TEXT_RESTRICTION = `VISUAL TEXT RESTRICTION:
ABSOLUTELY NO TEXT ON SCREEN.

Do not generate any subtitles, captions,
titles, labels, logos, watermarks, signs,
letters, numbers, or written words.

No text on clothing, walls, objects,
phones, computer screens, or backgrounds.

Phone and computer screens must display
blank interfaces without readable text.

Only show characters, environments,
physical objects, and natural actions.

All dialogue must be spoken aloud,
never displayed as text.`;

export const PROMPT_V3_NO_TEXT_FOOTER = "No subtitles, no captions, no text on screen.";

/** V3 speaking pace — keeps clips dialogue-heavy for Flow / Omni talking takes. */
export const PROMPT_V3_DIALOGUE_DENSITY = `DIALOGUE DENSITY:
Spoken Vietnamese must fill more than 80% of the total clip duration (under 20% silence or dead air).
Characters talk almost continuously at a natural Southern Vietnamese pace; no long silent stares, slow walks without speech, or reaction-only beats.
Include enough quoted Vietnamese lines in the DIALOGUE section to fill the full clip; back-to-back lines with only brief pauses between speakers.
Under DIALOGUE, add a SPOKEN TIMELINE with second ranges (e.g. "0.0-1.4s:", "1.4-5.6s:") mapping each quoted line to the clip clock so speech runs 80%+ of the clip.`;

const FOOTER_RE = /\n?\s*No subtitles,\s*no captions,\s*no text on screen\.?\s*$/i;

export function promptHasNoSubtitlesClause(prompt: string): boolean {
  return /no subtitles/i.test(prompt) && /no captions/i.test(prompt);
}

export function promptHasVisualTextRestrictionBlock(prompt: string): boolean {
  return /VISUAL TEXT RESTRICTION/i.test(prompt) && /ABSOLUTELY NO TEXT ON SCREEN/i.test(prompt);
}

/** Full V3 on-screen text policy: restriction block plus closing footer line. */
export function promptHasFullNoTextPolicy(prompt: string): boolean {
  return promptHasVisualTextRestrictionBlock(prompt) && promptHasNoSubtitlesClause(prompt);
}

export function promptHasDialogueDensityBlock(prompt: string): boolean {
  return /DIALOGUE DENSITY\s*:/i.test(prompt) && /80\s*%/i.test(prompt);
}

/**
 * Ensures V3 visual-text policy is present once. Does not rewrite dialogue or other sections.
 * Skips work when both block and footer already exist.
 */
export function ensurePromptVisualTextRestriction(prompt: string): string {
  let t = String(prompt ?? "").replace(/\r\n/g, "\n").trim();
  if (!t) return t;

  const hasBlock = promptHasVisualTextRestrictionBlock(t);
  const hasFooter = FOOTER_RE.test(t) || /\bno subtitles,\s*no captions,\s*no text on screen\b/i.test(t);

  if (hasBlock && hasFooter) return t;

  if (!hasBlock) {
    if (FOOTER_RE.test(t)) {
      t = t.replace(FOOTER_RE, `\n\n${PROMPT_V3_VISUAL_TEXT_RESTRICTION}\n\n${PROMPT_V3_NO_TEXT_FOOTER}`);
    } else {
      t = `${t}\n\n${PROMPT_V3_VISUAL_TEXT_RESTRICTION}`;
    }
  }

  if (!/\bno subtitles,\s*no captions,\s*no text on screen\b/i.test(t)) {
    t = `${t}\n\n${PROMPT_V3_NO_TEXT_FOOTER}`;
  }

  return t.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Ensures V3 dialogue-density instructions are present for V2/V3 script prompts.
 * Skips legacy prompts with no DIALOGUE / LANGUAGE AND AUDIO section.
 */
export function ensurePromptDialogueDensity(prompt: string): string {
  let t = String(prompt ?? "").replace(/\r\n/g, "\n").trim();
  if (!t) return t;
  if (promptHasDialogueDensityBlock(t)) return t;
  const hasDialogueSection = /\bDIALOGUE\s*:/i.test(t) || /\bLANGUAGE AND AUDIO\s*:/i.test(t);
  if (!hasDialogueSection) return t;

  const block = PROMPT_V3_DIALOGUE_DENSITY;
  const dialogueIdx = t.search(/\bDIALOGUE\s*:/i);
  if (dialogueIdx >= 0) {
    const after = t.slice(dialogueIdx);
    const nextSec = after.search(/\n(?=PERFORMANCE\s*:|CAMERA\s*:|AUDIO\s*:|VISUAL TEXT RESTRICTION\s*:|No subtitles)/i);
    if (nextSec > 0) {
      const insertAt = dialogueIdx + nextSec;
      return `${t.slice(0, insertAt)}\n\n${block}${t.slice(insertAt)}`.replace(/\n{3,}/g, "\n\n").trim();
    }
  }
  if (/\bVISUAL TEXT RESTRICTION\s*:/i.test(t)) {
    return t
      .replace(/\bVISUAL TEXT RESTRICTION\s*:/i, `${block}\n\nVISUAL TEXT RESTRICTION:`)
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  return `${t}\n\n${block}`.replace(/\n{3,}/g, "\n\n").trim();
}

/** Google Flow @ tags for "Mẹ bán mắm ruốc, con bán ế" — exact asset names, no plain-text substitutes. */
export const MAM_RUOC_FLOW_CAST = new Set([
  "BAOANHMAMRUOC",
  "DEN",
  "CHIBOCAP",
  "HAIGA",
  "TIN",
  "KHOADAUBO",
  "BALANLOAPHUONG",
  "BATHUDRAMA",
]);

export const PROMPT_V3_VOICE_IDENTITY_LOCK = `STRICT CHARACTER VOICE IDENTITY PRESERVATION:
Use the exact original voice identity associated with each selected Google Flow character asset.
Do not create, replace, reinterpret, or modify the character's established voice.
Do not substitute a different voice.
Do not change the character's perceived gender, vocal age, accent, pitch, timbre, or recognizable voice identity.
Keep the same recognizable character voice across all scenes and episodes.
Only emotional delivery may change according to the scene (happiness, anger, surprise, frustration, sarcasm, excitement, fear, laughter, whispering, shouting).
Emotional performance must never redefine the character's underlying voice identity.
Use the actual selected Google Flow character asset, not a newly invented text-only character.
Do not add invented voice descriptions (for example "deep male voice" or "sweet female voice") that may conflict with the assigned Flow voice.
Prompt-level instruction only — Google's internal voice selection is not guaranteed by text alone.`;

export const PROMPT_V3_COMEDY_SITCOM_SCENE = `COMEDY DIRECTION (Vietnamese family sitcom — "Mẹ bán mắm ruốc, con bán ế"):
Entertainment-first (~80% comedy, ~20% natural product touch). Modern Vietnamese humor: sarcastic banter, misunderstandings, playful arguments, exaggerated-but-believable reactions, expressive faces, spontaneous interruptions, memorable punchlines.
Mắm Ruốc Dì Oanh may appear naturally in the story when it fits a joke — never force ad copy or hard-sell lines into every beat.`;

export const PROMPT_V3_COMEDY_PERFORMANCE_HINT = `Natural Vietnamese comedic timing: brief pauses before punchlines, playful sarcasm, spontaneous conversational overlaps where funny, clear lipsync, expressive but realistic faces and body language — never robotic or stiff ad-read delivery.`;

const VOICE_LOCK_MARKER = /STRICT CHARACTER VOICE IDENTITY PRESERVATION/i;
const COMEDY_SCENE_MARKER = /COMEDY DIRECTION \(Vietnamese family sitcom/i;
const MENTION_TAG = /@([\p{L}][\p{L}\p{N}_]*)/gu;

export function promptHasVoiceIdentityLock(prompt: string): boolean {
  return VOICE_LOCK_MARKER.test(String(prompt ?? ""));
}

export function promptMentionsFlowCast(prompt: string, cast: Set<string> = MAM_RUOC_FLOW_CAST): boolean {
  const text = String(prompt ?? "");
  for (const m of text.matchAll(MENTION_TAG)) {
    const name = (m[1] || "").toUpperCase();
    if (cast.has(name)) return true;
  }
  return false;
}

export function promptHasFlowCharacterMention(prompt: string): boolean {
  for (const m of String(prompt ?? "").matchAll(MENTION_TAG)) {
    const name = (m[1] || "").trim();
    if (name && name.toLowerCase() !== "character" && name.toLowerCase() !== "characters") return true;
  }
  return false;
}

function insertAfterSectionHeader(text: string, section: string, block: string): string {
  const header = new RegExp(`(^|\\n)([ \\t]*${section}[ \\t]*:\\s*\\n)`, "i");
  const m = header.exec(text);
  if (!m || m.index == null) return text;
  const insertAt = m.index + m[0].length;
  return `${text.slice(0, insertAt)}${block}\n\n${text.slice(insertAt)}`.replace(/\n{3,}/g, "\n\n");
}

/** Inserts voice lock under CHARACTER: when the prompt uses @Flow character tags. */
export function ensurePromptVoiceIdentityLock(prompt: string): string {
  let t = String(prompt ?? "").replace(/\r\n/g, "\n").trim();
  if (!t || !promptHasFlowCharacterMention(t) || promptHasVoiceIdentityLock(t)) return t;
  if (!/\bCHARACTER\s*:/i.test(t)) return t;
  return insertAfterSectionHeader(t, "CHARACTER", PROMPT_V3_VOICE_IDENTITY_LOCK);
}

/** Sitcom + product balance when the official mam ruốc cast @ tags appear. */
export function ensurePromptComedySitcom(prompt: string): string {
  let t = String(prompt ?? "").replace(/\r\n/g, "\n").trim();
  if (!t || !promptMentionsFlowCast(t) || COMEDY_SCENE_MARKER.test(t)) return t;
  if (!/\bSCENE\s*:/i.test(t)) return t;
  return insertAfterSectionHeader(t, "SCENE", PROMPT_V3_COMEDY_SITCOM_SCENE);
}

/** Scene-specific performance guidance under PERFORMANCE: (skipped if already present). */
export function ensurePromptComedyPerformance(prompt: string): string {
  let t = String(prompt ?? "").replace(/\r\n/g, "\n").trim();
  if (!t || !/\bPERFORMANCE\s*:/i.test(t)) return t;
  if (/comedic timing/i.test(t) && /sarcasm/i.test(t)) return t;
  if (!promptMentionsFlowCast(t) && !promptHasFlowCharacterMention(t)) return t;

  const perf = /\bPERFORMANCE\s*:\s*\n([\s\S]*?)(?=\n[ \t]*(?:CAMERA|AUDIO|VISUAL TEXT RESTRICTION|DIALOGUE DENSITY)\s*:|$)/i.exec(t);
  if (!perf) {
    return insertAfterSectionHeader(t, "PERFORMANCE", PROMPT_V3_COMEDY_PERFORMANCE_HINT);
  }
  const body = perf[1].trim();
  if (/comedic timing/i.test(body)) return t;
  const merged = body ? `${body}\n${PROMPT_V3_COMEDY_PERFORMANCE_HINT}` : PROMPT_V3_COMEDY_PERFORMANCE_HINT;
  return t.replace(perf[0], `PERFORMANCE:\n${merged}\n`);
}

/** V2/V3 video prompts: voice lock + comedy + existing on-screen-text and dialogue density guards. */
export function ensureFlowVideoPromptEnhancements(prompt: string): string {
  let t = String(prompt ?? "").replace(/\r\n/g, "\n").trim();
  if (!t) return t;
  t = ensurePromptVoiceIdentityLock(t);
  t = ensurePromptComedySitcom(t);
  t = ensurePromptComedyPerformance(t);
  t = ensurePromptVisualTextRestriction(t);
  t = ensurePromptDialogueDensity(t);
  return t.replace(/\n{3,}/g, "\n\n").trim();
}