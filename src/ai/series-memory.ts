import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_DIR } from "../chrome.js";

const FILE = join(HOME_DIR, "film-series-creative.json");

export type SeriesBible = {
  premise?: string;
  genre?: string;
  setting?: string;
  audience?: string;
  language?: string;
  comedy_style?: string;
  narrative_direction?: string;
  story_rules?: string;
};

export type CharacterBibleEntry = {
  name: string;
  personality?: string;
  appearance?: string;
  clothing?: string;
  voice?: string;
  speaking_style?: string;
  relationships?: string;
  rules?: string;
};

export type EpisodeHistoryEntry = {
  episode_no: number;
  title: string;
  synopsis: string;
  main_plot?: string;
  characters?: string[];
  comedy_situations?: string[];
  events?: string[];
  status: "draft" | "confirmed" | "published";
  created_at: string;
};

export type CreativeHistoryEntry = {
  at: string;
  concepts?: string[];
  selected?: string;
  rejected?: string[];
  situations?: string[];
  avoid_topics?: string[];
};

export type SeriesContinuity = {
  story_state?: string;
  unresolved?: string[];
  relationships?: string[];
  past_events?: string[];
  recurring_jokes?: string[];
  opportunities?: string[];
};

export type SeriesCreativeRecord = {
  series_id: string;
  bible: SeriesBible;
  characters: CharacterBibleEntry[];
  episode_history: EpisodeHistoryEntry[];
  continuity: SeriesContinuity;
  creative_history: CreativeHistoryEntry[];
  updated_at: string;
};

type Store = { series: SeriesCreativeRecord[] };

function load(): Store {
  try {
    if (!existsSync(FILE)) return { series: [] };
    const raw = JSON.parse(readFileSync(FILE, "utf8")) as Store;
    const series = Array.isArray(raw.series) ? raw.series.filter((s) => s?.series_id) : [];
    return { series };
  } catch {
    return { series: [] };
  }
}

function persist(s: Store): void {
  mkdirSync(HOME_DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
  renameSync(tmp, FILE);
}

export function getSeriesCreative(seriesId: string): SeriesCreativeRecord {
  const id = String(seriesId || "").trim();
  const s = load();
  const found = s.series.find((r) => r.series_id === id);
  if (found) return found;
  const now = new Date().toISOString();
  return {
    series_id: id,
    bible: { language: "vi", comedy_style: "modern Vietnamese situational comedy", audience: "short-form social video" },
    characters: [],
    episode_history: [],
    continuity: {},
    creative_history: [],
    updated_at: now,
  };
}

export function upsertSeriesCreative(record: SeriesCreativeRecord): SeriesCreativeRecord {
  const id = String(record.series_id || "").trim();
  if (!id) throw new Error("series_id is required.");
  const s = load();
  const now = new Date().toISOString();
  const row: SeriesCreativeRecord = { ...record, series_id: id, updated_at: now };
  const ix = s.series.findIndex((r) => r.series_id === id);
  if (ix >= 0) s.series[ix] = row;
  else s.series.push(row);
  persist(s);
  return row;
}

export function appendEpisodeDraft(
  seriesId: string,
  entry: Omit<EpisodeHistoryEntry, "status" | "created_at"> & { status?: EpisodeHistoryEntry["status"] },
): SeriesCreativeRecord {
  const rec = getSeriesCreative(seriesId);
  const row: EpisodeHistoryEntry = {
    ...entry,
    status: entry.status ?? "draft",
    created_at: new Date().toISOString(),
  };
  const ix = rec.episode_history.findIndex((e) => e.episode_no === row.episode_no && e.status === "draft");
  if (ix >= 0) rec.episode_history[ix] = row;
  else rec.episode_history.push(row);
  rec.episode_history.sort((a, b) => a.episode_no - b.episode_no);
  return upsertSeriesCreative(rec);
}

export function appendCreativeRound(seriesId: string, round: Omit<CreativeHistoryEntry, "at">): SeriesCreativeRecord {
  const rec = getSeriesCreative(seriesId);
  rec.creative_history.push({ ...round, at: new Date().toISOString() });
  if (rec.creative_history.length > 40) rec.creative_history = rec.creative_history.slice(-40);
  return upsertSeriesCreative(rec);
}

export function confirmEpisodeContinuity(seriesId: string, episodeNo: number): SeriesCreativeRecord {
  const rec = getSeriesCreative(seriesId);
  const ep = rec.episode_history.find((e) => e.episode_no === episodeNo);
  if (!ep) throw new Error(`Episode ${episodeNo} not found in series memory.`);
  ep.status = "confirmed";
  if (ep.main_plot) {
    rec.continuity.past_events = [...(rec.continuity.past_events ?? []), ep.main_plot].slice(-20);
  }
  if (ep.events?.length) {
    rec.continuity.past_events = [...(rec.continuity.past_events ?? []), ...ep.events].slice(-30);
  }
  return upsertSeriesCreative(rec);
}