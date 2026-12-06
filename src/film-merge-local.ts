import { existsSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { assemble } from "./assemble.js";
import { filmsRootStatus, resolveFilmProjectDir } from "./film-output.js";
import {
  contentHashFromTitles,
  saveComposition,
  type FlowCompositionRecord,
} from "./flow-composition.js";
import {
  filmAssetTitleMatches,
  filmClipFlowTitle,
  filmFinalSceneName,
  isFilmNo,
  sceneNumberFromFileStem,
} from "./film-numbers.js";
import { countSceneClipVideos } from "./film-output.js";
import { validatePlayableVideo } from "./media-download.js";
import { downloadAsset, getFlowState, listAssets } from "./flow.js";

const VIDEO_EXT = /\.(mp4|webm|mov|m4v)$/i;

/** Remove every video in the project folder except the merged final (scene clips, takes, older finals). */
export function pruneProjectVideosExceptFinal(dir: string, finalOutput: string): { removed: string[]; kept: string } {
  const keep = resolve(finalOutput);
  const removed: string[] = [];
  if (!existsSync(dir)) return { removed, kept: keep };
  for (const name of readdirSync(dir)) {
    if (!VIDEO_EXT.test(name)) continue;
    const abs = resolve(join(dir, name));
    if (abs === keep) continue;
    try {
      unlinkSync(abs);
      removed.push(abs);
    } catch {
      /* best-effort */
    }
  }
  return { removed, kept: keep };
}

/** Drop per-scene downloads and multi-take zips after a successful merge; keeps the assembled final only. */
function removeDownloadedSceneFiles(dir: string, finalOutput: string, stems: string[]) {
  pruneProjectVideosExceptFinal(dir, finalOutput);
  for (const stem of stems) {
    const base = join(dir, stem.replace(/\.(mp4|webm|mov|m4v)$/i, ""));
    const zip = `${base}-takes.zip`;
    if (!existsSync(zip)) continue;
    try {
      unlinkSync(zip);
    } catch {
      /* best-effort */
    }
  }
}

export type LocalMergeClip = {
  stem: string;
  flow_title?: string;
  local_path?: string;
};

export type LocalMergeInput = {
  tedverseProject: string;
  hook?: string;
  clips: LocalMergeClip[];
  aspect_ratio?: "9:16" | "16:9";
  force?: boolean;
};

function sceneNumberFromStem(stem: string): number | undefined {
  return sceneNumberFromFileStem(stem);
}

/** Flow grid titles vs disk stems (scene-01.mp4) — try every name downloadAsset might need. */
export function flowTitlesForClip(project: string, clip: LocalMergeClip): string[] {
  const out: string[] = [];
  const ft = clip.flow_title?.trim();
  if (ft) out.push(ft);
  const stem = clip.stem.replace(/\.mp4$/i, "");
  out.push(stem);
  if (isFilmNo(project)) {
    const n = sceneNumberFromStem(stem);
    if (n != null && Number.isFinite(n)) out.push(filmClipFlowTitle(project, n));
    out.push(`${project}-${stem}`);
  }
  return [...new Set(out.filter(Boolean))];
}

function indexSceneClipsOnDisk(dir: string, project?: string): Map<number, string> {
  const map = new Map<number, string>();
  if (!existsSync(dir)) return map;
  for (const name of readdirSync(dir)) {
    if (!VIDEO_EXT.test(name)) continue;
    const stem = name.replace(/\.[^.]+$/i, "");
    const n = sceneNumberFromFileStem(stem);
    if (n == null || !Number.isFinite(n) || n < 1) continue;
    const abs = resolve(join(dir, name));
    try {
      validatePlayableVideo(abs);
      map.set(n, abs);
    } catch {
      /* skip unreadable */
    }
  }
  return map;
}

function localClipPath(
  dir: string,
  clip: LocalMergeClip,
  project?: string,
  diskIndex?: Map<number, string>,
): string | undefined {
  const stem = clip.stem.replace(/\.mp4$/i, "");
  const sceneNo = sceneNumberFromStem(stem);
  if (diskIndex && sceneNo != null && diskIndex.has(sceneNo)) return diskIndex.get(sceneNo);

  const candidates: string[] = [];
  const explicit = clip.local_path?.trim();
  if (explicit) candidates.push(resolve(explicit));
  const base = join(dir, stem);
  candidates.push(`${base}.mp4`, join(dir, clip.stem));
  if (project && isFilmNo(project) && sceneNo != null && Number.isFinite(sceneNo)) {
    const legacy = `scene-${String(sceneNo).padStart(2, "0")}`;
    candidates.push(join(dir, `${legacy}.mp4`));
    candidates.push(join(dir, legacy));
  }
  for (const p of candidates) {
    if (!existsSync(p)) continue;
    try {
      validatePlayableVideo(p);
      return resolve(p);
    } catch {
      /* corrupt or partial — try next candidate or Flow */
    }
  }
  return undefined;
}

async function downloadClipForMerge(project: string, clip: LocalMergeClip, targetStem: string, overwrite: boolean): Promise<string[]> {
  const tried: string[] = [];
  for (const name of flowTitlesForClip(project, clip)) {
    try {
      return await downloadAsset(name, targetStem, "original", { overwrite });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/No asset whose title starts with/i.test(msg)) {
        tried.push(name);
        continue;
      }
      throw e;
    }
  }
  const nn = sceneNumberFromStem(clip.stem);
  throw new Error(
    `No Flow asset for "${clip.stem}" (tried: ${tried.join(", ")}). Clips on disk (e.g. scene-${nn != null ? String(nn).padStart(2, "0") : "NN"}.mp4) should be used instead — open Settings films folder, ensure Hook matches the project subfolder, then Continue again (server must be restarted after update).`,
  );
}

/** Download each scene clip from Flow, then concat with ffmpeg on this PC (no Scene Editor timeline). */
export async function mergeClipsLocally(input: LocalMergeInput): Promise<FlowCompositionRecord> {
  const compositionName = filmFinalSceneName(input.tedverseProject);
  const titles = input.clips.map((c, i) => ({
    order: i + 1,
    stem: c.stem,
    flow_title: (c.flow_title || `${input.tedverseProject}-${c.stem}`).trim(),
    local_path: c.local_path,
  }));
  const hash = contentHashFromTitles(titles.map((t) => t.flow_title));
  const now = new Date().toISOString();
  const dir = resolveFilmProjectDir(input.tedverseProject, input.hook || "", {
    localPaths: input.clips.map((c) => c.local_path),
  });
  mkdirSync(dir, { recursive: true });

  const diskIndex = indexSceneClipsOnDisk(dir, input.tedverseProject);
  const clipPath = (t: (typeof titles)[number]) => localClipPath(dir, t, input.tedverseProject, diskIndex);
  const missingOnDisk = titles.filter((t) => !clipPath(t));
  const allOnDisk = missingOnDisk.length === 0;

  let flowProjectId = "local-disk";
  if (allOnDisk) {
    try {
      const assets = await listAssets();
      flowProjectId = assets.find((a) => a.projectId)?.projectId ?? flowProjectId;
    } catch {
      /* stitch from disk only */
    }
  } else {
    const state = await getFlowState();
    if (!state.signedIn || !state.inProject) throw new Error(state.hint ?? "Flow is not ready.");

    const assets = await listAssets();
    flowProjectId = assets.find((a) => a.projectId)?.projectId ?? "";
    if (!flowProjectId) throw new Error("Open your Google Flow project in TedVerse Chrome, then retry merge.");
    const neither: typeof titles = [];
    for (const t of missingOnDisk) {
      const names = flowTitlesForClip(input.tedverseProject, t);
      const onFlow = assets.some(
        (a) => a.kind === "video" && names.some((n) => filmAssetTitleMatches(a.name, n)),
      );
      if (!onFlow) neither.push(t);
    }
    if (neither.length) {
      const { root, using_default } = filmsRootStatus();
      const onDisk = countSceneClipVideos(dir, input.tedverseProject);
      throw new Error(
        `Missing ${neither.map((m) => `'${m.stem}.mp4'`).join(", ")} in ${dir} (${onDisk} scene clip(s) found; films root: ${root}${using_default ? ", default" : ", custom Settings"}) — not on disk and not on Flow as ${neither.map((m) => m.flow_title).join(", ")}. Restart TedVerse Studio after update if Finder already has scene-01.mp4… Continue to regenerate only missing scene(s), then merge again.`,
      );
    }
  }

  let rec: FlowCompositionRecord = {
    tedverse_project: input.tedverseProject,
    flow_project_id: flowProjectId,
    composition_id: "local",
    composition_name: compositionName,
    scene_assets: titles,
    scene_count: titles.length,
    merge_status: "in_progress",
    publish_status: "not_ready",
    aspect_ratio: input.aspect_ratio ?? "9:16",
    content_hash: hash,
    updated_at: now,
  };
  saveComposition(rec);

  try {
    const localPaths: string[] = [];
    const overwrite = Boolean(input.force);
    for (const clip of titles) {
      const existing = clipPath(clip);
      if (existing) {
        localPaths.push(existing);
        continue;
      }
      const base = join(dir, clip.stem.replace(/\.mp4$/i, ""));
      const saved = await downloadClipForMerge(input.tedverseProject, clip, base, overwrite);
      if (!saved.length) throw new Error(`Download failed for "${clip.stem}".`);
      localPaths.push(saved[0]!);
    }

    const outputStem = compositionName.replace(/[^\w.-]+/g, "_");
    const result = await assemble({
      dir,
      clips: localPaths,
      output_name: outputStem,
      music_volume: 0,
      hold_last_frame: true,
      loudness: -14,
      remove_watermark: true,
    });

    rec.merge_status = "completed";
    rec.publish_status = "ready_to_publish";
    rec.cached_video_path = result.output;
    rec.cached_video_hash = hash;
    rec.updated_at = new Date().toISOString();
    rec.error = undefined;
    saveComposition(rec);
    removeDownloadedSceneFiles(dir, result.output, titles.map((t) => t.stem));
    return rec;
  } catch (err) {
    rec.merge_status = "failed";
    rec.publish_status = "not_ready";
    rec.error = err instanceof Error ? err.message : String(err);
    rec.updated_at = new Date().toISOString();
    saveComposition(rec);
    throw err;
  }
}

export type MuseLocalMergeClip = {
  stem: string;
  flow_title?: string;
  local_path?: string;
};

export type MuseLocalMergeInput = {
  tedverseProject: string;
  hook?: string;
  clips: MuseLocalMergeClip[];
  aspect_ratio?: "9:16" | "16:9";
  force?: boolean;
};

function resolveMuseClipPath(dir: string, clip: MuseLocalMergeClip): string {
  const explicit = clip.local_path?.trim();
  if (explicit) {
    const abs = resolve(explicit);
    if (!existsSync(abs)) throw new Error(`Clip file missing: ${abs}`);
    validatePlayableVideo(abs);
    return abs;
  }
  const base = join(dir, clip.stem.replace(/\.mp4$/i, ""));
  const candidates = [`${base}.mp4`, join(dir, clip.stem), `${base}.webm`];
  for (const p of candidates) {
    if (!existsSync(p)) continue;
    try {
      validatePlayableVideo(p);
      return resolve(p);
    } catch {
      /* try next */
    }
  }
  throw new Error(
    `Missing local clip for "${clip.stem}" in ${dir}. Run Generate film for Muse, or add ${base}.mp4.`,
  );
}

/** Stitch scene files already on disk (Muse generate) — no Google Flow download. */
export async function mergeMuseClipsLocally(input: MuseLocalMergeInput): Promise<FlowCompositionRecord> {
  const compositionName = filmFinalSceneName(input.tedverseProject);
  const titles = input.clips.map((c, i) => ({
    order: i + 1,
    stem: c.stem,
    flow_title: (c.flow_title || `${input.tedverseProject}-${c.stem}`).trim(),
    local_path: c.local_path,
  }));
  const hash = contentHashFromTitles(titles.map((t) => t.flow_title));
  const now = new Date().toISOString();
  const dir = resolveFilmProjectDir(input.tedverseProject, input.hook || "", {
    localPaths: input.clips.map((c) => c.local_path),
  });

  let rec: FlowCompositionRecord = {
    tedverse_project: input.tedverseProject,
    flow_project_id: "muse-local",
    composition_id: "muse-local",
    composition_name: compositionName,
    scene_assets: titles.map(({ order, stem, flow_title }) => ({ order, stem, flow_title })),
    scene_count: titles.length,
    merge_status: "in_progress",
    publish_status: "not_ready",
    aspect_ratio: input.aspect_ratio ?? "9:16",
    content_hash: hash,
    updated_at: now,
  };
  saveComposition(rec);

  try {
    const localPaths: string[] = [];
    for (const clip of titles) {
      localPaths.push(resolveMuseClipPath(dir, clip));
    }

    const outputStem = compositionName.replace(/[^\w.-]+/g, "_");
    const result = await assemble({
      dir,
      clips: localPaths,
      output_name: outputStem,
      music_volume: 0,
      hold_last_frame: true,
      loudness: -14,
      remove_watermark: false,
    });

    rec.merge_status = "completed";
    rec.publish_status = "ready_to_publish";
    rec.cached_video_path = result.output;
    rec.cached_video_hash = hash;
    rec.updated_at = new Date().toISOString();
    rec.error = undefined;
    saveComposition(rec);
    removeDownloadedSceneFiles(dir, result.output, titles.map((t) => t.stem));
    return rec;
  } catch (err) {
    rec.merge_status = "failed";
    rec.publish_status = "not_ready";
    rec.error = err instanceof Error ? err.message : String(err);
    rec.updated_at = new Date().toISOString();
    saveComposition(rec);
    throw err;
  }
}