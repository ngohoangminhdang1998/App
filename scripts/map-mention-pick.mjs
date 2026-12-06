// Read-only-ish mapping: "@<name>" -> click the character -> what happens. Never submits; clears afterwards.
// Usage: node scripts/map-mention-pick.mjs DEN
import { chromium } from "playwright-core";

const name = process.argv[2] ?? "DEN";
const browser = await chromium.connectOverCDP("http://127.0.0.1:9333");
const page = browser
  .contexts()
  .flatMap((c) => c.pages())
  .find((p) => /flow\.google\.com\/project\/[^/]+\/?(\?|$)/.test(p.url()));
if (!page) throw new Error("No Flow project grid tab open");
const editor = page.locator("flow-base-prompt-box .ProseMirror").first();
const list = page.getByRole("listbox", { name: "Asset list" });
const dump = async (label) => {
  await page.waitForTimeout(1200);
  const pop = await page.locator("flow-add-menu-popover-content").isVisible().catch(() => false);
  const addBtn = await page.getByRole("button", { name: "Add to prompt" }).count();
  const addVisible = await page.getByRole("button", { name: "Add to prompt" }).first().isVisible().catch(() => false);
  const search = await page
    .locator("flow-add-menu-popover-content input")
    .evaluateAll((els) => els.map((e) => ({ ph: e.getAttribute("placeholder"), aria: e.getAttribute("aria-label"), v: e.value })))
    .catch(() => []);
  const opts = pop
    ? await list.getByRole("option").evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, " ").trim()).slice(0, 15))
    : [];
  const ingredient = await page.getByRole("button", { name: "Ingredient" }).count();
  const boxChips = await page
    .locator("flow-base-prompt-box")
    .evaluate((el) =>
      [...el.querySelectorAll("button,[role=button],img")]
        .map((b) => `${b.tagName.toLowerCase()}|${b.getAttribute("aria-label") ?? ""}|${(b.innerText || b.getAttribute("alt") || "").replace(/\s+/g, " ").slice(0, 40)}`)
        .slice(0, 30),
    )
    .catch(() => []);
  console.log(`\n== ${label} ==`);
  console.log({ popoverOpen: pop, addToPromptCount: addBtn, addVisible, search, ingredientButtons: ingredient });
  console.log("options:", opts);
  console.log("editor html:", (await editor.innerHTML()).slice(0, 1500));
  console.log("prompt-box controls:", boxChips);
};

await editor.click();
await page.keyboard.press("ControlOrMeta+a");
await page.keyboard.press("Backspace");
await page.keyboard.type("Hello ", { delay: 60 });
await page.keyboard.type("@", { delay: 120 });
await list.waitFor({ state: "visible", timeout: 8000 });
await page.keyboard.type(name, { delay: 120 });
await dump(`typed @${name}`);

const charTab = page.getByRole("tab", { name: "Characters" });
console.log("characters tabs:", await charTab.count());
await charTab.first().click();
await dump("after Characters tab");

const opt = list.getByRole("option", { name: new RegExp(`^${name}(?:\\s+Character)?$`, "i") });
console.log("exact option count:", await opt.count());
await opt.first().click();
await dump("after clicking option");

const add = page.getByRole("button", { name: "Add to prompt" });
if (await add.first().isVisible().catch(() => false)) {
  await add.first().click();
  await dump("after Add to prompt");
}
await page.keyboard.type(" walks in.", { delay: 60 });
await dump("after typing trailing text");

// cleanup
await page.keyboard.press("Escape").catch(() => {});
const clear = page.getByRole("button", { name: "Clear prompt" });
if (await clear.isVisible().catch(() => false)) await clear.click();
await page.waitForTimeout(800);
console.log("\nafter clear:", JSON.stringify(await editor.innerHTML()), "ingredients:", await page.getByRole("button", { name: "Ingredient" }).count());
await browser.close().catch(() => {});
