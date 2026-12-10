import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_DIR } from "../chrome.js";

/** Override with FLOW_MCP_CLAUDE_MODEL. Default Sonnet 5.5 when unset; account must have access via Models API. */
export const DEFAULT_CLAUDE_MODEL = process.env.FLOW_MCP_CLAUDE_MODEL ?? "claude-sonnet-5-5";

const FILE = join(HOME_DIR, "claude-config.json");

export type ClaudeConfig = {
  model: string;
  max_input_tokens: number;
  max_output_tokens: number;
  target_episode_seconds: number;
  /** ISO time of last successful connection test */
  tested_at?: string;
  key_ending?: string;
};

const DEFAULTS: ClaudeConfig = {
  model: DEFAULT_CLAUDE_MODEL,
  max_input_tokens: 12_000,
  max_output_tokens: 8_192,
  target_episode_seconds: 45,
};

/** USD per million tokens (estimate for budgeting UI). */
export const CLAUDE_PRICE_PER_M = {
  input: Number(process.env.FLOW_MCP_CLAUDE_PRICE_IN_M ?? 3),
  output: Number(process.env.FLOW_MCP_CLAUDE_PRICE_OUT_M ?? 15),
};

export function loadClaudeConfig(): ClaudeConfig {
  try {
    if (!existsSync(FILE)) return { ...DEFAULTS };
    const raw = JSON.parse(readFileSync(FILE, "utf8")) as Partial<ClaudeConfig>;
    return {
      ...DEFAULTS,
      ...raw,
      model: String(raw.model || DEFAULTS.model).trim() || DEFAULTS.model,
      max_input_tokens: clampInt(raw.max_input_tokens, 2000, 100_000, DEFAULTS.max_input_tokens),
      max_output_tokens: clampInt(raw.max_output_tokens, 1024, 16_384, DEFAULTS.max_output_tokens),
      target_episode_seconds: clampInt(raw.target_episode_seconds, 15, 120, DEFAULTS.target_episode_seconds),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveClaudeConfig(patch: Partial<ClaudeConfig>): ClaudeConfig {
  const prev = loadClaudeConfig();
  const next: ClaudeConfig = {
    ...prev,
    ...patch,
    model: patch.model != null ? String(patch.model).trim() || prev.model : prev.model,
    max_input_tokens: patch.max_input_tokens != null ? clampInt(patch.max_input_tokens, 2000, 100_000, prev.max_input_tokens) : prev.max_input_tokens,
    max_output_tokens: patch.max_output_tokens != null ? clampInt(patch.max_output_tokens, 1024, 16_384, prev.max_output_tokens) : prev.max_output_tokens,
    target_episode_seconds:
      patch.target_episode_seconds != null
        ? clampInt(patch.target_episode_seconds, 15, 120, prev.target_episode_seconds)
        : prev.target_episode_seconds,
  };
  mkdirSync(HOME_DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  renameSync(tmp, FILE);
  return next;
}

export function markClaudeTested(keyEnding: string): ClaudeConfig {
  return saveClaudeConfig({ tested_at: new Date().toISOString(), key_ending: keyEnding });
}

export function estimateClaudeCostUsd(inputTokens: number, outputTokens: number): number {
  return (inputTokens / 1_000_000) * CLAUDE_PRICE_PER_M.input + (outputTokens / 1_000_000) * CLAUDE_PRICE_PER_M.output;
}

function clampInt(n: unknown, min: number, max: number, fallback: number): number {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.round(v)));
}