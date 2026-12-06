import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

process.env.FLOW_MCP_HOME = mkdtempSync(join(tmpdir(), "flow-home-"));
const filmsRoot = mkdtempSync(join(tmpdir(), "films-root-"));
const defaultRoot = mkdtempSync(join(tmpdir(), "films-default-"));
process.env.FLOW_MCP_OUTPUT = defaultRoot;

const { saveFilmsRoot } = await import("../dist/film-output.js");
saveFilmsRoot(filmsRoot);

const realFolder = join(filmsRoot, "0054 - Xin chao hook");
mkdirSync(realFolder, { recursive: true });
writeFileSync(join(realFolder, "scene-01.mp4"), Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]));

const emptyCanonical = join(filmsRoot, "0054");
mkdirSync(emptyCanonical, { recursive: true });

const { resolveFilmProjectDir, countSceneClipVideos } = await import("../dist/film-output.js");

assert.equal(countSceneClipVideos(realFolder, "0054"), 1);
assert.equal(countSceneClipVideos(emptyCanonical, "0054"), 0);

const resolved = resolveFilmProjectDir("0054", "", { localPaths: [] });
assert.equal(resolved, realFolder);

const resolvedHook = resolveFilmProjectDir("0054", "wrong hook", { localPaths: [] });
assert.equal(resolvedHook, realFolder);

console.log("film-output-resolve.test.mjs OK");