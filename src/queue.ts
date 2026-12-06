import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { validatePlayableVideo } from "./media-download.js";
import {
  appendSafetyLog,
  buildSafeFallbackPrompt,
  classifyFlowError,
  extractAtCharacterTags,
  maxAutoRetries,
  referenceStatusForError,
  safetyErrorUserMessage,
  type SafetyErrorType,
} from "./film-safety.js";
import { stayAwakeBegin, stayAwakeEnd } from "./platform.js";

export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export interface SceneParams {
  prompt: string;
  type: "video" | "image";
  max_credits: number;
  duration?: 4 | 6 | 8 | 10;
  resolution?: "360p" | "720p";
  model?: string;
  aspect_ratio?: "16:9" | "9:16" | "1:1" | "4:3" | "3:4";
  variants?: number;
  first_frame?: string;
  first_frame_at?: number;
  last_frame?: string;
  reference_images?: string[];
  chain_from?: string;
  reference_from?: string;
  edit_asset?: string;
  agent_scenes?: string[];
  // The scene number each agent scene is saved as. A retry of scenes 7 and 12 keeps scene-07 and scene-12; without it
  // the numbers run on from file_stem.
  agent_numbers?: number[];
  // Reference images for an agent batch: attached once as ingredients in the agent composer (absolute paths, uploaded
  // once, or "asset:<title>"), with a short name each, plus which of them every scene uses (names, per scene).
  agent_refs?: { image: string; name: string }[];
  agent_scene_refs?: string[][];
  // Flow asset names of agent_refs after upload, so a retry round re-attaches without uploading again.
  agent_ref_assets?: string[];
  continue_from?: string;
  attach?: string[];
  continue_mode?: "exact" | "likeness";
  retries?: number;
  download_quality?: "original" | "upscaled";
  /** When true, keep the asset in Flow only (rename tile for merge lookup). No local download or ffprobe. */
  skip_download?: boolean;
  /** After a successful local download, move the tile to Flow Trash (Auto Film). */
  trash_after_download?: boolean;
  /** Skip long inter-scene pacing (Auto Film). */
  fast_film?: boolean;
  /** Original prompt before any safe-fallback rewrite. */
  prompt_original?: string;
  prompt_version?: "v3" | "fallback";
  safety_fallback_used?: boolean;
  /** Flow grid title after generation, e.g. "4". When omitted, download jobs use `<project>-<file_stem>`. */
  flow_title?: string;
  /**
   * Film Series episode scene. The clip Flow makes for THIS submission is renamed to flow_title, downloaded to
   * output_dir/file_stem, verified, then moved to Flow's Trash. Nothing already in the grid is ever adopted.
   */
  film_episode?: FilmEpisodeIdentity;
  /** Finish a film scene whose clip already exists in Flow (rename/download/cleanup failed earlier); no generation. */
  resume_film?: { stage: "rename" | "download" | "cleanup"; flow_title: string; source_title?: string };
  output_dir: string;
  file_stem: string;
}

export interface FilmEpisodeIdentity {
  series_id: string;
  episode_no: number;
  scene_no: number;
  attempt_id: string;
}

/** Where a film scene's Flow asset is. Each step is recorded before the next one starts. */
export type FilmStage = "GENERATING" | "GENERATED" | "RENAMED" | "DOWNLOADING" | "DOWNLOADED" | "DELETED_FROM_FLOW";

export interface FlowSceneAsset {
  id: string;
  title: string;
  project_id?: string;
}

export interface Job {
  id: string;
  status: JobStatus;
  params: SceneParams;
  files: string[];
  flow_assets?: FlowSceneAsset[];
  attempts: number;
  credits?: number;
  progress?: string;
  note?: string;
  error?: string;
  // Scene numbers a batch still could not make after all its own retries; flow_retry redoes just these.
  failed_scenes?: number[];
  /** Film scenes: last step reached on Flow (see FilmStage). */
  stage?: FilmStage;
  /** Film scenes: the clip is saved and verified, but moving it to Flow's Trash failed. */
  cleanup_pending?: boolean;
  createdAt: string;
  finishedAt?: string;
  safety_error_type?: string;
  reference_status?: "OK" | "REQUIRES_REVIEW";
  safety_generation_status?: string;
  prompt_version?: string;
}

export type JobRunner = (job: Job) => Promise<string[]>;

/** Local episode clip already saved and playable — download must not run again. */
export function verifiedLocalFilmClip(p: Pick<SceneParams, "output_dir" | "file_stem">): string | undefined {
  if (!p.output_dir || !p.file_stem) return undefined;
  for (const ext of [".mp4", ".webm"]) {
    const f = join(p.output_dir, `${p.file_stem}${ext}`);
    if (!existsSync(f) || statSync(f).size <= 0) continue;
    try {
      validatePlayableVideo(f);
      return f;
    } catch {
      /* incomplete or corrupt — allow a fresh download */
    }
  }
  return undefined;
}

function filmResumeDowngrade(s: SceneParams, resume: NonNullable<SceneParams["resume_film"]>): SceneParams["resume_film"] {
  if (resume.stage === "download" && verifiedLocalFilmClip(s)) {
    return { stage: "cleanup", flow_title: resume.flow_title, source_title: resume.source_title };
  }
  return resume;
}

/**
 * A film scene that failed AFTER Flow made its clip must finish that clip, not make another one (that would spend
 * credits twice and leave the first clip behind). Returns how to resume, or undefined when nothing was generated yet.
 */
export function filmResumeFor(job: Job): SceneParams["resume_film"] {
  const s = job.params;
  if (!s.film_episode || !s.flow_title) return undefined;
  if (s.resume_film) return filmResumeDowngrade(s, s.resume_film);
  let resume: SceneParams["resume_film"];
  switch (job.stage) {
    case "GENERATED":
      resume = { stage: "rename", flow_title: s.flow_title, source_title: job.flow_assets?.[0]?.title || undefined };
      break;
    case "RENAMED":
    case "DOWNLOADING":
      resume = { stage: "download", flow_title: s.flow_title };
      break;
    case "DOWNLOADED":
      resume = { stage: "cleanup", flow_title: s.flow_title };
      break;
    default:
      return undefined;
  }
  return filmResumeDowngrade(s, resume);
}

/** Two jobs are the same film scene when they carry the same series, episode and scene. */
export function sameFilmScene(a: SceneParams, b: SceneParams): boolean {
  const x = a.film_episode;
  const y = b.film_episode;
  return !!x && !!y && x.series_id === y.series_id && x.episode_no === y.episode_no && x.scene_no === y.scene_no;
}

// Flow is driven like a careful person would: one generation at a time, with a
// randomised pause between them.
const PAUSE_MIN_MS = Number(process.env.FLOW_MCP_PAUSE_MIN_S ?? 25) * 1000;
const PAUSE_MAX_MS = Number(process.env.FLOW_MCP_PAUSE_MAX_S ?? 70) * 1000;

export class JobQueue {
  private jobs = new Map<string, Job>();
  private working = false;
  private lastFinished = 0;
  pausedReason: string | null = null;

  constructor(private runner: JobRunner) {}

  add(params: SceneParams): Job {
    const job: Job = {
      id: randomUUID().slice(0, 8),
      status: "queued",
      params,
      files: [],
      attempts: 0,
      createdAt: new Date().toISOString(),
    };
    this.jobs.set(job.id, job);
    void this.work();
    return job;
  }

  get busy(): boolean {
    return this.list().some((j) => j.status === "running");
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  list(): Job[] {
    return [...this.jobs.values()];
  }

  // Puts a failed or cancelled job back in line with the same settings and file name.
  retry(id: string): Job | undefined {
    const job = this.jobs.get(id);
    if (job && (job.status === "failed" || job.status === "cancelled")) {
      const resume = filmResumeFor(job);
      if (resume) job.params.resume_film = resume;
      job.status = "queued";
      job.error = undefined;
      job.finishedAt = undefined;
      void this.work();
    }
    return job;
  }

  cancel(id: string): Job | undefined {
    const job = this.jobs.get(id);
    if (job && job.status === "queued") {
      job.status = "cancelled";
      job.finishedAt = new Date().toISOString();
    }
    return job;
  }

  private async work(): Promise<void> {
    if (this.working) return;
    this.working = true;
    stayAwakeBegin();
    try {
      for (;;) {
        const job = this.list().find((j) => j.status === "queued");
        if (!job) return;
        const fastFilm = job.params.fast_film || job.params.trash_after_download;
        if (this.lastFinished && !fastFilm) {
          const pause = PAUSE_MIN_MS + Math.random() * (PAUSE_MAX_MS - PAUSE_MIN_MS);
          const remaining = this.lastFinished + pause - Date.now();
          if (remaining > 0) {
            this.pausedReason = `pacing: next generation in ${Math.ceil(remaining / 1000)}s`;
            await new Promise((r) => setTimeout(r, remaining));
            this.pausedReason = null;
          }
        }
        if (job.status !== "queued") continue;
        job.status = "running";
        job.attempts++;
        try {
          job.files = await this.runner(job);
          job.status = "done";
          job.error = undefined;
          job.safety_generation_status = "SUCCESS";
          job.safety_error_type = undefined;
        } catch (err) {
          const raw = err instanceof Error ? err.message : String(err);
          const type: SafetyErrorType = classifyFlowError(raw);
          job.safety_error_type = type;
          job.reference_status = referenceStatusForError(type);
          job.error = safetyErrorUserMessage(type, raw);
          appendSafetyLog({
            scene_id: job.params.file_stem,
            character_ids: extractAtCharacterTags(job.params.prompt_original ?? job.params.prompt),
            prompt_version: job.params.prompt_version ?? "v3",
            generation_attempt: job.attempts,
            error_type: type,
            error_message: raw.slice(0, 500),
            timestamp: new Date().toISOString(),
            generation_status: type === "PROMINENT_PERSON_REFERENCE" ? "BLOCKED" : undefined,
            reference_status: job.reference_status,
          });

          const resume = filmResumeFor(job);
          if (resume || (job.params.film_episode && job.stage && job.stage !== "GENERATING")) {
            // The clip exists in Flow: retry the failed step on that same clip once, never a new generation.
            if (resume && resume.stage !== "cleanup" && job.attempts < 3) {
              job.params.resume_film = resume;
              job.status = "queued";
              job.error = undefined;
              job.progress = `Retrying ${resume.stage} of ${resume.flow_title} (no new generation)`;
              continue;
            }
            job.error = `${raw} The clip is in Flow as "${resume?.flow_title ?? job.params.flow_title}"; Retry finishes that clip without generating again.`;
            job.status = "failed";
            job.finishedAt = new Date().toISOString();
            this.lastFinished = Date.now();
            continue;
          }

          if (
            type === "GENERAL_SAFETY_FAILURE" &&
            !job.params.safety_fallback_used &&
            job.attempts <= (job.params.retries ?? 1) + 1
          ) {
            const tags = extractAtCharacterTags(job.params.prompt_original ?? job.params.prompt);
            job.params.prompt_original ??= job.params.prompt;
            job.params.prompt = buildSafeFallbackPrompt({
              prompt: job.params.prompt_original,
              characterTag: tags[0],
              dialogue: undefined,
            });
            job.params.safety_fallback_used = true;
            job.params.prompt_version = "fallback";
            job.prompt_version = "fallback";
            job.status = "queued";
            job.error = undefined;
            job.progress = "Safe fallback prompt queued (one attempt)";
            continue;
          }

          const agentRetry = /agent finished without creating/i.test(raw) && job.attempts <= (job.params.retries ?? 1);
          const techRetry = type === "TECHNICAL_FAILURE" && job.attempts < maxAutoRetries(type);
          const unknownRetry = type === "UNKNOWN_FAILURE" && job.attempts < maxAutoRetries(type);
          if (agentRetry) {
            job.status = "queued";
          } else if (techRetry) {
            job.status = "queued";
            job.progress = "Technical failure — retrying same prompt";
          } else if (unknownRetry) {
            job.status = "queued";
            job.progress = "Retrying once";
          } else {
            job.safety_generation_status = type === "PROMINENT_PERSON_REFERENCE" ? "BLOCKED" : undefined;
            job.status = "failed";
          }
        }
        job.finishedAt = new Date().toISOString();
        this.lastFinished = Date.now();
      }
    } finally {
      this.working = false;
      stayAwakeEnd();
    }
  }
}