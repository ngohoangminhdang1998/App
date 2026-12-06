/**
 * Split a TedVerse prompt into plain text and @CHARACTER tags.
 * A tag is @ plus a name of letters, digits, and underscores (DEN, KHOADAUBO), or a
 * known cast name that holds spaces (@Teddy Ngo). An @ inside an email is not a tag.
 *
 * By default each name becomes one Flow mention chip: the first @NAME inside the
 * CHARACTER block when that block exists, otherwise the first @NAME anywhere, and
 * later @NAME stay as the plain name. With everyMention, every @NAME is a chip.
 */

export type PromptSegment = { type: "text"; value: string } | { type: "character"; name: string };

export type MentionOptions = {
  /** Cast names as Flow lists them; lets a mention hold spaces ("@Teddy Ngo"). Longest match wins. */
  knownNames?: string[];
  /** Every @NAME becomes a chip, not only the first per character. */
  everyMention?: boolean;
};

const TAG = /(?:^|[^A-Za-z0-9._%+-])@([\p{L}][\p{L}\p{N}_]*)/gu;
const NAME_CHAR = /[\p{L}\p{N}_]/u;
const TIMELINE = /^\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?s\s*:/;
const TURN_GAP = " || ";
const TURNS_NOTE =
  " SPEAKING TURNS: one voice at a time. Each timed line starts only after the previous speaker has finished. Never overlap.";

type TagHit = { name: string; at: number; end: number };

/** Prompt-template tokens (e.g. "For EVERY @CHARACTER used…") — not a Flow cast name. */
export function isPlaceholderMention(name: string): boolean {
  const n = name.trim().toLowerCase();
  return n === "character" || n === "characters";
}

function knownNameAt(text: string, from: number, known: string[]): string | null {
  const rest = text.slice(from);
  const lower = rest.toLowerCase();
  for (const name of known) {
    if (!lower.startsWith(name.toLowerCase())) continue;
    const next = rest.charAt(name.length);
    if (next && NAME_CHAR.test(next)) continue;
    return rest.slice(0, name.length);
  }
  return null;
}

function collectTags(text: string, knownNames: string[] = []): TagHit[] {
  const known = [...new Set(knownNames.map((n) => n.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  const hits: TagHit[] = [];
  for (const match of text.matchAll(TAG)) {
    const word = match[1];
    if (!word || match.index == null) continue;
    const at = match.index + match[0].length - word.length - 1;
    const name = knownNameAt(text, at + 1, known) ?? word;
    hits.push({ name, at, end: at + 1 + name.length });
  }
  return hits;
}

/** Line-start CHARACTER: … until the next section header. */
function characterSectionRange(text: string): { start: number; end: number } | null {
  const header = /(?:^|\n)[ \t]*CHARACTER[ \t]*:/i.exec(text);
  if (!header || header.index == null) return null;
  const start = header.index + (header[0].startsWith("\n") ? 1 : 0);
  const after = header.index + header[0].length;
  const next = text.slice(after).search(/\n[ \t]*[A-Z][A-Z0-9 /]{2,40}:/);
  return { start, end: next >= 0 ? after + next : text.length };
}

function chipOffsets(text: string, tags: TagHit[], everyMention = false): Set<number> {
  const section = characterSectionRange(text);
  const chipAt = new Set<number>();
  const claimed = new Set<string>();
  const claim = (tag: TagHit) => {
    if (isPlaceholderMention(tag.name)) return;
    if (everyMention) {
      chipAt.add(tag.at);
      return;
    }
    const key = tag.name.toLowerCase();
    if (claimed.has(key)) return;
    claimed.add(key);
    chipAt.add(tag.at);
  };
  if (section) {
    for (const tag of tags) {
      if (tag.at >= section.start && tag.at < section.end) claim(tag);
    }
  }
  for (const tag of tags) claim(tag);
  return chipAt;
}

export function parsePromptMentions(prompt: string, opts: MentionOptions = {}): PromptSegment[] {
  const text = String(prompt ?? "");
  const tags = collectTags(text, opts.knownNames);
  const chipAt = chipOffsets(text, tags, opts.everyMention);
  const segments: PromptSegment[] = [];
  let cursor = 0;
  for (const tag of tags) {
    if (tag.at > cursor) segments.push({ type: "text", value: text.slice(cursor, tag.at) });
    if (chipAt.has(tag.at)) segments.push({ type: "character", name: tag.name });
    else segments.push({ type: "text", value: text.slice(tag.at, tag.end) });
    cursor = tag.end;
  }
  if (cursor < text.length) segments.push({ type: "text", value: text.slice(cursor) });
  return segments.filter((s) => s.type === "character" || s.value.length > 0);
}

const CHIP = "\u0001";

/** One chip per name, written as a marker. Every later @NAME becomes the plain name, spaces kept. */
function markChips(text: string, opts: MentionOptions = {}): string {
  const tags = collectTags(text, opts.knownNames);
  const chipAt = chipOffsets(text, tags, opts.everyMention);
  let out = "";
  let cursor = 0;
  for (const tag of tags) {
    out += text.slice(cursor, tag.at);
    out += chipAt.has(tag.at) ? `${CHIP}${tag.name}${CHIP}` : text.slice(tag.at, tag.end);
    cursor = tag.end;
  }
  return out + text.slice(cursor);
}

function flattenMarked(text: string): { text: string; cues: number } {
  const parts: string[] = [];
  let cues = 0;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const cue = TIMELINE.test(line);
    if (cue) cues += 1;
    if (cue && parts.length) parts.push(TURN_GAP.trim());
    parts.push(line);
  }
  return { text: parts.join(" ").replace(/[ \t]{2,}/g, " ").trim(), cues };
}

/** Composer text: one chip per character, timeline turns kept apart, no raw newlines (Enter submits). */
export function flowComposerSegments(prompt: string, opts: MentionOptions = {}): PromptSegment[] {
  const flat = flattenMarked(markChips(String(prompt ?? "").replace(/\r\n/g, "\n"), opts));
  const out: PromptSegment[] = [];
  const bits = flat.text.split(CHIP);
  for (let i = 0; i < bits.length; i++) {
    if (i % 2 === 0) {
      if (bits[i]) out.push({ type: "text", value: bits[i] });
    } else if (bits[i]) {
      out.push({ type: "character", name: bits[i] });
    }
  }
  if (flat.cues >= 2) {
    const last = out[out.length - 1];
    if (last?.type === "text") last.value += TURNS_NOTE;
    else out.push({ type: "text", value: TURNS_NOTE.trimStart() });
  }
  return out;
}

/** True when the prompt holds at least one @NAME that would become a chip. */
export function hasCharacterMentions(prompt: string): boolean {
  return collectTags(String(prompt ?? "")).some((t) => !isPlaceholderMention(t.name));
}
