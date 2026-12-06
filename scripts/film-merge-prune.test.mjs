import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { flowTitlesForClip, pruneProjectVideosExceptFinal } from "../dist/film-merge-local.js";
import { filmAssetTitleMatches } from "../dist/film-numbers.js";

const dir = mkdtempSync(join(tmpdir(), "flow-prune-"));
mkdirSync(dir, { recursive: true });
const finalPath = join(dir, "0001-Final.mp4");
writeFileSync(finalPath, Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]));
writeFileSync(join(dir, "scene-01.mp4"), Buffer.from([1]));
writeFileSync(join(dir, "scene-02.webm"), Buffer.from([2]));
writeFileSync(join(dir, "clip-03.mp4"), Buffer.from([3]));
writeFileSync(join(dir, "0000-Final.mp4"), Buffer.from([4]));
writeFileSync(join(dir, "scene-01.jpeg"), Buffer.from([5]));

const { removed, kept } = pruneProjectVideosExceptFinal(dir, finalPath);
assert.equal(kept, finalPath);
assert.equal(removed.length, 4);
assert.ok(existsSync(finalPath));
assert.ok(existsSync(join(dir, "scene-01.jpeg")));
assert.ok(!existsSync(join(dir, "scene-01.mp4")));

const names = flowTitlesForClip("0054", { stem: "scene-01", flow_title: "0054-1" });
assert.ok(names.includes("0054-1"));
assert.ok(names.includes("scene-01"));
assert.ok(names.includes("0054-scene-01"));

const batchNames = flowTitlesForClip("0054", { stem: "0054-2", flow_title: "0054-2" });
assert.ok(batchNames.includes("0054-2"));
assert.equal(batchNames[0], "0054-2");

assert.ok(filmAssetTitleMatches("0054-1", "0054-1"));
assert.ok(!filmAssetTitleMatches("0054-13", "0054-1"));
assert.ok(!filmAssetTitleMatches("0054-10", "0054-1"));

console.log("film-merge-prune.test.mjs OK");