/** Episode cover text + safe-zone layout (1080×1920, 9:16). Fractions 0–1 on canvas. */

export const COVER_CANVAS_W = 1080;
export const COVER_CANVAS_H = 1920;

export type CoverTextAlign = "left" | "center" | "right";

export type CoverTextBox = {
  x: number;
  y: number;
  w: number;
  h: number;
  align: CoverTextAlign;
  /** Optional max starting font size (px); auto-fit script may shrink. */
  fontSize?: number;
};

export type CoverSafeZone = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type CoverLayout = {
  version: 1;
  block1: CoverTextBox;
  block2: CoverTextBox;
  logo?: { x: number; y: number; maxW: number; maxH: number };
  safeZones: CoverSafeZone[];
  safeZoneEnabled: boolean;
};

/** API / Studio payloads may omit defaults on nested fields. */
export type CoverLayoutInput = {
  version?: 1;
  block1?: Partial<CoverTextBox>;
  block2?: Partial<CoverTextBox>;
  logo?: Partial<NonNullable<CoverLayout["logo"]>>;
  safeZones?: Array<Partial<CoverSafeZone> & { id?: string }>;
  safeZoneEnabled?: boolean;
};

export type CoverLayoutPreset =
  | "top-left"
  | "top-center"
  | "top-right"
  | "middle-left"
  | "middle-center"
  | "middle-right"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

export function clampBox(b: CoverTextBox): CoverTextBox {
  const w = clamp01(Math.min(b.w, 0.95));
  const h = clamp01(Math.min(b.h, 0.6));
  let x = clamp01(b.x);
  let y = clamp01(b.y);
  if (x + w > 1) x = 1 - w;
  if (y + h > 1) y = 1 - h;
  return { ...b, x, y, w, h, align: b.align === "center" || b.align === "right" ? b.align : "left" };
}

export function clampZone(z: CoverSafeZone): CoverSafeZone {
  const w = clamp01(Math.min(z.w, 0.95));
  const h = clamp01(Math.min(z.h, 0.95));
  let x = clamp01(z.x);
  let y = clamp01(z.y);
  if (x + w > 1) x = 1 - w;
  if (y + h > 1) y = 1 - h;
  return { ...z, x, y, w, h };
}

/** Not drawn; must satisfy API limits (min w/h/fontSize). Only block2 is the episode title. */
const COVER_UNUSED_BLOCK: CoverTextBox = { x: 0, y: 0, w: 0.05, h: 0.03, align: "left", fontSize: 20 };

/** Legacy default: one title band (Episode No – Hook), lower third. */
export function legacyCoverLayout(): CoverLayout {
  return {
    version: 1,
    block1: { ...COVER_UNUSED_BLOCK },
    block2: { x: 0.06, y: 0.78, w: 0.88, h: 0.12, align: "center", fontSize: 48 },
    logo: { x: 0.06, y: 0.04, maxW: 0.38, maxH: 0.1 },
    safeZones: [],
    safeZoneEnabled: false,
  };
}

export function coverTitleBox(L: CoverLayout): CoverTextBox {
  return normalizeCoverLayout(L).block2;
}

function padEpisodeNo(n: number): string {
  const ep = Math.min(999, Math.max(1, Math.floor(Number(n) || 1)));
  return String(ep).padStart(3, "0");
}

/** Preview + export: `001 – HOOK` (uppercase hook, vi locale). */
export function coverTitleLine(episodeNo: number, hook: string): string {
  const h = String(hook || "").trim();
  const hookUp = h ? h.toLocaleUpperCase("vi") : "";
  return hookUp ? `${padEpisodeNo(episodeNo)} – ${hookUp}` : padEpisodeNo(episodeNo);
}

/** API / film_series_save: only fields that matter (block1 is legacy, not drawn). */
export function coverLayoutPayloadForSave(raw?: CoverLayoutInput | null): Omit<CoverLayout, "block1"> & { version: 1 } | undefined {
  if (raw == null) return undefined;
  const L = normalizeCoverLayout(raw);
  return {
    version: 1,
    block2: L.block2,
    logo: L.logo,
    safeZones: L.safeZones,
    safeZoneEnabled: L.safeZoneEnabled,
  };
}

function anchorBox(preset: CoverLayoutPreset, w: number, h: number): { x: number; y: number } {
  const m = { x: 0.05, y: 0.08 };
  const midX = 0.5 - w / 2;
  const midY = 0.5 - h / 2;
  const botY = 1 - h - 0.08;
  const rightX = 1 - w - 0.05;
  switch (preset) {
    case "top-left":
      return { x: m.x, y: m.y };
    case "top-center":
      return { x: midX, y: m.y };
    case "top-right":
      return { x: rightX, y: m.y };
    case "middle-left":
      return { x: m.x, y: midY };
    case "middle-center":
      return { x: midX, y: midY };
    case "middle-right":
      return { x: rightX, y: midY };
    case "bottom-left":
      return { x: m.x, y: botY };
    case "bottom-center":
      return { x: midX, y: botY };
    case "bottom-right":
      return { x: rightX, y: botY };
    default:
      return { x: m.x, y: midY };
  }
}

/** Moves the episode title box (block2) to the preset anchor. */
export function applyCoverLayoutPreset(preset: CoverLayoutPreset, prev?: CoverLayout): CoverLayout {
  const base = normalizeCoverLayout(prev);
  const tw = Math.max(base.block2.w, 0.35);
  const th = Math.max(base.block2.h, 0.08);
  const { x, y } = anchorBox(preset, tw, th);
  const align: CoverTextAlign = preset.endsWith("center") ? "center" : preset.endsWith("right") ? "right" : "left";
  const block2 = clampBox({ ...base.block2, x, y, w: tw, h: th, align });
  return { ...base, block1: { ...COVER_UNUSED_BLOCK }, block2 };
}

export function normalizeCoverLayout(raw?: CoverLayoutInput | null): CoverLayout {
  const leg = legacyCoverLayout();
  if (!raw || typeof raw !== "object") return leg;
  const block1 = { ...COVER_UNUSED_BLOCK };
  const block2 = clampBox(
    raw.block2
      ? { ...leg.block2, ...raw.block2 }
      : raw.block1 && (raw.block1.w ?? 0) > 0.05
        ? { ...leg.block2, ...raw.block1 }
        : leg.block2,
  );
  const safeZones = Array.isArray(raw.safeZones)
    ? raw.safeZones
        .filter((z) => z && typeof z === "object")
        .map((z, i) => clampZone({ id: String(z.id || `zone-${i + 1}`), x: Number(z.x), y: Number(z.y), w: Number(z.w), h: Number(z.h) }))
    : [];
  return {
    version: 1,
    block1,
    block2,
    logo: raw.logo ? { ...leg.logo!, ...raw.logo } : leg.logo,
    safeZones,
    safeZoneEnabled: Boolean(raw.safeZoneEnabled),
  };
}

function overlap(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function coverLayoutWarnings(layout: CoverLayout): string[] {
  const L = normalizeCoverLayout(layout);
  if (!L.safeZoneEnabled || !L.safeZones.length) return [];
  const warns: string[] = [];
  const boxes: { name: string; box: CoverTextBox }[] = [{ name: "Title", box: L.block2 }];
  for (const { name, box } of boxes) {
    for (const z of L.safeZones) {
      if (overlap(box, z)) warns.push(`${name} overlaps a face safe zone.`);
    }
  }
  return [...new Set(warns)];
}

export function boxToPx(box: CoverTextBox): { left: number; top: number; width: number; height: number } {
  const b = clampBox(box);
  return {
    left: Math.round(b.x * COVER_CANVAS_W),
    top: Math.round(b.y * COVER_CANVAS_H),
    width: Math.round(b.w * COVER_CANVAS_W),
    height: Math.round(b.h * COVER_CANVAS_H),
  };
}