// Read-only: where (if anywhere) a video tile in the Flow grid exposes its media uuid.
import { chromium } from "playwright-core";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9333");
const page = browser
  .contexts()
  .flatMap((c) => c.pages())
  .find((p) => /flow\.google\.com\/project\/[^/]+\/?(\?|$)/.test(p.url()));
if (!page) throw new Error("No Flow project grid tab open");
const out = await page.evaluate(() => {
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  const tiles = [...document.querySelectorAll("flow-grid-tile-container")].filter((t) => t.querySelector("flow-video-tile")).slice(0, 3);
  return tiles.map((t) => {
    const hits = [];
    for (const el of [t, ...t.querySelectorAll("*")]) {
      for (const a of el.attributes) if (UUID.test(a.value) || /id|media|key|href/i.test(a.name)) hits.push(`${el.tagName.toLowerCase()}[${a.name}]=${a.value.slice(0, 140)}`);
    }
    const ng = [];
    for (const el of [t, ...t.querySelectorAll("*")]) {
      const ctx = el.__ngContext__;
      if (ctx !== undefined) ng.push(el.tagName.toLowerCase());
    }
    return { label: t.getAttribute("aria-label"), hits: hits.slice(0, 30), ngElements: [...new Set(ng)].slice(0, 10), html: t.outerHTML.replace(/<svg[\s\S]*?<\/svg>/g, "").slice(0, 1800) };
  });
});
console.log(JSON.stringify(out, null, 1));
await browser.close().catch(() => {});
