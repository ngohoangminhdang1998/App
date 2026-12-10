/** Best-effort JSON extraction from Claude text (markdown fences, preamble, trailing commas). */

function normalizeSmartQuotes(text: string): string {
  return text
    .replace(/[\u201c\u201d\u201e\u201f]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\u00a0/g, " ");
}

function stripTrailingCommas(json: string): string {
  return json.replace(/,\s*([}\]])/g, "$1");
}

/** First complete `{ … }` object using string-aware brace counting. */
export function extractBalancedJsonObject(text: string, from = 0): string | null {
  const start = text.indexOf("{", from);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escape) escape = false;
      else if (c === "\\") escape = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

function jsonCandidates(text: string): string[] {
  const raw = normalizeSmartQuotes(String(text ?? "").trim());
  const out: string[] = [];
  if (raw) out.push(raw);
  for (const m of raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const inner = m[1]?.trim();
    if (inner) out.push(inner);
  }
  for (let pos = 0; pos < raw.length; ) {
    const block = extractBalancedJsonObject(raw, pos);
    if (!block) break;
    out.push(block);
    pos = raw.indexOf(block, pos) + block.length;
  }
  return [...new Set(out)];
}

function tryParse(candidate: string): unknown {
  const attempts = [candidate, stripTrailingCommas(candidate)];
  let last: Error | undefined;
  for (const s of attempts) {
    try {
      return JSON.parse(s);
    } catch (err) {
      last = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw last ?? new Error("JSON.parse failed");
}

/** Last resort when JSON is broken but "key": "value" pairs are still visible. */
export function salvageJsonObject(text: string, stringKeys: string[]): Record<string, unknown> | null {
  const raw = String(text ?? "");
  if (!raw.trim()) return null;
  const out: Record<string, unknown> = {};
  for (const key of stringKeys) {
    const m = raw.match(new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`, "i"));
    if (!m) return null;
    try {
      out[key] = JSON.parse(`"${m[1]}"`);
    } catch {
      out[key] = m[1].replace(/\\n/g, "\n");
    }
  }
  return out;
}

export function parseClaudeJson(text: string, step?: string): unknown {
  const label = step ? `${step}: Claude did not return valid JSON.` : "Claude did not return valid JSON.";
  const candidates = jsonCandidates(text);
  let lastErr: Error | undefined;
  for (const c of candidates) {
    try {
      return tryParse(c);
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }
  const preview = normalizeSmartQuotes(String(text ?? ""))
    .trim()
    .slice(0, 240)
    .replace(/\s+/g, " ");
  const detail = lastErr?.message ? ` (${lastErr.message})` : "";
  throw new Error(`${label}${preview ? ` Response starts: ${preview}…` : ""}${detail}`);
}