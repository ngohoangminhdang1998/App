// Read-only mapping of Flow's "@" mention picker. Never submits; clears the composer afterwards.
// Usage: node scripts/map-mention-picker.mjs [query]
import { chromium } from "playwright-core";

const query = process.argv[2] ?? "";
const browser = await chromium.connectOverCDP("http://127.0.0.1:9333");
const pages = browser.contexts().flatMap((c) => c.pages());
const page = pages.find((p) => /flow\.google\.com\/project\/[^/]+\/?(\?|$)/.test(p.url()));
if (!page) throw new Error("No Flow project grid tab open: " + pages.map((p) => p.url()).join(", "));
console.log("page:", page.url());

const editor = page.locator("flow-base-prompt-box .ProseMirror").first();
await editor.waitFor({ state: "visible", timeout: 15000 });
await editor.click();
await page.keyboard.press("ControlOrMeta+a");
await page.keyboard.press("Backspace");

const snapshotNew = async (label) => {
  await page.waitForTimeout(1500);
  const info = await page.evaluate(() => {
    const vis = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
    };
    const pick = [
      ...document.querySelectorAll(
        '[role="listbox"],[role="dialog"],[role="menu"],[role="combobox"],[role="tablist"],.cdk-overlay-pane,[data-radix-popper-content-wrapper]',
      ),
    ].filter(vis);
    return pick.map((el) => ({
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute("role"),
      aria: el.getAttribute("aria-label"),
      cls: String(el.className).slice(0, 120),
      text: el.innerText.replace(/\s+/g, " ").slice(0, 400),
      html: el.outerHTML.replace(/\s+/g, " ").slice(0, 1500),
    }));
  });
  console.log(`\n===== ${label}: ${info.length} visible popup-ish elements =====`);
  for (const i of info) console.log(JSON.stringify(i, null, 1));
  const aria = await page.locator("body").ariaSnapshot().catch((e) => "aria failed: " + e.message);
  const lines = aria.split("\n");
  const idx = lines.findIndex((l) => /listbox|dialog|Asset|Characters|option/i.test(l));
  console.log(`\n----- aria (around first picker-ish line ${idx}) -----`);
  console.log(lines.slice(Math.max(0, idx - 15), idx + 60).join("\n"));
  console.log("editor html:", (await editor.innerHTML()).slice(0, 800));
};

await page.keyboard.type("@", { delay: 120 });
await snapshotNew("after @");
if (query) {
  await page.keyboard.type(query, { delay: 120 });
  await snapshotNew(`after @${query}`);
}

await page.keyboard.press("Escape");
await page.waitForTimeout(600);
await editor.click();
await page.keyboard.press("ControlOrMeta+a");
await page.keyboard.press("Backspace");
console.log("\nfinal editor text:", JSON.stringify(await editor.innerText()));
await browser.close().catch(() => {});
