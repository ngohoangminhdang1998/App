import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderHtmlPng } from "./captions.js";
import { pad } from "./film-episode.js";
import { resolveFfmpegBinary } from "./platform.js";

/**
 * Episode cover, 1920x1080. The picture comes from the episode itself (frames of its scene clips) or from an image the
 * user picks; the series logo is placed exactly as uploaded; the two text blocks are drawn by the browser in Be Vietnam
 * Pro (SIL OFL, designed for Vietnamese), never asked of an image model that would misspell the accents.
 */

const FONT_DIR = fileURLToPath(new URL("../assets/fonts/", import.meta.url));
const W = 1920;
const H = 1080;

export type CoverInput = {
  seriesName: string;
  episodeNo: number;
  hook: string;
  /** Text block 1. Default: the series name in capitals. */
  block1?: string;
  /** Text block 2. Default: "TẬP 01 – <HOOK>". */
  block2?: string;
  /** data: URL, absolute file path or http(s) URL of the series logo. Omitted = no logo, none invented. */
  logo?: string;
  /** Scene clips in play order; frames are taken from them when no background image is given. */
  clips?: string[];
  backgroundImage?: string;
  out: string;
};

export type CoverResult = { path: string; logo_used: boolean; background: string; block1: string; block2: string };

const upperVi = (t: string) => t.toLocaleUpperCase("vi");
export const defaultCoverBlock1 = (seriesName: string) => upperVi(String(seriesName || "").trim());
export const defaultCoverBlock2 = (episodeNo: number, hook: string) => {
  const h = String(hook || "").trim();
  return `TẬP ${pad(episodeNo, 2)}${h ? ` – ${upperVi(h)}` : ""}`;
};

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function fontFace(family: string, file: string, weight: number): string {
  const b64 = readFileSync(join(FONT_DIR, file)).toString("base64");
  return `@font-face{font-family:'${family}';font-weight:${weight};src:url(data:font/ttf;base64,${b64}) format('truetype')}`;
}

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

function imageSrc(ref: string | undefined, label: string): string {
  const t = String(ref || "").trim();
  if (!t) return "";
  if (t.startsWith("data:image/") || /^https?:\/\//i.test(t)) return t;
  if (existsSync(t)) return `data:${MIME[extname(t).toLowerCase()] ?? "image/png"};base64,${readFileSync(t).toString("base64")}`;
  throw new Error(`The ${label} file was not found: ${t}`);
}

type Frame = { src: string; portrait: boolean };

/** One frame from the middle of up to three clips spread over the episode (first, middle, last). */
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
      const s = info.streams?.[0];
      frames.push({ src: `data:image/jpeg;base64,${readFileSync(out).toString("base64")}`, portrait: !!s && s.height > s.width });
    } catch {
      /* an unreadable clip just gives one frame fewer */
    }
  }
  return frames;
}

function coverHtml(opts: { block1: string; block2: string; logo: string; bg: string; bgSharp: boolean; cards: Frame[] }): string {
  const { block1, block2, logo, bg, bgSharp, cards } = opts;
  const portraitCards = cards.filter((c) => c.portrait);
  const cardHtml = portraitCards.length
    ? portraitCards
        .map((c, i, all) => {
          const spots = all.length === 1 ? [{ x: 1290, r: 0 }] : all.length === 2 ? [{ x: 1110, r: -5 }, { x: 1440, r: 5 }] : [{ x: 960, r: -7 }, { x: 1240, r: 0 }, { x: 1520, r: 7 }];
          const s = spots[i];
          return `<div class="card" style="left:${s.x}px;transform:rotate(${s.r}deg);z-index:${i === 1 || all.length === 1 ? 3 : 2}"><img src="${c.src}" alt=""></div>`;
        })
        .join("")
    : cards[0]
      ? `<div class="card wide"><img src="${cards[0].src}" alt=""></div>`
      : "";
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><style>
    ${fontFace("CoverDisplay", "BeVietnamPro-Black.ttf", 900)}
    ${fontFace("CoverTag", "BeVietnamPro-ExtraBold.ttf", 800)}
    *{box-sizing:border-box;margin:0}
    html,body{width:${W}px;height:${H}px;overflow:hidden;background:#120b08}
    .bg{position:absolute;inset:${bgSharp ? 0 : -60}px;background:${bg ? `url(${bg}) center/cover` : "radial-gradient(circle at 70% 40%,#7a2b1c 0%,#2b120c 55%,#120b08 100%)"};
        ${bgSharp ? "" : "filter:blur(30px) brightness(.5) saturate(1.25);"}}
    .glow{position:absolute;inset:0;background:radial-gradient(ellipse at 72% 50%,rgba(255,170,60,.22),transparent 60%)}
    .card{position:absolute;top:110px;width:470px;height:836px;border-radius:22px;overflow:hidden;border:8px solid #fff;
          box-shadow:0 30px 70px rgba(0,0,0,.55)}
    .card img{width:100%;height:100%;object-fit:cover;display:block}
    .card.wide{left:900px;top:190px;width:940px;height:529px}
    .shade{position:absolute;inset:0;background:linear-gradient(90deg,rgba(10,5,3,.92) 0%,rgba(10,5,3,.78) 34%,rgba(10,5,3,.25) 55%,transparent 68%)}
    .col{position:absolute;left:84px;top:0;bottom:0;width:860px;display:flex;flex-direction:column;justify-content:center;gap:34px}
    .logo{max-width:380px;max-height:190px;object-fit:contain;align-self:flex-start;display:block}
    .b1{font-family:'CoverDisplay';font-weight:900;color:#FFD23F;line-height:1.04;letter-spacing:-.5px;
        paint-order:stroke fill;-webkit-text-stroke:12px #241005;text-shadow:0 10px 30px rgba(0,0,0,.6);
        overflow-wrap:break-word;text-wrap:balance}
    .b2{align-self:flex-start;max-width:860px;font-family:'CoverTag';font-weight:800;color:#fff;line-height:1.18;
        background:#E63946;padding:16px 30px 18px;border-radius:16px;box-shadow:0 14px 34px rgba(0,0,0,.45);text-wrap:balance}
  </style></head><body>
    <div class="bg"></div><div class="glow"></div>${cardHtml}<div class="shade"></div>
    <div class="col">
      ${logo ? `<img class="logo" src="${esc(logo)}" alt="">` : ""}
      <div class="b1" id="b1">${esc(block1)}</div>
      ${block2 ? `<div class="b2" id="b2">${esc(block2)}</div>` : ""}
    </div>
    <script>
      function fit(el, max, min, lines) {
        if (!el) return;
        for (let s = max; s >= min; s -= 2) {
          el.style.fontSize = s + "px";
          const lh = parseFloat(getComputedStyle(el).lineHeight);
          if (el.scrollHeight <= lh * lines + 40 && el.scrollWidth <= el.clientWidth + 1) break;
        }
      }
      document.fonts.ready.then(() => { fit(document.getElementById("b1"), 136, 60, 3); fit(document.getElementById("b2"), 56, 30, 2); });
    </script>
  </body></html>`;
}

export async function renderEpisodeCover(input: CoverInput): Promise<CoverResult> {
  const block1 = (input.block1 ?? defaultCoverBlock1(input.seriesName)).trim();
  const block2 = (input.block2 ?? defaultCoverBlock2(input.episodeNo, input.hook)).trim();
  if (!block1) throw new Error("Text block 1 (series name) is empty.");
  const logo = imageSrc(input.logo, "series logo");
  const work = mkdtempSync(join(tmpdir(), "episode-cover-"));
  try {
    const custom = imageSrc(input.backgroundImage, "background image");
    const frames = custom ? [] : episodeFrames(input.clips ?? [], work);
    const bg = custom || frames[1]?.src || frames[0]?.src || "";
    const html = coverHtml({ block1, block2, logo, bg, bgSharp: !!custom, cards: frames });
    mkdirSync(join(input.out, ".."), { recursive: true });
    const part = `${input.out}.part.png`;
    await renderHtmlPng(W, H, html, part, async (page) => {
      await page.waitForTimeout(150);
      const ok = await page.evaluate(
        ([a, b]) => document.fonts.check(`900 40px CoverDisplay`, a) && (!b || document.fonts.check(`800 40px CoverTag`, b)),
        [block1, block2] as const,
      );
      if (!ok) throw new Error("The Vietnamese cover fonts did not load; the cover was not saved.");
    });
    renameSync(part, input.out);
    return {
      path: input.out,
      logo_used: !!logo,
      background: custom ? "image" : frames.length ? `episode frames (${frames.length})` : "plain",
      block1,
      block2,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
