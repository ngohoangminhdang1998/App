import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Download, Page } from "playwright-core";
import { finalizeFlowDownload, type FinalizeOptions } from "./media-download.js";
import { HOME_DIR } from "./chrome.js";

export const FLOW_DOWNLOAD_DIR = join(HOME_DIR, "downloads");
const PW_DOWNLOAD_WAIT_MS = 15_000;

export type DownloadDirSnapshot = Map<string, number>;

export function downloadWatchDirs(): string[] {
  return [FLOW_DOWNLOAD_DIR, join(homedir(), "Downloads")];
}

export function snapshotDownloadDirs(): DownloadDirSnapshot {
  const snap: DownloadDirSnapshot = new Map();
  for (const dir of downloadWatchDirs()) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (name.startsWith(".") || name.endsWith(".crdownload")) continue;
      const path = join(dir, name);
      try {
        const st = statSync(path);
        if (st.isFile()) snap.set(path, st.mtimeMs);
      } catch {
        /* removed mid-scan */
      }
    }
  }
  return snap;
}

/** Re-assert on every download: CDP overrides reset when another client attaches (Claude spawns several). */
export async function assertFlowDownloadBehavior(page: Page): Promise<void> {
  mkdirSync(FLOW_DOWNLOAD_DIR, { recursive: true });
  try {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Browser.setDownloadBehavior", {
      behavior: "allowAndName",
      downloadPath: FLOW_DOWNLOAD_DIR,
      eventsEnabled: true,
    });
  } catch {
    /* noDefaults attach: Chrome may reject — still watch ~/Downloads */
  }
}

function isNewDownload(path: string, st: { mtimeMs: number; size: number }, before: DownloadDirSnapshot, startedAt: number): boolean {
  if (st.size <= 0) return false;
  if (st.mtimeMs < startedAt - 4000) return false;
  const seenAt = before.get(path);
  if (seenAt === undefined) return true;
  return st.mtimeMs > seenAt + 400;
}

export async function waitForDownloadedFile(
  before: DownloadDirSnapshot,
  timeoutMs: number,
  startedAt = Date.now(),
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let stable: { path: string; size: number; same: number } | undefined;
  while (Date.now() < deadline) {
    for (const dir of downloadWatchDirs()) {
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir)) {
        if (name.endsWith(".crdownload") || name.startsWith(".")) continue;
        const path = join(dir, name);
        let st;
        try {
          st = statSync(path);
        } catch {
          continue;
        }
        if (!st.isFile()) continue;
        if (!isNewDownload(path, st, before, startedAt)) continue;
        if (stable?.path === path && stable.size === st.size) {
          stable.same += 1;
          if (stable.same >= 2) return path;
        } else {
          stable = { path, size: st.size, same: 0 };
        }
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(
    `No file arrived in ${downloadWatchDirs().join(" or ")} within ${Math.round(timeoutMs / 1000)}s (Playwright download event also missed).`,
  );
}

function moveToPart(src: string, part: string): void {
  if (src === part) return;
  if (existsSync(part)) rmSync(part, { force: true });
  try {
    renameSync(src, part);
  } catch {
    copyFileSync(src, part);
    rmSync(src, { force: true });
  }
}

export async function savePlaywrightDownload(
  dl: Download,
  part: string,
  targetStem: string,
  opts: FinalizeOptions = {},
): Promise<string[]> {
  const fail = await dl.failure();
  if (fail) throw new Error(`Download failed: ${fail}`);
  await dl.saveAs(part);
  return finalizeFlowDownload(part, targetStem, opts);
}

/** Wait for bytes on disk or a Playwright download — no ffprobe / rename to scene stem. */
export async function settleRawDownload(
  page: Page,
  before: DownloadDirSnapshot,
  part: string,
  timeoutMs: number,
  startDownload: () => Promise<void>,
): Promise<void> {
  const pwMs = Math.min(PW_DOWNLOAD_WAIT_MS, timeoutMs);
  const startedAt = Date.now();
  await startDownload();
  const dl = await page.waitForEvent("download", { timeout: pwMs }).catch(() => null);
  if (dl) {
    const fail = await dl.failure();
    if (fail) throw new Error(`Download failed: ${fail}`);
    await dl.saveAs(part);
    return;
  }
  const path = await waitForDownloadedFile(before, Math.max(5_000, timeoutMs - pwMs), startedAt);
  moveToPart(path, part);
}

export async function settleFlowDownload(
  page: Page,
  before: DownloadDirSnapshot,
  part: string,
  targetStem: string,
  timeoutMs: number,
  startDownload: () => Promise<void>,
  opts: FinalizeOptions = {},
): Promise<string[]> {
  const pwMs = Math.min(PW_DOWNLOAD_WAIT_MS, timeoutMs);
  const startedAt = Date.now();
  await startDownload();
  const dl = await page.waitForEvent("download", { timeout: pwMs }).catch(() => null);
  if (dl) {
    try {
      return await savePlaywrightDownload(dl, part, targetStem, opts);
    } catch {
      /* fall through to disk watch */
    }
  }
  const path = await waitForDownloadedFile(before, Math.max(5_000, timeoutMs - pwMs), startedAt);
  moveToPart(path, part);
  return finalizeFlowDownload(part, targetStem, opts);
}