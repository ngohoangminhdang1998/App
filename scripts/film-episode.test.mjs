// Film Series episodes: numbering, naming, local verification, merge order, cover, queue resume, duplicate guard.
// Runs against scratch folders (FLOW_MCP_HOME / FLOW_MCP_OUTPUT) and never touches Google Flow.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "film-episode-test-"));
process.env.FLOW_MCP_HOME = join(scratch, "home");
process.env.FLOW_MCP_OUTPUT = join(scratch, "out");
process.env.FLOW_MCP_PORT = "8798";

const ep = await import("../dist/film-episode.js");
const series = await import("../dist/film-series.js");
const { JobQueue, filmResumeFor, sameFilmScene, verifiedLocalFilmClip } = await import("../dist/queue.js");
const lib = await import("../dist/film-script.js");

const ok = (name) => console.log(`ok - ${name}`);
const ffmpeg = (args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
const probe = (path, entries) =>
  execFileSync("ffprobe", ["-v", "error", "-show_entries", entries, "-of", "default=nw=1:nk=1", path]).toString().trim().split("\n");

try {
  // ---- series numbering ----------------------------------------------------------------------------------------
  assert.equal(series.nextSeriesNo([]), "001");
  assert.equal(series.nextSeriesNo([{ no: "001" }, { no: "007" }, { no: "x" }]), "008");
  const a = series.upsertFilmSeries({ name: "Mẹ bán mắm, con bán ế" });
  assert.equal(a.no, "001");
  const b = series.upsertFilmSeries({ name: "Second" });
  assert.equal(b.no, "002");
  assert.throws(() => series.upsertFilmSeries({ name: "Clash", no: "2" }), /already|exists|used/i);
  assert.throws(() => series.upsertFilmSeries({ id: "nope", name: "Ghost" }), /not found/i);
  series.deleteFilmSeries(b.id);
  assert.equal(series.nextSeriesNo(), "002", "after deleting the highest, MAX+1 over what is left");
  const c = series.upsertFilmSeries({ name: "Third", no: "010" });
  assert.equal(series.nextSeriesNo(), "011", "gaps are kept: MAX+1, not count+1");
  ok("series No = MAX + 1, unique, gaps kept");

  // ---- episode numbering ---------------------------------------------------------------------------------------
  const s1 = a.id;
  const s3 = c.id;
  const e1 = ep.allocateEpisodeNo({ series_id: s1, draft_id: "d1" });
  assert.equal(e1.episode_no, 1, "first episode of a series is 001");
  assert.equal(ep.allocateEpisodeNo({ series_id: s1, draft_id: "d1" }).episode_no, 1, "idempotent per draft");
  assert.equal(ep.allocateEpisodeNo({ series_id: s1, draft_id: "d2" }).episode_no, 2);
  assert.equal(ep.allocateEpisodeNo({ series_id: s3, draft_id: "d3" }).episode_no, 1, "every series starts at 001");
  assert.equal(ep.allocateEpisodeNo({ series_id: s1, draft_id: "d4", known: [9] }).episode_no, 10, "numbers the Studio already holds count");
  assert.throws(() => ep.claimEpisodeNo({ series_id: s1, draft_id: "d5", episode_no: 2 }), /already|used|taken/i);
  assert.equal(ep.claimEpisodeNo({ series_id: s3, draft_id: "d5", episode_no: 2 }).episode_no, 2, "same number in another series is fine");
  ep.releaseEpisodeNo("d4");
  assert.equal(ep.allocateEpisodeNo({ series_id: s1, draft_id: "d6" }).episode_no, 3, "after release: MAX+1 over the rest");
  const moved = ep.allocateEpisodeNo({ series_id: s3, draft_id: "d1" });
  assert.equal(moved.series_id, s3);
  assert.equal(moved.episode_no, 3, "a draft moved to another series is renumbered there");
  assert.deepEqual(ep.listEpisodeRecords(s1).map((r) => r.episode_no).sort(), [2, 3]);
  ok("episode No = MAX + 1 per series, first is 001, unique per series, idempotent");

  // ---- naming and folders --------------------------------------------------------------------------------------
  assert.equal(ep.asciiSlug("Mẹ Bán Mắm, Con Bán Ế"), "Me_Ban_Mam_Con_Ban_E");
  assert.equal(ep.sceneClipStem(1, 1), "0001-1");
  assert.equal(ep.sceneClipStem(12, 3), "0003-12");
  assert.equal(ep.episodeFinalName(1, "Mẹ Bán Mắm, Con Bán Ế"), "Episode_001_Me_Ban_Mam_Con_Ban_E.mp4");
  assert.equal(ep.episodeCoverName(1), "Episode_001_Cover.png");
  assert.equal(ep.generationAttemptId("001", 3, 5, 1), "series_001_episode_003_scene_005_attempt_001");
  const paths = ep.episodePaths({ id: s1, no: "001", name: "Mẹ Bán Mắm, Con Bán Ế" }, 1);
  assert.equal(paths.root, join(process.env.FLOW_MCP_OUTPUT, "FilmSeries", "001_Me_Ban_Mam_Con_Ban_E", "Episode_001"));
  assert.equal(paths.scenes, join(paths.root, "Scenes"));
  assert.equal(paths.output, join(paths.root, "Output"));
  assert.equal(paths.cover, join(paths.root, "Cover"));
  ok("names and folder layout");

  // ---- local verification --------------------------------------------------------------------------------------
  const ref = { id: s1, no: "001", name: "Mẹ Bán Mắm, Con Bán Ế" };
  const dirs = ep.ensureEpisodePaths(ref, 1);
  assert.ok(existsSync(dirs.scenes) && existsSync(dirs.output) && existsSync(dirs.cover));
  assert.equal(ep.verifyVideoFile(join(dirs.scenes, "missing.mp4")).ok, false);
  writeFileSync(join(dirs.scenes, "empty.mp4"), "");
  assert.equal(ep.verifyVideoFile(join(dirs.scenes, "empty.mp4")).ok, false);
  writeFileSync(join(dirs.scenes, "junk.mp4"), "not a video at all");
  assert.equal(ep.verifyVideoFile(join(dirs.scenes, "junk.mp4")).ok, false);
  rmSync(join(dirs.scenes, "empty.mp4"));
  rmSync(join(dirs.scenes, "junk.mp4"));

  // Three 9:16 clips, each one solid colour with a tone, so the order can be read back from the merged file.
  const colours = { 1: "red", 2: "lime", 3: "blue" };
  const clip = (n, w = 360, h = 640) => {
    const out = join(dirs.scenes, `${ep.sceneClipStem(n, 1)}.mp4`);
    ffmpeg([
      "-f", "lavfi", "-i", `color=c=${colours[n]}:s=${w}x${h}:r=24:d=1`,
      "-f", "lavfi", "-i", `sine=frequency=${300 + n * 100}:duration=1`,
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", out,
    ]);
    return out;
  };
  const c1 = clip(1), c2 = clip(2), c3 = clip(3);
  const v = ep.verifyVideoFile(c1);
  assert.ok(v.ok && v.size > 0 && v.duration > 0.9, JSON.stringify(v));
  ok("verification: missing, empty and junk files fail; a real clip passes");

  // ---- merge ---------------------------------------------------------------------------------------------------
  const final = join(dirs.output, ep.episodeFinalName(1, ref.name));
  assert.throws(() => ep.mergeEpisodeClips([{ scene_no: 1, path: c1 }, { scene_no: 3, path: c3 }], final, [1, 2, 3]), /2/);
  assert.throws(() => ep.mergeEpisodeClips([{ scene_no: 1, path: c1 }, { scene_no: 1, path: c2 }], final, [1]), /twice|duplicate/i);
  assert.ok(!existsSync(final), "a refused merge writes nothing");
  // Given in "download order" (3, 1, 2); the result must play 1, 2, 3.
  const merged = ep.mergeEpisodeClips([{ scene_no: 3, path: c3 }, { scene_no: 1, path: c1 }, { scene_no: 2, path: c2 }], final, [1, 2, 3]);
  assert.equal(merged.reencoded, false, "matching clips are stream-copied");
  assert.equal(merged.scene_count, 3);
  assert.ok(Math.abs(merged.duration - 3) < 0.3, `duration ${merged.duration}`);
  const [w, h] = probe(final, "stream=width,height").slice(0, 2).map(Number);
  assert.deepEqual([w, h], [360, 640], "resolution and 9:16 kept");
  assert.ok(probe(final, "stream=codec_type").includes("audio"), "audio kept");
  const colourAt = (t) => {
    const raw = execFileSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", final, "-frames:v", "1", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    const [r, g, bl] = raw;
    return r > g && r > bl ? "red" : g > r && g > bl ? "lime" : "blue";
  };
  assert.deepEqual([colourAt(0.5), colourAt(1.5), colourAt(2.5)], ["red", "lime", "blue"], "scene order, not input order");
  ok("merge: scene order, stream copy, resolution/aspect/audio kept, refuses gaps and duplicates");

  // Case F: a merge that fails keeps every scene file and leaves no half-written episode; merging again works.
  const broken = join(dirs.scenes, "broken.mp4");
  writeFileSync(broken, "garbage");
  const failedOut = join(dirs.output, "failed.mp4");
  assert.throws(() => ep.mergeEpisodeClips([{ scene_no: 1, path: c1 }, { scene_no: 2, path: broken }], failedOut, [1, 2]));
  assert.ok(!existsSync(failedOut) && !existsSync(`${failedOut}.part`), "no partial episode left behind");
  assert.ok(existsSync(c1) && existsSync(c2) && existsSync(c3), "scene files kept");
  rmSync(broken);
  assert.equal(ep.mergeEpisodeClips([{ scene_no: 1, path: c1 }, { scene_no: 2, path: c2 }], failedOut, [1, 2]).scene_count, 2);
  rmSync(failedOut);
  ok("merge failure keeps scene files, writes nothing, can be merged again");

  // A clip with another size forces a re-encode, still in order and still 9:16.
  const odd = clip(2, 720, 1280);
  const final2 = join(dirs.output, "mixed.mp4");
  const m2 = ep.mergeEpisodeClips([{ scene_no: 1, path: c1 }, { scene_no: 2, path: odd }], final2, [1, 2]);
  assert.equal(m2.reencoded, true);
  const [w2, h2] = probe(final2, "stream=width,height").slice(0, 2).map(Number);
  assert.equal(w2 / h2, 9 / 16);
  ok("merge: mismatched clips are re-encoded");

  // ---- cover ---------------------------------------------------------------------------------------------------
  const logoPng = join(scratch, "logo.png");
  ffmpeg(["-f", "lavfi", "-i", "color=c=orange:s=200x120", "-frames:v", "1", logoPng]);
  const logo = `data:image/png;base64,${readFileSync(logoPng).toString("base64")}`;
  const { renderEpisodeCover, defaultCoverBlock1, defaultCoverBlock2 } = await import("../dist/film-cover.js");
  assert.equal(defaultCoverBlock1("Mẹ bán mắm, con bán ế"), "MẸ BÁN MẮM, CON BÁN Ế");
  assert.equal(defaultCoverBlock2(1, "Hook"), "TẬP 01 – HOOK");
  assert.equal(defaultCoverBlock2(12, ""), "TẬP 12");
  const coverOut = join(dirs.cover, ep.episodeCoverName(1));
  const cover = await renderEpisodeCover({
    seriesName: ref.name,
    episodeNo: 1,
    hook: "Hook",
    logo,
    clips: [c1, c2, c3],
    out: coverOut,
  });
  assert.equal(cover.logo_used, true);
  assert.equal(cover.block1, "MẸ BÁN MẮM, CON BÁN Ế");
  assert.equal(cover.block2, "TẬP 01 – HOOK");
  assert.deepEqual(probe(coverOut, "stream=width,height").slice(0, 2).map(Number), [1920, 1080]);
  const noLogo = await renderEpisodeCover({ seriesName: ref.name, episodeNo: 2, hook: "", block2: "TẬP 02 – ĐẶC BIỆT", clips: [c1], out: join(dirs.cover, "Episode_002_Cover.png") });
  assert.equal(noLogo.logo_used, false, "no logo is invented");
  ok(`cover: 1920x1080 PNG with Vietnamese text and the series logo (${coverOut})`);

  // ---- queue: a clip already in Flow is finished, never generated again ----------------------------------------
  const film_episode = { series_id: s1, episode_no: 1, scene_no: 4, attempt_id: "series_001_episode_001_scene_004_attempt_001" };
  assert.equal(filmResumeFor({ params: { film_episode, flow_title: "0001-4" }, stage: "GENERATING" }), undefined);
  assert.deepEqual(filmResumeFor({ params: { film_episode, flow_title: "0001-4" }, stage: "GENERATED", flow_assets: [{ title: "Flow title" }] }), { stage: "rename", flow_title: "0001-4", source_title: "Flow title" });
  assert.equal(filmResumeFor({ params: { film_episode, flow_title: "0001-4" }, stage: "RENAMED" }).stage, "download");
  assert.equal(filmResumeFor({ params: { film_episode, flow_title: "0001-4" }, stage: "DOWNLOADED" }).stage, "cleanup");
  const savedClipParams = { output_dir: dirs.scenes, file_stem: "0001-1", film_episode: { series_id: s1, episode_no: 1, scene_no: 1, attempt_id: "x" }, flow_title: "0001-1" };
  assert.ok(verifiedLocalFilmClip(savedClipParams));
  assert.equal(filmResumeFor({ params: savedClipParams, stage: "DOWNLOADING" }).stage, "cleanup", "retry after a saved file is cleanup only");
  assert.ok(sameFilmScene({ film_episode }, { film_episode: { ...film_episode, attempt_id: "other" } }));
  assert.ok(!sameFilmScene({ film_episode }, { film_episode: { ...film_episode, episode_no: 2 } }));

  const calls = [];
  const q = new JobQueue(async (job) => {
    calls.push(job.params.resume_film?.stage ?? "generate");
    if (calls.length === 1) {
      job.stage = "RENAMED";
      throw new Error("download timed out");
    }
    return ["/tmp/0001-4.mp4"];
  });
  const job = q.add({ prompt: "p", type: "video", max_credits: 4, file_stem: "0001-4", flow_title: "0001-4", film_episode, fast_film: true, trash_after_download: true });
  for (let i = 0; i < 50 && job.status !== "done" && job.status !== "failed"; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(job.status, "done");
  assert.deepEqual(calls, ["generate", "download"], "the failed download retried the same clip; nothing generated twice");

  const calls2 = [];
  const q2 = new JobQueue(async (job) => {
    calls2.push(job.params.resume_film?.stage ?? "generate");
    job.stage = job.stage ?? "GENERATED";
    throw new Error("rename failed");
  });
  const job2 = q2.add({ prompt: "p", type: "video", max_credits: 4, file_stem: "0001-5", flow_title: "0001-5", film_episode: { ...film_episode, scene_no: 5 }, fast_film: true });
  for (let i = 0; i < 50 && job2.status !== "failed"; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(job2.status, "failed");
  assert.equal(calls2.filter((c) => c === "generate").length, 1, "retries are capped and never regenerate");
  assert.match(job2.error, /without generating again/);
  q2.retry(job2.id);
  assert.equal(job2.params.resume_film.stage, "rename", "manual Retry resumes the step, not the generation");
  ok("queue: failed rename/download resumes the same clip, capped, never regenerates");

  // ---- generate(): verified scenes are skipped, a scene already in the queue is not queued twice ----------------
  const { LocalCore } = await import("../dist/core.js");
  const core = new LocalCore();
  core.queue = new JobQueue(() => new Promise(() => {}));
  const scene = (scene_no) => ({
    prompt: "Một cảnh quay ngắn.",
    type: "video",
    model: "Omni 1.1 Flash",
    duration: 4,
    resolution: "360p",
    max_credits: 10,
    film_episode: { series_id: s1, episode_no: 1, scene_no, attempt_id: `series_001_episode_001_scene_00${scene_no}_attempt_001` },
  });
  const done = await core.generate({ project: "0001", scenes: [scene(2)] });
  assert.equal(done.jobs.length, 0);
  assert.equal(done.already_done[0].scene_no, 2, "scene 2's verified local clip is not generated again");
  const first = await core.generate({ project: "0001", scenes: [scene(7)] });
  assert.equal(first.jobs.length, 1);
  assert.equal(first.jobs[0].film_episode.scene_no, 7);
  const params = core.queue.get(first.jobs[0].id).params;
  assert.equal(params.file_stem, "0001-7");
  assert.equal(params.flow_title, "0001-7");
  assert.equal(params.output_dir, dirs.scenes);
  assert.equal(params.trash_after_download, true);
  const again = await core.generate({ project: "0001", scenes: [scene(7)] });
  assert.deepEqual(again.reused, [first.jobs[0].id], "double click: the running job is returned, not a second one");
  assert.equal(core.queue.list().length, 1);
  await assert.rejects(core.generate({ project: "0001", scenes: [{ ...scene(8), film_episode: { ...scene(8).film_episode, series_id: "gone" } }] }), /not found/i);
  ok("generate: verified scenes skipped, duplicate submits deduped, canonical name and folder");

  // Merge + cover through the core, as the Studio calls them. Case G: a failed cover keeps the finished episode.
  ep.allocateEpisodeNo({ series_id: s1, draft_id: "draft-ep1", known: [] });
  const rec = ep.listEpisodeRecords(s1).find((r) => r.draft_id === "draft-ep1");
  const epDirs = ep.ensureEpisodePaths(ref, rec.episode_no);
  for (const n of [1, 2]) execFileSync("cp", [[c1, c2][n - 1], join(epDirs.scenes, `${ep.sceneClipStem(n, rec.episode_no)}.mp4`)]);
  const mergedCore = await core.film_episode_merge({ draft_id: "draft-ep1", series_id: s1, episode_no: rec.episode_no, scene_nos: [1, 2], hook: "Hook" });
  assert.equal(mergedCore.episode.merge_status, "completed");
  assert.equal(mergedCore.episode.generated_scenes, 2);
  assert.ok(mergedCore.episode.completed_at);
  await assert.rejects(core.film_episode_cover({ draft_id: "draft-ep1", series_id: s1, episode_no: rec.episode_no, hook: "", background_image: join(scratch, "no-such-background.png") }), /Cover failed: The background image file was not found/);
  const afterFail = ep.listEpisodeRecords(s1).find((r) => r.draft_id === "draft-ep1");
  assert.equal(afterFail.cover.status, "failed");
  assert.equal(afterFail.final_video, mergedCore.path, "the episode stays completed when its cover fails");
  assert.ok(existsSync(mergedCore.path));
  const coverCore = await core.film_episode_cover({ draft_id: "draft-ep1", series_id: s1, episode_no: rec.episode_no, hook: "Hook" });
  assert.equal(coverCore.cover.status, "ready");
  assert.equal(coverCore.cover.logo_used, false);
  assert.equal(ep.listEpisodeRecords(s1).find((r) => r.draft_id === "draft-ep1").cover.status, "ready");
  ok("core merge updates the episode record; a failed cover keeps the episode and can be regenerated alone");

  // ---- Studio decisions ----------------------------------------------------------------------------------------
  const sel = { selected: true, prompt: "x" };
  assert.equal(lib.episodeSceneAction(sel, { verified: true, jobActive: false }), "skip-verified");
  assert.equal(
    lib.episodeSceneAction({ ...sel, flowStage: "DOWNLOADING", attemptId: "a" }, { verified: true, jobActive: false }),
    "skip-verified",
    "verified local file must not resume-download",
  );
  assert.equal(
    lib.episodeSceneAction({ ...sel, status: "ready_to_merge", flowStage: "DOWNLOADING" }, { verified: false, jobActive: false }),
    "skip",
  );
  assert.equal(lib.episodeSceneAction({ ...sel, status: "generated_on_flow", flowTitle: "0001-1" }, { verified: false, jobActive: false }), "generate", "something in Flow is never adopted");
  assert.equal(lib.episodeSceneAction({ ...sel, jobId: "j" }, { verified: false, jobActive: true }), "poll");
  assert.equal(lib.episodeSceneAction({ ...sel, attemptId: "a", flowStage: "GENERATED", flowSourceTitle: "t" }, { verified: false, jobActive: false }), "resume-rename");
  assert.equal(lib.episodeSceneAction({ ...sel, attemptId: "a", flowStage: "DOWNLOADING" }, { verified: false, jobActive: false }), "resume-download");
  assert.equal(lib.episodeSceneAction({ ...sel, flowStage: "RENAMED" }, { verified: false, jobActive: false }), "generate", "no attempt id, no resume");
  assert.equal(lib.episodeSceneAction({ ...sel, status: "failed", attemptId: "a", flowStage: "GENERATING" }, { verified: false, jobActive: false }), "generate", "case A: a failed generation gets a fresh attempt");
  assert.equal(lib.episodeSceneAction({ selected: true, prompt: " " }, { verified: false, jobActive: false }), "empty");
  assert.equal(lib.episodeSceneAction({ selected: false, prompt: "x" }, { verified: true, jobActive: false }), "skip");
  assert.equal(lib.episodeSceneStatusFromJob({ status: "running", stage: "GENERATING" }), "generating");
  assert.equal(lib.episodeSceneStatusFromJob({ status: "running", stage: "GENERATED" }), "renaming");
  assert.equal(lib.episodeSceneStatusFromJob({ status: "running", stage: "DOWNLOADING" }), "downloading");
  assert.equal(lib.episodeSceneStatusFromJob({ status: "running", stage: "DOWNLOADED" }), "cleaning_up");
  assert.equal(lib.episodeSceneStatusFromJob({ status: "queued", stage: "RENAMED" }), "downloading");
  assert.equal(lib.episodeSceneStatusFromJob({ status: "done", files: ["a.mp4"] }), "ready_to_merge");
  assert.equal(lib.episodeSceneStatusFromJob({ status: "done", files: [] }), "failed");
  const counts = lib.episodeCounts([
    { status: "ready_to_merge" }, { status: "downloading" }, { status: "failed" }, { status: "skipped" }, { status: "pending" },
  ]);
  assert.deepEqual(counts, { scenes: 4, generated: 2, downloaded: 1, failed: 1, completed: 0 });
  assert.equal(lib.episodeProgress({ scenes: 2, generated: 2, downloaded: 2, failed: 0, completed: 0 }, false), 90);
  assert.ok(lib.episodeProgress({ scenes: 1, generated: 1, downloaded: 1, failed: 0, completed: 0 }, false) < 100, "never 100% before the merge");
  assert.equal(lib.episodeProgress({ scenes: 1, generated: 1, downloaded: 1, failed: 0, completed: 1 }, true), 100);
  assert.equal(lib.nextNumber([]), 1);
  assert.equal(lib.nextNumber(["001", "004", null, "x"]), 5);
  assert.equal(lib.statusBadge("ready_to_merge"), "READY TO MERGE");
  assert.equal(lib.statusBadge("cleaning_up"), "CLEANING UP");
  ok("Studio: only verified local clips skip, statuses, counts, progress never 100% early");

  console.log("film-episode tests passed");
} finally {
  if (!process.env.KEEP_SCRATCH) rmSync(scratch, { recursive: true, force: true });
  else console.log(`scratch kept: ${scratch}`);
}
process.exit(0);
