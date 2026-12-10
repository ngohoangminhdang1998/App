import assert from "node:assert/strict";
import {
  applyCoverLayoutPreset,
  coverLayoutWarnings,
  coverTitleLine,
  coverLayoutPayloadForSave,
  legacyCoverLayout,
  normalizeCoverLayout,
  COVER_CANVAS_W,
  COVER_CANVAS_H,
  boxToPx,
} from "../dist/film-cover-layout.js";

assert.equal(coverTitleLine(1, "hook"), "001 – HOOK");
assert.equal(coverTitleLine(12, ""), "012");

const payload = coverLayoutPayloadForSave(legacyCoverLayout());
assert.ok(payload?.block2);
assert.equal("block1" in payload, false);

const leg = legacyCoverLayout();
assert.equal(leg.version, 1);
const px = boxToPx(leg.block2);
assert.ok(px.width > 400 && px.left < 120);

const top = applyCoverLayoutPreset("top-center", leg);
assert.ok(top.block2.y < 0.15);
assert.equal(top.block2.align, "center");

const warn = coverLayoutWarnings({
  ...leg,
  safeZoneEnabled: true,
  safeZones: [{ id: "f", x: leg.block2.x, y: leg.block2.y, w: leg.block2.w, h: leg.block2.h }],
});
assert.ok(warn.some((w) => /title/i.test(w)));

const round = normalizeCoverLayout({ block1: { x: 2, y: -1, w: 0.5, h: 0.2, align: "left" } });
assert.ok(round.block1.x <= 1 && round.block1.y >= 0);

assert.equal(COVER_CANVAS_W, 1080);
assert.equal(COVER_CANVAS_H, 1920);
console.log("film-cover-layout tests passed");