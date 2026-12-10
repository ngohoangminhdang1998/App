import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { extname, join, resolve, sep } from "node:path";
import { HOME_DIR } from "./chrome.js";
import type { CoverLayout } from "./film-cover-layout.js";

const FILE = join(HOME_DIR, "film-series.json");
const LOGO_DIR = join(HOME_DIR, "series-logos");

export type FilmSeriesRecord = {
  id: string;
  no: string;
  name: string;
  logo?: string;
  /** Creative bible: premise & direction (per series). */
  premise?: string;
  /** Creative bible: story rules (per series). */
  story_rules?: string;
  /** Default episode cover title/safe-zone layout for new episodes. */
  cover_layout_default?: CoverLayout;
  /** Layout editor preview only (not used on real covers). */
  cover_sample_episode_no?: number;
  cover_sample_hook?: string;
  created_at: string;
  updated_at: string;
};

type Store = { series: FilmSeriesRecord[] };

function load(): Store {
  try {
    if (!existsSync(FILE)) return { series: [] };
    const raw = JSON.parse(readFileSync(FILE, "utf8")) as Store;
    const series = Array.isArray(raw.series) ? raw.series.filter((s) => s?.id && s.no) : [];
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

function normalizeNo(no: string): string {
  return String(no || "")
    .trim()
    .replace(/\s+/g, " ");
}

function sortSeries(rows: FilmSeriesRecord[]): FilmSeriesRecord[] {
  return [...rows].sort((a, b) => {
    const na = Number(normalizeNo(a.no).replace(/\D/g, ""));
    const nb = Number(normalizeNo(b.no).replace(/\D/g, ""));
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
    return normalizeNo(a.no).localeCompare(normalizeNo(b.no), undefined, { numeric: true });
  });
}

const LOGO_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

function logoUnderHome(path: string): boolean {
  const resolved = resolve(path);
  const home = resolve(HOME_DIR);
  return resolved === home || resolved.startsWith(home + sep);
}

function saveLogoDataUrl(dataUrl: string, seriesId: string): string {
  const m = /^data:(image\/[\w+.-]+);base64,([\s\S]+)$/i.exec(dataUrl.trim());
  if (!m) throw new Error("Logo data URL is not a valid image.");
  const mime = m[1].toLowerCase();
  const ext = LOGO_EXT[mime] ?? ".png";
  mkdirSync(LOGO_DIR, { recursive: true });
  const path = join(LOGO_DIR, `${seriesId}${ext}`);
  writeFileSync(path, Buffer.from(m[2], "base64"));
  return path;
}

function normalizeLogoRef(logo: string, seriesId: string): string | undefined {
  const t = String(logo || "").trim();
  if (!t) return undefined;
  if (t.startsWith("data:image/")) return saveLogoDataUrl(t, seriesId);
  if (/^https?:\/\//i.test(t)) return t;
  if (existsSync(t) && logoUnderHome(t)) return t;
  throw new Error("Logo must be an image path under TedVerse storage, a data image URL, or an http(s) URL.");
}

export function listFilmSeries(): FilmSeriesRecord[] {
  return sortSeries(load().series);
}

export function getFilmSeries(id: string): FilmSeriesRecord | undefined {
  const key = String(id || "").trim();
  return load().series.find((s) => s.id === key);
}

function resolveLogo(
  input: { logo?: string | null; clear_logo?: boolean },
  prev: FilmSeriesRecord | undefined,
  seriesId: string,
): string | undefined {
  if (input.clear_logo) return undefined;
  if (input.logo === "" || input.logo === null) return undefined;
  const raw = input.logo;
  if (raw == null || raw === undefined) return prev?.logo;
  const t = String(raw).trim();
  if (!t) return prev?.logo;
  return normalizeLogoRef(t, seriesId);
}

/** MAX(numeric series No) + 1, three digits ("004"). Counting records would reuse numbers after a delete. */
export function nextSeriesNo(rows: FilmSeriesRecord[] = load().series): string {
  const max = rows.reduce((m, r) => {
    const n = Number(normalizeNo(r.no).replace(/^0+(?=\d)/, ""));
    return /^\d+$/.test(normalizeNo(r.no)) && n > m ? n : m;
  }, 0);
  return String(max + 1).padStart(3, "0");
}

function optionalText(patch: string | null | undefined, prev?: string): string | undefined {
  if (patch === undefined) return prev;
  const t = String(patch ?? "").trim();
  return t || undefined;
}

export function upsertFilmSeries(input: {
  id?: string;
  no?: string;
  name: string;
  logo?: string | null;
  clear_logo?: boolean;
  premise?: string | null;
  story_rules?: string | null;
  cover_layout_default?: CoverLayout | null;
  cover_sample_episode_no?: number | null;
  cover_sample_hook?: string | null;
}): FilmSeriesRecord {
  const name = String(input.name || "").trim();
  if (!name) throw new Error("Series name is required.");
  const now = new Date().toISOString();
  const s = load();
  const givenId = String(input.id || "").trim();
  const ix = givenId ? s.series.findIndex((r) => r.id === givenId) : -1;
  if (givenId && ix < 0) throw new Error("Series not found.");
  const prev = ix >= 0 ? s.series[ix] : undefined;
  // A new series is numbered here, in the same synchronous step that saves it, so two quick saves never share a No.
  const no = normalizeNo(input.no ?? "") || prev?.no || nextSeriesNo(s.series);
  const id = givenId || randomUUID();
  const logo = resolveLogo(input, prev, id);
  const row: FilmSeriesRecord = {
    id,
    no,
    name,
    logo,
    premise: optionalText(input.premise, prev?.premise),
    story_rules: optionalText(input.story_rules, prev?.story_rules),
    cover_layout_default:
      input.cover_layout_default === null
        ? undefined
        : input.cover_layout_default !== undefined
          ? input.cover_layout_default
          : prev?.cover_layout_default,
    cover_sample_episode_no:
      input.cover_sample_episode_no === null
        ? undefined
        : input.cover_sample_episode_no !== undefined
          ? Math.min(999, Math.max(1, Math.floor(Number(input.cover_sample_episode_no) || 1)))
          : prev?.cover_sample_episode_no,
    cover_sample_hook:
      input.cover_sample_hook === null
        ? undefined
        : input.cover_sample_hook !== undefined
          ? String(input.cover_sample_hook).trim() || undefined
          : prev?.cover_sample_hook,
    created_at: prev?.created_at ?? now,
    updated_at: now,
  };
  const sameNo = (a: string, b: string) => {
    const x = normalizeNo(a).toLowerCase();
    const y = normalizeNo(b).toLowerCase();
    return x === y || (/^\d+$/.test(x) && /^\d+$/.test(y) && Number(x) === Number(y));
  };
  const noTaken = s.series.find((r) => r.id !== id && sameNo(r.no, no));
  if (noTaken) throw new Error(`Series No ${no} is already used by "${noTaken.name}".`);
  if (ix >= 0) s.series[ix] = row;
  else s.series.push(row);
  persist(s);
  return row;
}

export function deleteFilmSeries(id: string): boolean {
  const key = String(id || "").trim();
  const s = load();
  const next = s.series.filter((r) => r.id !== key);
  if (next.length === s.series.length) return false;
  persist({ series: next });
  return true;
}

/** Sort episode batch numbers (4-digit No) ascending. */
export function sortEpisodeNos(nos: string[]): string[] {
  return [...nos].sort((a, b) => {
    const na = Number(String(a).trim());
    const nb = Number(String(b).trim());
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return String(a).localeCompare(String(b), undefined, { numeric: true });
  });
}