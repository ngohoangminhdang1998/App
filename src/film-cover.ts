import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderHtmlPng } from "./captions.js";
import {
  boxToPx,
  COVER_CANVAS_H as H,
  COVER_CANVAS_W as W,
  coverTitleLine,
  legacyCoverLayout,
  normalizeCoverLayout,
  type CoverLayout,
} from "./film-cover-layout.js";
import { resolveFfmpegBinary } from "./platform.js";

export { legacyCoverLayout, normalizeCoverLayout, applyCoverLayoutPreset, coverLayoutWarnings, type CoverLayout } from "./film-cover-layout.js";

/**
 * Episode cover, 1080×1920 (9:16). One title line: Episode No – Hook. Series logo optional; text is HTML overlay.
 */

const FONT_DIR = fileURLToPath(new URL("../assets/fonts/", import.meta.url));

export type CoverInput = {
  seriesName: string;
  episodeNo: number;
  hook: string;
  /** @deprecated Ignored; series logo only. */
  block1?: string;
  /** Episode title line. Default: `001 – HOOK`. */
  block2?: string;
  logo?: string;
  clips?: string[];
  backgroundImage?: string;
  layout?: CoverLayout | null;
  out: string;
};

export type CoverResult = {
  path: string;
  logo_used: boolean;
  background: string;
  /** Always empty (kept for older cover meta). */
  block1: string;
  block2: string;
  layout?: CoverLayout;
};

/** One line on the cover: episode number + hook. */
export const defaultCoverTitle = (episodeNo: number, hook: string) => coverTitleLine(episodeNo, hook);
/** @deprecated Use defaultCoverTitle */
export const defaultCoverBlock2 = defaultCoverTitle;
/** @deprecated Series name is not drawn on the cover anymore */
export const defaultCoverBlock1 = (_seriesName: string) => "";

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function fontFace(family: string, file: string, weight: number): string {
  const b64 = readFileSync(join(FONT_DIR, file)).toString("base64");
  return `@font-face{font-family:'${family}';font-weight:${weight};src:url(data:font/ttf;base64,${b64}) format('truetype')}`;
}

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

/** Tall series art (9:16 posters) must not use the small corner logo slot. */
export function isPortraitPosterLogo(width: number, height: number): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return false;
  return height / width >= 1.15;
}

function pngDimensions(buf: Buffer): { w: number; h: number } | null {
  if (buf.length < 24 || buf[0] !== 0x89 || buf[1] !== 0x50) return null;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

function jpegDimensions(buf: Buffer): { w: number; h: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 8 < buf.length) {
    if (buf[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

function webpDimensions(buf: Buffer): { w: number; h: number } | null {
  if (buf.length < 30 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WEBP") return null;
  const tag = buf.toString("ascii", 12, 16);
  if (tag === "VP8 ") {
    return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
  }
  if (tag === "VP8L" && buf.length >= 25) {
    const n = buf.readUInt32LE(21);
    return { w: (n & 0x3fff) + 1, h: ((n >> 14) & 0x3fff) + 1 };
  }
  if (tag === "VP8X" && buf.length >= 30) {
    return { w: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)), h: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16)) };
  }
  return null;
}

export function readImageDimensions(ref: string): { w: number; h: number } | null {
  const t = String(ref ?? "").trim();
  if (!t) return null;
  let buf: Buffer;
  if (t.startsWith("data:image/")) {
    const i = t.indexOf(",");
    if (i < 0) return null;
    buf = Buffer.from(t.slice(i + 1), "base64");
  } else if (existsSync(t)) {
    buf = readFileSync(t);
  } else {
    return null;
  }
  return pngDimensions(buf) ?? jpegDimensions(buf) ?? webpDimensions(buf);
}

function imageSrc(ref: string | undefined, label: string): string {
  const t = String(ref || "").trim();
  if (!t) return "";
  if (t.startsWith("data:image/") || /^https?:\/\//i.test(t)) return t;
  if (existsSync(t)) return `data:${MIME[extname(t).toLowerCase()] ?? "image/png"};base64,${readFileSync(t).toString("base64")}`;
  throw new Error(`The ${label} file was not found: ${t}`);
}

type Frame = { src: string };

function episodeFrames(clips: string[], work: string): Frame[] {
  const usable = clips.filter((c) => existsSync(c));
  if (!usable.length) return [];
  const picks = [...new Set([0, Math.floor((usable.length - 1) / 2), usable.length - 1])].slice(0, 3);
  const ffprobe = resolveFfmpegBinary("ffprobe");
  const ffmpeg = resolveFfmpegBinary("ffmpeg");
  const frames: Frame[] = [];
  for (const [i, idx] of picks.entries()) {
    const clip = usable[idx];
    try {
      const info = JSON.parse(
        execFileSync(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", clip], { encoding: "utf8" }),
      ) as { streams?: { width: number; height: number }[]; format?: { duration?: string } };
      const dur = Number(info.format?.duration ?? 0);
      const out = join(work, `frame-${i}.jpg`);
      execFileSync(ffmpeg, ["-y", "-v", "error", "-ss", String(Math.max(0, dur * 0.5)), "-i", clip, "-frames:v", "1", "-q:v", "2", out], { stdio: "ignore" });
      if (!existsSync(out)) continue;
      frames.push({ src: `data:image/jpeg;base64,${readFileSync(out).toString("base64")}` });
    } catch {
      /* skip */
    }
  }
  return frames;
}

function coverHtml(opts: {
  title: string;
  logo: string;
  bg: string;
  bgSharp: boolean;
  logoPoster: boolean;
  layout?: CoverLayout | null;
}): string {
  const { title, logo, bg, bgSharp, logoPoster, layout } = opts;
  const L = layout ? normalizeCoverLayout(layout) : null;
  const bgFit = bg ? `url(${bg}) center/cover` : "radial-gradient(ellipse at 50% 32%,#7a2b1c 0%,#2b120c 55%,#120b08 100%)";
  const posterHtml = logo && logoPoster ? `<img class="poster" src="${esc(logo)}" alt="">` : "";
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><style>
    ${fontFace("CoverDisplay", "BeVietnamPro-Black.ttf", 900)}
    ${fontFace("CoverTag", "BeVietnamPro-ExtraBold.ttf", 800)}
    *{box-sizing:border-box;margin:0}
    html,body{width:${W}px;height:${H}px;overflow:hidden;background:#120b08}
    .bg{position:absolute;inset:${bgSharp ? 0 : -48}px;z-index:0;background:${bgFit};
        ${bgSharp ? "" : "filter:blur(28px) brightness(.52) saturate(1.2);"}}
    .poster{position:absolute;inset:0;z-index:1;width:100%;height:100%;object-fit:cover}
    .glow{position:absolute;inset:0;z-index:2;background:radial-gradient(ellipse at 50% 28%,rgba(255,170,60,.18),transparent 62%)}
    .shade{position:absolute;inset:0;z-index:2;background:linear-gradient(0deg,rgba(8,4,2,.94) 0%,rgba(8,4,2,.55) 28%,rgba(8,4,2,.12) 52%,transparent 68%)}
    .col{position:absolute;left:54px;right:54px;bottom:96px;display:flex;flex-direction:column;align-items:center;justify-content:flex-end}
    .logo{max-width:380px;max-height:160px;object-fit:contain;display:block;margin-bottom:20px}
    .title{font-family:'CoverTag';font-weight:800;color:#fff;line-height:1.18;text-wrap:balance;max-width:100%;
        background:#E63946;padding:14px 26px 16px;border-radius:14px;box-shadow:0 12px 30px rgba(0,0,0,.45)}
    .logo-abs{position:absolute;z-index:3;object-fit:contain;display:block}
    .col{z-index:3}
    .text-abs{position:absolute;z-index:3;display:flex;align-items:flex-start;overflow:hidden;padding:4px}
    .text-abs.center{justify-content:center;text-align:center}
    .text-abs.right{justify-content:flex-end;text-align:right}
    .text-abs .title{max-width:100%}
  </style></head><body>
    <div class="bg"></div>${posterHtml}<div class="glow"></div><div class="shade"></div>
    ${L ? layoutBodyHtml({ title, logo, L, logoPoster }) : legacyBodyHtml({ title, logo, logoPoster })}
    <script>
      function fit(el, max, min, lines) {
        if (!el) return;
        for (let s = max; s >= min; s -= 2) {
          el.style.fontSize = s + "px";
          const lh = parseFloat(getComputedStyle(el).lineHeight);
          if (el.scrollHeight <= lh * lines + 36 && el.scrollWidth <= el.clientWidth + 1) break;
        }
      }
      document.fonts.ready.then(() => {
        const t = document.getElementById("title");
        fit(t, Number(t?.dataset?.max || 48), 26, 3);
      });
    </script>
  </body></html>`;
}

function legacyBodyHtml(opts: { title: string; logo: string; logoPoster: boolean }): string {
  const { title, logo, logoPoster } = opts;
  const showBadge = logo && !logoPoster;
  return `<div class="col">
      ${showBadge ? `<img class="logo" src="${esc(logo)}" alt="">` : ""}
      <div class="title" id="title" data-max="48">${esc(title)}</div>
    </div>`;
}

function layoutBodyHtml(opts: { title: string; logo: string; L: CoverLayout; logoPoster: boolean }): string {
  const { title, logo, L, logoPoster } = opts;
  const b = boxToPx(L.block2);
  const max = L.block2.fontSize ?? 48;
  let logoHtml = "";
  if (logo && !logoPoster && L.logo) {
    const lx = Math.round(L.logo.x * W);
    const ly = Math.round(L.logo.y * H);
    const lw = Math.round(L.logo.maxW * W);
    const lh = Math.round(L.logo.maxH * H);
    logoHtml = `<img class="logo-abs" style="left:${lx}px;top:${ly}px;max-width:${lw}px;max-height:${lh}px" src="${esc(logo)}" alt="">`;
  } else if (logo && !logoPoster) {
    logoHtml = `<img class="logo-abs" style="left:54px;top:72px;max-width:380px;max-height:160px" src="${esc(logo)}" alt="">`;
  }
  return `${logoHtml}
    <div class="text-abs ${L.block2.align}" style="left:${b.left}px;top:${b.top}px;width:${b.width}px;height:${b.height}px">
      <div class="title" id="title" data-max="${max}">${esc(title)}</div>
    </div>`;
}

export async function renderEpisodeCover(input: CoverInput): Promise<CoverResult> {
  const title = (input.block2 ?? input.block1 ?? "").trim() || defaultCoverTitle(input.episodeNo, input.hook);
  const layout = input.layout ? normalizeCoverLayout(input.layout) : undefined;
    const logoRef = String(input.logo || "").trim();
    const logo = imageSrc(input.logo, "series logo");
    const logoDims = readImageDimensions(logoRef || logo);
    const logoPoster = logoDims ? isPortraitPosterLogo(logoDims.w, logoDims.h) : false;
    const work = mkdtempSync(join(tmpdir(), "episode-cover-"));
    try {
      const custom = imageSrc(input.backgroundImage, "background image");
      const frames = custom ? [] : episodeFrames(input.clips ?? [], work);
      const bg = custom || frames[1]?.src || frames[0]?.src || "";
      const html = coverHtml({ title, logo, bg, bgSharp: !!custom, logoPoster, layout });
    mkdirSync(join(input.out, ".."), { recursive: true });
    const part = `${input.out}.part.png`;
    await renderHtmlPng(W, H, html, part, async (page) => {
      await page.waitForTimeout(150);
      const ok = await page.evaluate((line) => document.fonts.check(`800 40px CoverTag`, line), title);
      if (!ok) throw new Error("The Vietnamese cover fonts did not load; the cover was not saved.");
    });
    renameSync(part, input.out);
    return {
      path: input.out,
      logo_used: !!logo,
      background: custom ? "image" : frames.length ? `episode frames (${frames.length})` : "plain",
      block1: "",
      block2: title,
      layout,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}