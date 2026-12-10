import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_DIR } from "../chrome.js";
import { loadClaudeConfig, type ClaudeConfig } from "./claude-config.js";
import { claudeKey } from "./providers/claude.js";

const CACHE_FILE = join(HOME_DIR, "claude-models-cache.json");
/** Models list API version (see Anthropic API reference). Messages may use a different version. */
const MODELS_API_VERSION = "2026-10-21";
const FETCH_TIMEOUT_MS = 30_000;

export const PREFERRED_DEFAULT_SONNET = "claude-sonnet-5-5";

/** UI sort priority for TedVerse episode models (API remains source of which IDs exist). */
const PREFERRED_MODEL_ORDER = [
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "claude-opus-5-5",
  "claude-fable-5-2",
] as const;

export type ClaudeModelFamily = "sonnet" | "haiku" | "opus" | "fable";

export type ClaudeModelPublic = {
  id: string;
  display_name: string;
  family: ClaudeModelFamily;
  family_label: string;
  hint: string;
  /** Informational only — not a billing guarantee. */
  pricing_note: string;
  lifecycle: "active";
  is_recommended_default?: boolean;
};

export const FAMILY_LABEL: Record<ClaudeModelFamily, string> = {
  sonnet: "Claude Sonnet",
  haiku: "Claude Haiku",
  opus: "Claude Opus",
  fable: "Claude Fable",
};

/** Per Anthropic docs / platform pricing — estimates for UI only. */
export const FAMILY_PRICING_NOTE: Record<ClaudeModelFamily, string> = {
  sonnet: "est. ~$3 / $15 per 1M input/output tokens",
  haiku: "est. ~$1 / $5 per 1M input/output tokens",
  opus: "est. ~$5 / $25 per 1M input/output tokens",
  fable: "see Anthropic pricing (premium tier)",
};

type CatalogMeta = {
  display_name: string;
  hint: string;
  family: ClaudeModelFamily;
  pricing_note?: string;
};

/** Friendly copy for known episode-writing models; IDs match Anthropic Models API. */
export const MODEL_CATALOG_META: Record<string, CatalogMeta> = {
  "claude-sonnet-5-5": {
    display_name: "Claude Sonnet 5.5",
    family: "sonnet",
    hint: "Recommended for episode writing and creative tasks.",
  },
  "claude-haiku-5-5": {
    display_name: "Claude Haiku 5.5",
    family: "haiku",
    hint: "Fast and cost-efficient for summaries and lightweight tasks.",
  },
  "claude-opus-5-5": {
    display_name: "Claude Opus 5.5",
    family: "opus",
    hint: "Advanced reasoning and complex story development.",
  },
  "claude-fable-5-2": {
    display_name: "Claude Fable 5.2",
    family: "fable",
    hint: "Advanced long-horizon reasoning. Optional advanced model.",
  },
};

const EPISODE_LINES = new Set<string>(["sonnet", "haiku", "opus", "fable"]);

type ApiModel = {
  type?: string;
  id?: string;
  display_name?: string;
  lifecycle?: string;
  line?: string | null;
};

type CacheRow = { fetched_at: string; models: ClaudeModelPublic[]; source: "api" };

function loadCache(): CacheRow | undefined {
  try {
    if (!existsSync(CACHE_FILE)) return undefined;
    const raw = JSON.parse(readFileSync(CACHE_FILE, "utf8")) as CacheRow;
    if (!raw?.fetched_at || !Array.isArray(raw.models)) return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

function saveCache(models: ClaudeModelPublic[]): void {
  mkdirSync(HOME_DIR, { recursive: true });
  const row: CacheRow = { fetched_at: new Date().toISOString(), models, source: "api" };
  const tmp = `${CACHE_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(row, null, 2), { mode: 0o600 });
  renameSync(tmp, CACHE_FILE);
}

function lineToFamily(line: string | null | undefined, id: string): ClaudeModelFamily | undefined {
  const l = String(line || "").toLowerCase();
  if (l === "sonnet" || l === "haiku" || l === "opus" || l === "fable") return l;
  const meta = MODEL_CATALOG_META[id];
  if (meta) return meta.family;
  const sid = id.toLowerCase();
  if (/sonnet/.test(sid)) return "sonnet";
  if (/haiku/.test(sid)) return "haiku";
  if (/opus/.test(sid)) return "opus";
  if (/fable/.test(sid)) return "fable";
  return undefined;
}

function hintForFamily(family: ClaudeModelFamily): string {
  const fromMeta = Object.values(MODEL_CATALOG_META).find((m) => m.family === family);
  if (fromMeta) return fromMeta.hint;
  if (family === "sonnet") return "Recommended for episode writing and creative tasks.";
  if (family === "haiku") return "Fast and cost-efficient for summaries and lightweight tasks.";
  if (family === "opus") return "Advanced reasoning and complex story development.";
  return "Optional advanced model.";
}

function decorateModel(id: string, apiDisplay: string, family: ClaudeModelFamily): ClaudeModelPublic {
  const meta = MODEL_CATALOG_META[id];
  const pricing = meta?.pricing_note ?? FAMILY_PRICING_NOTE[family];
  return {
    id,
    display_name: meta?.display_name ?? apiDisplay,
    family,
    family_label: FAMILY_LABEL[family],
    hint: meta?.hint ?? hintForFamily(family),
    pricing_note: pricing,
    lifecycle: "active",
    is_recommended_default: id === PREFERRED_DEFAULT_SONNET,
  };
}

export function sortModelsForUi(models: ClaudeModelPublic[]): ClaudeModelPublic[] {
  const rank = new Map<string, number>(PREFERRED_MODEL_ORDER.map((id, i) => [id, i]));
  return [...models].sort((a, b) => {
    const ra = rank.has(a.id) ? (rank.get(a.id) as number) : 1000;
    const rb = rank.has(b.id) ? (rank.get(b.id) as number) : 1000;
    if (ra !== rb) return ra - rb;
    return a.display_name.localeCompare(b.display_name);
  });
}

export function mapApiModels(data: ApiModel[]): ClaudeModelPublic[] {
  const out: ClaudeModelPublic[] = [];
  const seen = new Set<string>();
  for (const row of data) {
    if (row.type !== "model" || !row.id?.trim()) continue;
    if (row.lifecycle !== "active") continue;
    const id = row.id.trim();
    if (seen.has(id)) continue;
    const line = String(row.line || "").toLowerCase();
    if (!EPISODE_LINES.has(line) && !MODEL_CATALOG_META[id]) continue;
    const family = lineToFamily(row.line, id);
    if (!family) continue;
    seen.add(id);
    const display = String(row.display_name || id).trim();
    out.push(decorateModel(id, display, family));
  }
  return sortModelsForUi(out);
}

async function fetchAllModelsFromApi(key: string): Promise<ClaudeModelPublic[]> {
  const all: ApiModel[] = [];
  let after_id: string | undefined;
  for (let page = 0; page < 20; page++) {
    // Omit `lifecycle` query params — repeated/array forms are rejected by some API builds
    // ("parameter name is lifecycle[]"). Default list is active+deprecated; we keep active only in mapApiModels.
    const qs = new URLSearchParams({ limit: "100" });
    if (after_id) qs.set("after_id", after_id);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(`https://api.anthropic.com/v1/models?${qs}`, {
        signal: controller.signal,
        headers: {
          "x-api-key": key,
          "anthropic-version": MODELS_API_VERSION,
        },
      });
      const body = (await res.json()) as {
        error?: { message?: string };
        data?: ApiModel[];
        has_more?: boolean;
        last_id?: string;
      };
      if (!res.ok) {
        throw new Error(body.error?.message ?? `Models API HTTP ${res.status}`);
      }
      const batch = Array.isArray(body.data) ? body.data : [];
      all.push(...batch);
      if (!body.has_more || !body.last_id) break;
      after_id = body.last_id;
    } finally {
      clearTimeout(timer);
    }
  }
  return mapApiModels(all);
}

/** Preferred default: Sonnet 5.5 when the account has it, else newest active Sonnet from the API list. */
export function pickDefaultSonnetId(models: ClaudeModelPublic[]): string | undefined {
  if (models.some((m) => m.id === PREFERRED_DEFAULT_SONNET)) return PREFERRED_DEFAULT_SONNET;
  for (const m of models) {
    if (m.family === "sonnet") return m.id;
  }
  return undefined;
}

export function isModelInCatalog(modelId: string, models: ClaudeModelPublic[]): boolean {
  const id = modelId.trim();
  return models.some((m) => m.id === id);
}

export type ClaudeModelsListResult = {
  models: ClaudeModelPublic[];
  source: "api" | "cache" | "none";
  fetched_at?: string;
  error?: string;
  selected_model: string;
  selected_available: boolean;
  suggested_default_id?: string;
  suggested_default_label?: string;
};

function emptyList(cfg: ClaudeConfig, error: string): ClaudeModelsListResult {
  return {
    models: [],
    source: "none",
    error,
    selected_model: cfg.model,
    selected_available: false,
    suggested_default_id: undefined,
    suggested_default_label: undefined,
  };
}

export async function listClaudeModelsForUi(opts: { refresh?: boolean } = {}): Promise<ClaudeModelsListResult> {
  const cfg = loadClaudeConfig();
  const key = claudeKey();
  const cached = loadCache();

  const tryApi = async (): Promise<ClaudeModelsListResult> => {
    if (!key) {
      if (cached?.models.length) {
        return finalize(cached.models, "cache", cached.fetched_at, "Save your API key to refresh the live model list.", cfg);
      }
      return emptyList(cfg, "Save your Anthropic API key, then press Refresh models.");
    }
    const models = await fetchAllModelsFromApi(key);
    if (!models.length) {
      throw new Error("Anthropic returned no active Sonnet/Haiku/Opus/Fable models for this account.");
    }
    saveCache(models);
    return finalize(models, "api", new Date().toISOString(), undefined, cfg);
  };

  if (opts.refresh && key) {
    try {
      return await tryApi();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (cached?.models.length) {
        return finalize(
          cached.models,
          "cache",
          cached.fetched_at,
          `Refresh failed: ${message}. Showing your last successful catalog. Your saved model is unchanged.`,
          cfg,
        );
      }
      return {
        ...emptyList(cfg, `Could not load models: ${message}. Your saved model (${cfg.model}) is unchanged — try again later.`),
        selected_available: false,
      };
    }
  }

  if (cached?.models.length && !opts.refresh) {
    return finalize(cached.models, "cache", cached.fetched_at, undefined, cfg);
  }

  if (key) {
    try {
      return await tryApi();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (cached?.models.length) {
        return finalize(
          cached.models,
          "cache",
          cached.fetched_at,
          `Could not reach Models API: ${message}. Showing cached catalog.`,
          cfg,
        );
      }
      return emptyList(cfg, `Could not load models: ${message}. Your saved model (${cfg.model}) is preserved.`);
    }
  }

  if (cached?.models.length) {
    return finalize(cached.models, "cache", cached.fetched_at, "Save your API key to refresh models from Anthropic.", cfg);
  }

  return emptyList(cfg, "Save your API key, then press Refresh models to load available models.");
}

function finalize(
  models: ClaudeModelPublic[],
  source: ClaudeModelsListResult["source"],
  fetched_at: string | undefined,
  error: string | undefined,
  cfg: ClaudeConfig,
): ClaudeModelsListResult {
  const suggested_default_id = pickDefaultSonnetId(models);
  const suggested = suggested_default_id ? models.find((m) => m.id === suggested_default_id) : undefined;
  return {
    models,
    source,
    fetched_at,
    error,
    selected_model: cfg.model,
    selected_available: models.length ? isModelInCatalog(cfg.model, models) : false,
    suggested_default_id,
    suggested_default_label: suggested?.display_name,
  };
}