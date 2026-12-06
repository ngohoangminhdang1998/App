// Types a prompt with @mentions into the open Flow project's composer through the driver, shows the result, then
// clears it. Never presses Start generation, so it spends nothing.
// Usage: node scripts/try-mentions.mjs 'Hello @DEN and @KHOADAUBO walk in.'
import { chromium } from "playwright-core";
import { typePrompt } from "../dist/flow.js";

const prompt = process.argv[2] ?? "Hello @DEN and @KHOADAUBO walk in.";
const browser = await chromium.connectOverCDP("http://127.0.0.1:9333");
const page = browser
  .contexts()
  .flatMap((c) => c.pages())
  .find((p) => /flow\.google\.com\/project\/[^/]+\/?(\?|$)/.test(p.url()));
if (!page) throw new Error("No Flow project grid tab open");

const t0 = Date.now();
let error = null;
try {
  await typePrompt(page, prompt);
} catch (e) {
  error = e.message;
}
const editor = page.locator("flow-base-prompt-box .ProseMirror").first();
const result = await editor.evaluate((el) => ({
  text: el.innerText,
  chips: [...el.querySelectorAll("span.mention-chip")].map((c) => ({
    name: c.textContent.trim(),
    type: c.getAttribute("data-reference-type"),
    id: c.getAttribute("data-entity-id"),
  })),
  html: el.innerHTML.slice(0, 1500),
}));
console.log(JSON.stringify({ seconds: (Date.now() - t0) / 1000, error, ...result }, null, 2));

await page.getByRole("button", { name: "Clear prompt" }).click({ timeout: 5000 }).catch(() => {});
await page.waitForTimeout(800);
console.log("after clear:", JSON.stringify(await editor.innerText()));
await browser.close().catch(() => {});
