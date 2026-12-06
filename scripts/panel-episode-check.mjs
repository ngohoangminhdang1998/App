// Drives the real Studio page against a scratch server whose queue stands in for Google Flow: each job walks
// GENERATING -> GENERATED -> RENAMED -> DOWNLOADING -> DOWNLOADED -> DELETED_FROM_FLOW and writes a real clip.
// Nothing reaches Flow and no credits are spent. Usage: node scripts/panel-episode-check.mjs [screenshot-dir]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "panel-episode-"));
const shots = process.argv[2] || scratch;
mkdirSync(shots, { recursive: true });
process.env.FLOW_MCP_HOME = join(scratch, "home");
process.env.FLOW_MCP_OUTPUT = join(scratch, "out");
process.env.FLOW_MCP_PORT = "8799";
mkdirSync(process.env.FLOW_MCP_HOME, { recursive: true });

const { LocalCore } = await import("../dist/core.js");
const { startServer } = await import("../dist/server.js");
const { JobQueue } = await import("../dist/queue.js");
const { chromium } = await import("playwright-core");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const colours = ["red", "lime", "blue", "yellow"];
const generated = [];
const resumed = [];
const failDownloadOnce = new Set(["1:2"]); // episode:scene  (case C: same clip retried)
const cleanupFailOnce = new Set(["1:3"]); // case E: cleanup retried on its own
let slowScene = ""; // case H: a job still running when the page reloads
const core = new LocalCore();
core.queue = new JobQueue(async (job) => {
  const p = job.params;
  if (!p.film_episode) throw new Error("only Film Series jobs are expected here");
  const key = `${p.film_episode.episode_no}:${p.film_episode.scene_no}`;
  const out = join(p.output_dir, `${p.file_stem}.mp4`);
  if (p.resume_film) resumed.push(`${key}:${p.resume_film.stage}`);
  if (p.resume_film?.stage === "cleanup") {
    assert.ok(existsSync(out), "cleanup only runs for a saved clip");
    job.cleanup_pending = false;
    job.stage = "DELETED_FROM_FLOW";
    return [out];
  }
  if (!p.resume_film) {
    generated.push(p.film_episode.attempt_id);
    job.stage = "GENERATING";
    await sleep(slowScene === key ? 6000 : 600);
    job.stage = "GENERATED";
    job.flow_assets = [{ title: "Flow's own title", id: "title:Flow's own title" }];
    await sleep(400);
  }
  job.stage = "RENAMED";
  await sleep(300);
  job.stage = "DOWNLOADING";
  if (failDownloadOnce.delete(key)) throw new Error("download timed out (simulated)");
  const n = p.film_episode.scene_no;
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", `color=c=${colours[(n - 1) % colours.length]}:s=360x640:r=24:d=1`,
    "-f", "lavfi", "-i", `sine=frequency=${300 + n * 100}:duration=1`,
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", out,
  ]);
  job.stage = "DOWNLOADED";
  await sleep(300);
  if (cleanupFailOnce.delete(key)) {
    job.cleanup_pending = true;
    return [out];
  }
  job.stage = "DELETED_FROM_FLOW";
  return [out];
});
const jobsView = () => core.queue.list().map((j) => ({ ...j, film_episode: j.params.film_episode }));
core.status = async () => ({
  jobs: jobsView(),
  active_provider: "google-flow",
  flow: { signedIn: true, inProject: true, ready: true, url: "https://labs.google/fx/tools/flow/project/test" },
  credits: 1000,
});
core.characters = async () => ({ characters: [] });
core.assets = async () => ({ assets: [] });
core.picker_list = async () => ({ rows: [] });
core.flow_projects = async () => ({ projects: [] });
await core.provider_select({ provider: "google-flow" });
await startServer(core);

const errors = [];
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.addInitScript(() => sessionStorage.setItem("tedverse-gate-done", "1"));
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message} ${String(e.stack).split("\n").slice(1, 14).join(" | ")}`));
page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
const confirmIfAsked = async () => {
  const ok = page.locator("#confirmDlgOk");
  if (await ok.isVisible().catch(() => false)) await ok.click();
};
const script = [1, 2, 3].map((n) => `=== SCENE 00${n} ===
Create a photorealistic cinematic comedy video.
Vertical 9:16. EXACTLY 4 SECONDS.
A Vietnamese market stall at morning, a mother arranges jars of fish sauce, scene ${n}.
LANGUAGE AND AUDIO: Vietnamese.
AUDIO: market ambience.`).join("\n\n");

try {
  await page.goto("http://127.0.0.1:8799/", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.FilmScript && typeof window.FilmScript.episodeSceneAction === "function", null, { timeout: 15000 });

  await page.click("#fs_library_new");
  await page.waitForSelector("#fs_name", { state: "visible" });
  assert.equal(await page.inputValue("#fs_no"), "001", "series No auto-filled");
  await page.fill("#fs_name", "Mẹ bán mắm, con bán ế");
  await page.click("#fs_save");
  await page.waitForSelector("#af_library_new", { state: "visible" });

  const newEpisode = async () => {
    await page.click("#af_library_new");
    await sleep(400);
    await confirmIfAsked();
    await page.waitForSelector("#af_script", { state: "visible" });
    await page.waitForFunction(() => document.querySelector("#af_episode_no")?.value, null, { timeout: 10000 });
    return page.inputValue("#af_episode_no");
  };
  assert.equal(await newEpisode(), "001", "first episode of the series is 001");

  await page.fill("#af_script", script);
  await page.click("#af_preview");
  await sleep(800);
  await confirmIfAsked();
  await page.fill("#af_hook", "Hook");
  await page.dispatchEvent("#af_hook", "input");
  await page.screenshot({ path: join(shots, "1-before-generate.png"), fullPage: false });

  // Double click: the second press must not start a second run or queue anything twice.
  await page.click("#roll");
  await page.click("#roll").catch(() => {});
  for (let i = 0; i < 10; i++) { await sleep(300); await confirmIfAsked(); }
  await page.waitForSelector("#af_cover_img:not([hidden])", { timeout: 120000 });
  await sleep(800);
  await page.screenshot({ path: join(shots, "2-after-merge.png"), fullPage: true });

  const dash = await page.locator("#af_episode_dash").innerText();
  const ep = join(process.env.FLOW_MCP_OUTPUT, "FilmSeries", "001_Me_Ban_Mam_Con_Ban_E", "Episode_001");
  const scenes = readdirSync(join(ep, "Scenes")).sort();
  assert.deepEqual(scenes, ["0001-1.mp4", "0001-2.mp4", "0001-3.mp4"]);
  assert.ok(existsSync(join(ep, "Output", "Episode_001_Me_Ban_Mam_Con_Ban_E.mp4")), "final episode written");
  assert.ok(existsSync(join(ep, "Cover", "Episode_001_Cover.png")), "cover written");
  assert.equal(generated.length, 3, `each scene generated exactly once (${generated.join(", ")})`);
  assert.ok(resumed.includes("1:2:download"), `the failed download was retried on the same clip (${resumed.join(", ")})`);
  assert.equal(core.queue.list().filter((j) => !j.params.prompt.startsWith("(resume")).length, 3, "no duplicate jobs from the double click");
  assert.ok(resumed.includes("1:3:cleanup"), `the pending Flow cleanup was retried on its own (${resumed.join(", ")})`);
  assert.match(dash, /Completed/);
  assert.match(dash, /Merged/);

  // Generate again: every scene's clip verifies locally, so nothing is generated; the merge just runs again.
  await page.click("#roll");
  for (let i = 0; i < 8; i++) { await sleep(300); await confirmIfAsked(); }
  await page.waitForFunction(() => !/Moving|moving/.test(document.querySelector("#af_prog_step")?.textContent || ""), null, { timeout: 30000 });
  await sleep(3000);
  assert.equal(generated.length, 3, "a rerun with verified clips generates nothing");
  assert.ok(resumed.includes("1:3:cleanup"), `the pending Flow cleanup was retried on its own (${resumed.join(", ")})`);
  assert.equal(resumed.filter((r) => r.startsWith("1:3:") && !r.endsWith("cleanup")).length, 0, "no re-download for the cleanup case");

  // Edit block 2 and regenerate only the cover.
  await page.fill("#af_cover_b2", "TẬP 01 – MỞ MÀN");
  await page.click("#af_cover_go");
  await page.waitForFunction(() => /Cover saved|series logo|no series logo/.test(document.querySelector("#af_cover_status")?.textContent || ""), null, { timeout: 30000 });
  assert.equal(generated.length, 3, "a new cover does not touch the videos");
  await sleep(600);
  await page.locator("#af_cover_sect").screenshot({ path: join(shots, "3-cover-section.png") });

  // A second episode in the same series is 002.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.click("#af_back_list");
  await page.waitForSelector("#af_library_new", { state: "visible" });
  await sleep(800);
  await page.locator("#af_library_host").screenshot({ path: join(shots, "4-episode-list.png") });
  assert.equal(await newEpisode(), "002", "second episode is 002");

  // Case H: reload while scene 1 of episode 2 is still generating, then press Generate again.
  slowScene = "2:1";
  await page.fill("#af_script", script.split("\n\n").slice(0, 2).join("\n\n"));
  await page.click("#af_preview");
  await sleep(800);
  await confirmIfAsked();
  const before = generated.length;
  await page.click("#roll");
  for (let i = 0; i < 6; i++) { await sleep(300); await confirmIfAsked(); }
  await page.waitForFunction(() => /GENERATING/.test(document.querySelector("#af_list")?.innerText || ""), null, { timeout: 15000 });
  await page.reload({ waitUntil: "domcontentloaded" });
  if (!(await page.locator("#af_script").isVisible().catch(() => false))) {
    await page.locator("#af_library_host").getByRole("button", { name: "002", exact: true }).click();
    await page.waitForSelector("#af_script", { state: "visible" });
  }
  await page.waitForSelector("#roll:not([disabled])", { timeout: 20000 });
  await sleep(1500);
  await page.click("#roll");
  for (let i = 0; i < 6; i++) { await sleep(300); await confirmIfAsked(); }
  const ep2 = join(process.env.FLOW_MCP_OUTPUT, "FilmSeries", "001_Me_Ban_Mam_Con_Ban_E", "Episode_002", "Output", "Episode_002_Me_Ban_Mam_Con_Ban_E.mp4");
  for (let i = 0; i < 120 && !existsSync(ep2); i++) await sleep(500);
  assert.ok(existsSync(ep2), "episode 2 merged after the reload");
  assert.equal(generated.length - before, 2, `after a reload each scene of episode 2 was generated once (${generated.slice(before).join(", ")})`);

  console.log(JSON.stringify({ ok: true, dash, errors, shots }, null, 2));
} catch (err) {
  await page.screenshot({ path: join(shots, "failure.png"), fullPage: true }).catch(() => {});
  console.log(JSON.stringify({ ok: false, error: String(err?.stack || err), errors, jobs: jobsView().map((j) => ({ id: j.id, status: j.status, stage: j.stage, error: j.error })), shots }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
  process.exit(process.exitCode ?? 0);
}
