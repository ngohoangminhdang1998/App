// Live check of the Film Series grid steps on a THROWAWAY image (Nano Banana, 0 credits): make one image, rename it
// the way an episode clip is renamed, find it by its new title in the newest tiles, refuse a title that is not near
// the top, then move only that tile to Flow's Trash. Stop the queue of any other process first.
// Usage: node scripts/try-film-tile-ops.mjs [title of a throwaway image already at the top, to skip making one]
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "tile-ops-"));
process.env.FLOW_MCP_HOME = join(scratch, "home");
process.env.FLOW_MCP_OUTPUT = join(scratch, "out");
process.env.FLOW_MCP_PORT = "8799";

const { LocalCore } = await import("../dist/core.js");
const { getFlowPage } = await import("../dist/chrome.js");
const { filmTileOps } = await import("../dist/flow.js");
const { ensureProjectGrid, topTileByTitle, topTitles, renameFreshTile, trashTopTile, FILM_TOP_WINDOW } = filmTileOps;

const stamp = Date.now().toString(36).slice(-5);
const project = `zzTile${stamp}`;
let madeAs = process.argv[2] || "";
if (!madeAs) {
const core = new LocalCore();
const t0 = Date.now();
const queued = await core.generate({
  project,
  scenes: [{ prompt: "A single red apple on a plain white table, soft daylight, product photo.", type: "image", max_credits: 0 }],
});
const id = queued.jobs[0].id;
let job;
for (;;) {
  job = core.queue.get(id);
  if (job.status === "done" || job.status === "failed") break;
  await new Promise((r) => setTimeout(r, 2000));
}
assert.equal(job.status, "done", job.error);
madeAs = job.flow_assets?.[0]?.title || `${project}-scene-01`;
console.log(`image made in ${Math.round((Date.now() - t0) / 1000)} s, titled "${madeAs}", credits ${job.credits ?? 0}`);
}

const page = await getFlowPage();
await ensureProjectGrid(page);
const top = await topTitles(page, FILM_TOP_WINDOW);
console.log("newest tiles:", top);
assert.ok(top.includes(madeAs), "the new image is among the newest tiles");

const clipTitle = `zz-${stamp}-0001`;
await renameFreshTile(page, `title:${madeAs}`, clipTitle, FILM_TOP_WINDOW);
const afterRename = await topTitles(page, FILM_TOP_WINDOW);
assert.ok(afterRename.includes(clipTitle), "renamed in Flow");
console.log(`renamed to "${clipTitle}"`);

const found = await topTileByTitle(page, clipTitle, FILM_TOP_WINDOW)();
assert.equal(await found.getAttribute("aria-label"), clipTitle);
await assert.rejects(topTileByTitle(page, clipTitle, 0)(), /not among the newest/);
await assert.rejects(topTileByTitle(page, `zz-${stamp}-missing`, FILM_TOP_WINDOW)(), /not in the grid/);
console.log("found by exact title in the newest tiles; refused outside the window and when missing");

await trashTopTile(page, clipTitle, FILM_TOP_WINDOW);
const afterTrash = await topTitles(page, FILM_TOP_WINDOW);
assert.ok(!afterTrash.includes(clipTitle), "moved to Flow's Trash");
console.log(`moved "${clipTitle}" to Flow's Trash; newest tiles now:`, afterTrash);
process.exit(0);
