import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { HOME_DIR } from "../../chrome.js";
import { loadClaudeConfig, markClaudeTested, type ClaudeConfig } from "../claude-config.js";

const KEY_FILE = join(HOME_DIR, "claude-key");
const ANTHROPIC_VERSION = "2023-06-01";
const DEFAULT_TIMEOUT_MS = Number(process.env.FLOW_MCP_CLAUDE_TIMEOUT_MS ?? 120_000);

export type ClaudeUsage = { input_tokens: number; output_tokens: number };

export type ClaudeMessageResult = {
  text: string;
  usage: ClaudeUsage;
  model: string;
  stop_reason?: string;
};

export const claudeKey = (): string | undefined => {
  const key = (process.env.ANTHROPIC_API_KEY ?? (existsSync(KEY_FILE) ? readFileSync(KEY_FILE, "utf8") : "")).trim();
  if (!key || key.length < 20 || /^(YOUR|PASTE|<|\$)/i.test(key) || /_KEY|KEY_HERE|EXAMPLE/i.test(key)) return undefined;
  return key;
};

export async function saveClaudeKey(raw: string): Promise<{ saved: true; ending: string }> {
  const key = raw.trim();
  if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key)) {
    throw new Error("That doesn't look like an Anthropic API key. Copy the whole sk-ant-… key from console.anthropic.com, with no spaces.");
  }
  await claudeMessages({
    messages: [{ role: "user", content: "Reply with exactly: OK" }],
    max_tokens: 16,
    keyOverride: key,
    skipTestedMark: true,
  });
  mkdirSync(dirname(KEY_FILE), { recursive: true });
  writeFileSync(KEY_FILE, key, { mode: 0o600 });
  chmodSync(KEY_FILE, 0o600);
  const ending = key.slice(-4);
  markClaudeTested(ending);
  return { saved: true, ending };
}

export function claudePublicStatus(): {
  status: "not_configured" | "not_tested" | "connected";
  config: ClaudeConfig;
  key_ending?: string;
} {
  const config = loadClaudeConfig();
  if (!claudeKey()) return { status: "not_configured", config };
  if (!config.tested_at) return { status: "not_tested", config, key_ending: config.key_ending };
  return { status: "connected", config, key_ending: config.key_ending };
}

export function assertClaudeReadyForGeneration(): void {
  if (!claudeKey()) {
    throw new Error("Claude API key is not configured. Open Settings → Claude AI and save your key, then Test connection.");
  }
  const cfg = loadClaudeConfig();
  if (!cfg.tested_at) {
    throw new Error("Test the Claude connection in Settings before generating episodes.");
  }
}

export async function testClaudeConnection(): Promise<{ ok: true; model: string; usage: ClaudeUsage }> {
  const key = claudeKey();
  if (!key) throw new Error("No Claude API key saved yet.");
  const out = await claudeMessages({
    messages: [{ role: "user", content: "Reply with exactly: OK" }],
    max_tokens: 32,
  });
  markClaudeTested(key.slice(-4));
  return { ok: true, model: out.model, usage: out.usage };
}

type MessageParam = { role: "user" | "assistant"; content: string };

export async function claudeMessages(opts: {
  system?: string;
  messages: MessageParam[];
  max_tokens?: number;
  keyOverride?: string;
  skipTestedMark?: boolean;
}): Promise<ClaudeMessageResult> {
  const key = opts.keyOverride ?? claudeKey();
  if (!key) throw new Error("Claude API key is not configured.");
  const cfg = loadClaudeConfig();
  const max_tokens = Math.min(opts.max_tokens ?? cfg.max_output_tokens, cfg.max_output_tokens);
  const body = {
    model: cfg.model,
    max_tokens,
    system: opts.system,
    messages: opts.messages,
  };

  let lastErr: Error | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
    try {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        signal: controller.signal,
        headers: {
          "content-type": "application/json",
          "x-api-key": key,
          "anthropic-version": ANTHROPIC_VERSION,
        },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as {
        error?: { type?: string; message?: string };
        type?: string;
        content?: { type: string; text?: string }[];
        usage?: { input_tokens?: number; output_tokens?: number };
        model?: string;
        stop_reason?: string;
      };
      if (res.status === 429) {
        lastErr = new Error("Claude rate limit — wait a minute and try again.");
        await sleep(2000 * (attempt + 1));
        continue;
      }
      if (res.status >= 500) {
        lastErr = new Error(`Claude server error (${res.status}). Try again shortly.`);
        await sleep(1500 * (attempt + 1));
        continue;
      }
      if (!res.ok) {
        const msg = data.error?.message ?? `HTTP ${res.status}`;
        throw new Error(`Claude refused the request: ${msg}`);
      }
      const text = (data.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
      if (!text.trim()) throw new Error("Claude returned an empty response.");
      return {
        text,
        usage: {
          input_tokens: data.usage?.input_tokens ?? 0,
          output_tokens: data.usage?.output_tokens ?? 0,
        },
        model: data.model ?? cfg.model,
        stop_reason: data.stop_reason,
      };
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        lastErr = new Error(`Claude request timed out after ${Math.round(DEFAULT_TIMEOUT_MS / 1000)}s.`);
      } else if (err instanceof Error) {
        lastErr = err;
      } else {
        lastErr = new Error(String(err));
      }
      if (attempt < 2 && /rate limit|server error|timed out/i.test(lastErr.message)) continue;
      throw lastErr;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr ?? new Error("Claude request failed.");
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}