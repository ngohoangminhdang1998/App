// LIVE paid check: one Film Series scene through runGeneration's film_episode path (Flow video, not image).
// Omni 1.1 Flash 360p 4s ≈ 4 credits. Stop any other flow-mcp driver on this Chrome first (Studio queue).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";

import { upsertFilmSeries, listFilmSeries } from "../dist/film-series.js";
import { allocateEpisodeNo, ensureEpisodePaths, sceneClipStem, verifyVideoFile } from "../dist/film-episode.js";
import { LocalCore } from "../dist/core.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let series = listFilmSeries().find((s) => s.name === "FilmEpisodeLiveTest");
if (!series) series = upsertFilmSeries({ name: "FilmEpisodeLiveTest", no: undefined });
const draft_id = `live-${randomUUID().slice(0, 8)}`;
const ep = allocateEpisodeNo({ series_id: series.id, draft_id, known: [] });
const paths = ensureEpisodePaths(series, ep.episode_no);
const scene_no = 99;
const attempt_id = `series_${String(series.no).padStart(3, "0")}_episode_${String(ep.episode_no).padStart(3, "0")}_scene_${String(scene_no).padStart(3, "0")}_attempt_001`;
const stem = sceneClipStem(scene_no, ep.episode_no);

console.log(`Series ${series.no} · episode ${ep.episode_no} · scene ${scene_no} · stem ${stem}`);
console.log(`Scenes dir: ${paths.scenes}`);

const core = new LocalCore();
const t0 = Date.now();
const out = await core.generate({
  project: "live-test",
  hook: "Live film path check",
  scenes: [{
    prompt:
      "A calm Vietnamese street corner at dawn, a single motorbike passes once and leaves. " +
      "Vertical 9:16, photorealistic, no people facing camera, no text or subtitles.",
    type: "video",
    model: "Omni 1.1 Flash",
    aspect_ratio: "9:16",
    duration: 4,
    resolution: "360p",
    variants: 1,
    retries: 0,
    max_credits: 7,
    film_episode: { series_id: series.id, episode_no: ep.episode_no, scene_no, attempt_id },
  }],
});
const jobId = out.jobs?.[0]?.id;
assert.ok(jobId, "queued a job");
console.log(`job ${jobId} queued`);

let job;
for (let i = 0; i < 180; i++) {
  job = core.queue.get(jobId);
  const age = Math.round((Date.now() - t0) / 1000);
  if (i % 3 === 0) console.log(`[${age}s] ${job.status} ${job.stage || ""} ${job.progress || ""}`.trim());
  if (job.status === "done" || job.status === "failed") break;
  await sleep(5000);
}
assert.ok(job, "job still exists");
console.log("final:", {
  status: job.status,
  stage: job.stage,
  cleanup_pending: job.cleanup_pending,
  credits: job.credits,
  error: job.error,
  files: job.files,
  flow_assets: job.flow_assets,
  note: job.note,
});

assert.equal(job.status, "done", job.error || "job failed");
assert.ok(job.files?.length, "downloaded files");
const target = join(paths.scenes, `${stem}.mp4`);
assert.equal(job.files[0], target, "saved under canonical episode path");
const v = verifyVideoFile(target);
assert.ok(v.ok, v.error || JSON.stringify(v));
assert.ok(job.stage === "DELETED_FROM_FLOW" || job.cleanup_pending, "trashed or cleanup pending");

const st = await core.status({ detailed: false });
console.log(`done in ${Math.round((Date.now() - t0) / 1000)} s · credits remaining ${st.credits} · verified ${v.duration?.toFixed(1)}s ${v.size} bytes`);
process.exit(0);