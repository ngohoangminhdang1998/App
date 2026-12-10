import assert from "node:assert/strict";
import { isPortraitPosterLogo, readImageDimensions } from "../dist/film-cover.js";

assert.equal(isPortraitPosterLogo(941, 1672), true);
assert.equal(isPortraitPosterLogo(380, 160), false);
assert.equal(isPortraitPosterLogo(1080, 1080), false);

const logo = process.env.FLOW_MCP_TEST_LOGO;
if (logo) {
  const d = readImageDimensions(logo);
  assert.ok(d && d.w > 0 && d.h > 0);
  assert.equal(isPortraitPosterLogo(d.w, d.h), d.h / d.w >= 1.15);
}

console.log("film-cover tests passed");