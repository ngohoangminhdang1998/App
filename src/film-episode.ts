import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { HOME_DIR } from "./chrome.js";
import { effectiveOutputRoot } from "./film-output.js";
import { validatePlayableVideo } from "./media-download.js";
import type { CoverLayout } from "./film-cover-layout.js";
import { resolveFfmpegBinary } from "./platform.js";

/**
 * Episodes of a Film Series: numbering, folders, scene files, merge.
 *
 * Episode drafts live in the Studio (IndexedDB); this registry only holds what must be unique or must survive the
 * browser: the (series_id, episode_no) pair, and the merge/cover results. Numbers are MAX + 1 within one series, so
 * every series starts at Episode 001 and gaps left by deleted episodes are not refilled below the highest number.
 */

const FILE = join(HOME_DIR, "film-episodes.json");

export type CoverMeta = {
  status: "ready" | "failed";
  path?: string;
  error?: string;
  logo_used: boolean;
  logo_ref?: string;
  series_name: string;
  episode_no: number;
  hook: string;
  block1: string;
  block2: string;
  background: string;
  layout?: CoverLayout;
  generated_at: string;
};

export type EpisodeRecord = {
  draft_id: string;
  series_id: string;
  episode_no: number;
  hook?: string;
  final_video?: string;
  total_scenes?: number;
  generated_scenes?: number;
  duration?: number;
  merge_status?: "completed" | "failed";
  merge_error?: string;
  completed_at?: string;
  cover?: CoverMeta;
  created_at: string;
  updated_at: string;
};

type Store = { episodes: EpisodeRecord[] };

function load(): Store {
  try {
    if (!existsSync(FILE)) return { episodes: [] };
    const raw = JSON.parse(readFileSync(FILE, "utf8")) as Store;
    const episodes = Array.isArray(raw.episodes)
      ? raw.episodes.filter((e) => e?.draft_id && e.series_id && Number.isInteger(e.episode_no) && e.episode_no > 0)
      : [];
    return { episodes };
  } catch {
    return { episodes: [] };
  }
}

function persist(s: Store): void {
  mkdirSync(HOME_DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
  renameSync(tmp, FILE);
}

export const pad = (n: number, width: number) => String(Math.max(0, Math.trunc(n))).padStart(width, "0");

/** MAX(existing episode numbers in the series) + 1; `known` adds numbers the caller holds (Studio drafts). */
export function nextEpisodeNo(seriesId: string, known: number[] = [], store: Store = load()): number {
  const sid = String(seriesId || "").trim();
  const taken = store.episodes.filter((e) => e.series_id === sid).map((e) => e.episode_no);
  const extra = known.filter((n) => Number.isInteger(n) && n > 0);
  return Math.max(0, ...taken, ...extra) + 1;
}

/**
 * Reserves the next episode number of a series for one draft. Calling it again for the same draft returns the same
 * number (a double click or a retried request never takes two numbers). Node runs this synchronously, so two requests
 * cannot read the same MAX.
 */
export function allocateEpisodeNo(input: { series_id: string; draft_id: string; known?: number[] }): EpisodeRecord {
  const series_id = String(input.series_id || "").trim();
  const draft_id = String(input.draft_id || "").trim();
  if (!series_id) throw new Error("Open a Film Series first: an episode is numbered inside its series.");
  if (!draft_id) throw new Error("Episode draft id is missing.");
  const s = load();
  const mine = s.episodes.find((e) => e.draft_id === draft_id);
  if (mine && mine.series_id === series_id) return mine;
  if (mine) s.episodes = s.episodes.filter((e) => e.draft_id !== draft_id);
  const known = (input.known ?? []).filter((n) => !s.episodes.some((e) => e.series_id === series_id && e.episode_no === n));
  const now = new Date().toISOString();
  const row: EpisodeRecord = {
    draft_id,
    series_id,
    episode_no: nextEpisodeNo(series_id, known, s),
    created_at: now,
    updated_at: now,
  };
  s.episodes.push(row);
  persist(s);
  return row;
}

/** Registers an episode number the Studio already holds (older drafts), refusing a duplicate within the series. */
export function claimEpisodeNo(input: { series_id: string; draft_id: string; episode_no: number }): EpisodeRecord {
  const s = load();
  const clash = s.episodes.find((e) => e.series_id === input.series_id && e.episode_no === input.episode_no && e.draft_id !== input.draft_id);
  if (clash) throw new Error(`Episode ${pad(input.episode_no, 3)} already exists in this series.`);
  const mine = s.episodes.find((e) => e.draft_id === input.draft_id);
  const now = new Date().toISOString();
  if (mine) {
    mine.series_id = input.series_id;
    mine.episode_no = input.episode_no;
    mine.updated_at = now;
    persist(s);
    return mine;
  }
  const row: EpisodeRecord = { draft_id: input.draft_id, series_id: input.series_id, episode_no: input.episode_no, created_at: now, updated_at: now };
  s.episodes.push(row);
  persist(s);
  return row;
}

export function getEpisodeRecord(draftId: string): EpisodeRecord | undefined {
  return load().episodes.find((e) => e.draft_id === String(draftId || "").trim());
}

export function listEpisodeRecords(seriesId?: string): EpisodeRecord[] {
  const rows = load().episodes;
  return (seriesId ? rows.filter((e) => e.series_id === seriesId) : rows).sort((a, b) => a.episode_no - b.episode_no);
}

export function updateEpisodeRecord(draftId: string, patch: Partial<Omit<EpisodeRecord, "draft_id" | "series_id" | "episode_no" | "created_at">>): EpisodeRecord {
  const s = load();
  const row = s.episodes.find((e) => e.draft_id === draftId);
  if (!row) throw new Error("This episode has no number yet. Reopen it from its Film Series.");
  Object.assign(row, patch, { updated_at: new Date().toISOString() });
  persist(s);
  return row;
}

export function releaseEpisodeNo(draftId: string): boolean {
  const s = load();
  const next = s.episodes.filter((e) => e.draft_id !== draftId);
  if (next.length === s.episodes.length) return false;
  persist({ episodes: next });
  return true;
}

/** "Mẹ bán mắm, con bán ế" -> "Me_Ban_Mam_Con_Ban_E": safe in file names on every OS. */
export function asciiSlug(text: string): string {
  const words = String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  return words.join("_").slice(0, 80) || "Series";
}

function seriesNoLabel(no: string): string {
  const t = String(no || "").trim();
  return /^\d+$/.test(t) ? pad(Number(t), 3) : asciiSlug(t);
}

export type SeriesRef = {
  id: string;
  no: string;
  name: string;
  logo?: string;
  cover_layout_default?: CoverLayout;
};

export type EpisodePaths = { root: string; scenes: string; output: string; cover: string };

/** <films root>/FilmSeries/001_Me_Ban_Mam_Con_Ban_E/Episode_001/{Scenes,Output,Cover} */
export function episodePaths(series: SeriesRef, episodeNo: number, root = effectiveOutputRoot()): EpisodePaths {
  const dir = resolve(join(root, "FilmSeries", `${seriesNoLabel(series.no)}_${asciiSlug(series.name)}`, `Episode_${pad(episodeNo, 3)}`));
  return { root: dir, scenes: join(dir, "Scenes"), output: join(dir, "Output"), cover: join(dir, "Cover") };
}

export function ensureEpisodePaths(series: SeriesRef, episodeNo: number): EpisodePaths {
  const p = episodePaths(series, episodeNo);
  for (const d of [p.scenes, p.output, p.cover]) mkdirSync(d, { recursive: true });
  return p;
}

/** Episode 1 scene 1 -> "0001-1" (4-digit episode no, hyphen, scene no — the Flow title and local file stem). */
export const sceneClipStem = (sceneNo: number, episodeNo: number) => `${pad(episodeNo, 4)}-${sceneNo}`;
export const episodeFinalName = (episodeNo: number, seriesName: string) => `Episode_${pad(episodeNo, 3)}_${asciiSlug(seriesName)}.mp4`;
export const episodeCoverName = (episodeNo: number) => `Episode_${pad(episodeNo, 3)}_Cover.png`;
export const generationAttemptId = (seriesNo: string, episodeNo: number, sceneNo: number, attempt: number) =>
  `series_${seriesNoLabel(seriesNo)}_episode_${pad(episodeNo, 3)}_scene_${pad(sceneNo, 3)}_attempt_${pad(attempt, 3)}`;

export type VerifiedFile = { path: string; ok: boolean; size?: number; duration?: number; error?: string };

/** Exists, is not empty, sniffs as a video and ffprobe reads a duration from it. */
export function verifyVideoFile(path: string): VerifiedFile {
  const abs = resolve(String(path || "").trim());
  try {
    if (!existsSync(abs)) throw new Error(`Missing file: ${basename(abs)}`);
    const size = statSync(abs).size;
    if (size <= 0) throw new Error(`"${basename(abs)}" is empty.`);
    const duration = validatePlayableVideo(abs);
    return { path: abs, ok: true, size, duration };
  } catch (err) {
    return { path: abs, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export type MergeClip = { scene_no: number; path: string };

/** Scene order for the merge: by scene number, never by download order. Duplicates and gaps are refused. */
export function planEpisodeMerge(clips: MergeClip[], expectedSceneNos?: number[]): MergeClip[] {
  if (!clips.length) throw new Error("No scene clips to merge.");
  const seen = new Map<number, string>();
  for (const c of clips) {
    if (!Number.isInteger(c.scene_no) || c.scene_no < 1) throw new Error(`Bad scene number ${c.scene_no}.`);
    if (seen.has(c.scene_no)) throw new Error(`Scene ${c.scene_no} is listed twice; refusing to merge it twice.`);
    seen.set(c.scene_no, c.path);
  }
  if (expectedSceneNos?.length) {
    const missing = expectedSceneNos.filter((n) => !seen.has(n));
    if (missing.length) throw new Error(`Scene(s) ${missing.join(", ")} have no verified clip. The episode is not merged with scenes missing.`);
  }
  return [...clips].sort((a, b) => a.scene_no - b.scene_no);
}

type Probe = {
  width: number;
  height: number;
  vcodec: string;
  pix_fmt: string;
  fps: string;
  vdur: number;
  acodec?: string;
  rate?: string;
  channels?: number;
  adur?: number;
};

function probe(file: string): Probe {
  const out = execFileSync(
    resolveFfmpegBinary("ffprobe"),
    ["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate,sample_rate,channels,duration:format=duration", "-of", "json", file],
    { encoding: "utf8" },
  );
  const data = JSON.parse(out) as { streams?: Record<string, string | number>[]; format?: { duration?: string } };
  const v = data.streams?.find((s) => s.codec_type === "video");
  const a = data.streams?.find((s) => s.codec_type === "audio");
  if (!v) throw new Error(`"${basename(file)}" has no video stream.`);
  return {
    width: Number(v.width),
    height: Number(v.height),
    vcodec: String(v.codec_name),
    pix_fmt: String(v.pix_fmt),
    fps: String(v.r_frame_rate),
    vdur: Number(v.duration ?? data.format?.duration ?? 0),
    acodec: a ? String(a.codec_name) : undefined,
    rate: a ? String(a.sample_rate) : undefined,
    channels: a ? Number(a.channels) : undefined,
    adur: a ? Number(a.duration ?? 0) : undefined,
  };
}

/** Clips can be joined without re-encoding only when every stream matches and no clip carries extra sound. */
export function clipsAreCopyCompatible(probes: Probe[]): boolean {
  const [f] = probes;
  return probes.every(
    (p) =>
      p.width === f.width &&
      p.height === f.height &&
      p.vcodec === f.vcodec &&
      p.pix_fmt === f.pix_fmt &&
      p.fps === f.fps &&
      p.acodec === f.acodec &&
      p.rate === f.rate &&
      p.channels === f.channels &&
      (p.adur === undefined || Math.abs(p.adur - p.vdur) < 0.05),
  );
}

const fpsValue = (r: string) => {
  const [n, d] = r.split("/").map(Number);
  return d ? n / d : n || 30;
};

export type MergeResult = { path: string; duration: number; scene_count: number; reencoded: boolean };

/**
 * Joins the scene clips in scene order into `output`. Compatible clips are stream-copied; otherwise everything is
 * re-encoded once to the first clip's size and frame rate (9:16 stays 9:16), each clip's sound trimmed to its picture
 * so no join freezes. Written to a temporary name and renamed only after ffprobe accepts it.
 */
export function mergeEpisodeClips(clips: MergeClip[], output: string, expectedSceneNos?: number[]): MergeResult {
  const ordered = planEpisodeMerge(clips, expectedSceneNos);
  const bad = ordered.map((c) => ({ c, v: verifyVideoFile(c.path) })).filter((x) => !x.v.ok);
  if (bad.length) throw new Error(`Cannot merge: ${bad.map((x) => `scene ${x.c.scene_no} (${x.v.error})`).join("; ")}`);
  const probes = ordered.map((c) => probe(c.path));
  const ffmpeg = resolveFfmpegBinary("ffmpeg");
  mkdirSync(resolve(output, ".."), { recursive: true });
  const part = `${output}.part`;
  rmSync(part, { force: true });
  const work = mkdtempSync(join(tmpdir(), "episode-merge-"));
  const reencoded = !clipsAreCopyCompatible(probes);
  try {
    if (!reencoded) {
      const list = join(work, "list.txt");
      writeFileSync(list, ordered.map((c) => `file '${resolve(c.path).replace(/'/g, "'\\''")}'`).join("\n"));
      execFileSync(ffmpeg, ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", "-f", "mp4", part], {
        stdio: ["ignore", "ignore", "pipe"],
      });
    } else {
      const { width: W, height: H } = probes[0];
      const fps = fpsValue(probes[0].fps).toFixed(3);
      const inputs = ordered.flatMap((c) => ["-i", resolve(c.path)]);
      const chains = probes.map((p, i) => {
        const v = `[${i}:v]setpts=PTS-STARTPTS,scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[v${i}]`;
        const a = p.acodec
          ? `[${i}:a]atrim=end=${p.vdur.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[a${i}]`
          : `anullsrc=r=48000:cl=stereo,atrim=end=${p.vdur.toFixed(3)}[a${i}]`;
        return `${v};${a}`;
      });
      const concat = `${probes.map((_, i) => `[v${i}][a${i}]`).join("")}concat=n=${probes.length}:v=1:a=1[v][a]`;
      execFileSync(
        ffmpeg,
        [
          "-y", "-v", "error", ...inputs,
          "-filter_complex", `${chains.join(";")};${concat}`,
          "-map", "[v]", "-map", "[a]",
          "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
          "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-f", "mp4", part,
        ],
        { stdio: ["ignore", "ignore", "pipe"] },
      );
    }
    const check = verifyVideoFile(part);
    if (!check.ok) throw new Error(`The merged file did not verify: ${check.error}`);
    const expected = probes.reduce((n, p) => n + p.vdur, 0);
    if (Math.abs((check.duration ?? 0) - expected) > 0.5 + 0.1 * probes.length) {
      throw new Error(`The merged file is ${check.duration?.toFixed(2)} s long, expected about ${expected.toFixed(2)} s from ${probes.length} scene(s).`);
    }
    renameSync(part, output);
    return { path: resolve(output), duration: check.duration ?? expected, scene_count: ordered.length, reencoded };
  } catch (err) {
    rmSync(part, { force: true });
    const stderr = (err as { stderr?: Buffer }).stderr?.toString().trim();
    throw new Error(stderr ? `ffmpeg could not merge the episode: ${stderr.split("\n").slice(-3).join(" ")}` : err instanceof Error ? err.message : String(err));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
