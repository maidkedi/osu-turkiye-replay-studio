import { createCanvas, loadImage, Path2D, type Image } from "@napi-rs/canvas";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import {
  VersusRenderContextSchema,
  type PlaystyleInput,
  type VersusBackgroundPreset,
  type VersusRenderContext
} from "@osu-render/contracts";
import { drawVectorModBadge, type Canvas2DContext } from "./placeholders.js";
import {
  registerAssetsFonts,
  type ComposedResult
} from "./renderer.js";

// Exact SVG path definitions from 1v1 overlay.cdr (viewBox 0 0 1382.4 777.6)
const SVG_VIEW_W = 1382.4;
const SVG_VIEW_H = 777.6;
const BADGE_PAD_1080 = 2.0 * (1920 / SVG_VIEW_W); // 2.7778px baked into each badge PNG

const PATH_LEFT_AVATAR =
  "M49.9589,114.7038 L151.7668,114.7038 C156.0000,114.7038 163.2146,111.9021 165.1559,107.0076 L196.6648,27.5572 C198.6061,22.6627 198.8938,19.8610 194.6619,19.8610 L93.8127,19.8610 C89.0532,19.8610 80.9177,23.0052 78.7556,28.5159 L47.9555,107.0076 C46.0332,111.9078 45.7257,114.7038 49.9589,114.7038 Z";
const PATH_RIGHT_AVATAR =
  "M1183.0073,114.7038 L1284.8152,114.7038 C1289.0484,114.7038 1296.2630,111.9021 1298.2043,107.0076 L1329.7132,27.5572 C1331.6545,22.6627 1331.9423,19.8610 1327.7103,19.8610 L1226.8611,19.8610 C1222.1016,19.8610 1213.9661,23.0052 1211.8040,28.5159 L1181.0040,107.0076 C1179.0816,111.9078 1178.7741,114.7038 1183.0073,114.7038 Z";
const PATH_LEFT_FLAG =
  "M183.2852,109.3471 L223.9968,109.3471 C225.6895,109.3471 228.5746,108.2268 229.3508,106.2695 L241.9508,74.4984 C242.7271,72.5412 242.8422,71.4208 241.1499,71.4208 L200.8217,71.4208 C198.9184,71.4208 195.6652,72.6781 194.8006,74.8818 L182.4841,106.2695 C181.7153,108.2290 181.5924,109.3471 183.2852,109.3471 Z";
const PATH_RIGHT_FLAG =
  "M1122.2550,109.3471 L1162.9666,109.3471 C1164.6594,109.3471 1167.5444,108.2268 1168.3207,106.2695 L1180.9207,74.4984 C1181.6970,72.5412 1181.8120,71.4208 1180.1197,71.4208 L1139.7916,71.4208 C1137.8883,71.4208 1134.6350,72.6781 1133.7704,74.8818 L1121.4539,106.2695 C1120.6852,108.2290 1120.5622,109.3471 1122.2550,109.3471 Z";
const PATH_BEATMAP_CARD =
  "M49.9589,749.9592 L607.3262,749.9592 C611.5594,749.9592 618.7740,747.1576 620.7152,742.2631 L652.2242,662.8126 C654.1655,657.9181 654.4528,655.1164 650.2213,655.1164 L93.8127,655.1164 C89.0536,655.1164 80.9177,658.2607 78.7556,663.7714 L47.9555,742.2631 C46.0332,747.1632 45.7257,749.9592 49.9589,749.9592 Z";

function clipExactSvgPath(
  ctx: Canvas2DContext,
  svgPathD: string,
  canvasWidth: number,
  canvasHeight: number,
  dx1080 = 0
): void {
  const sx = canvasWidth / SVG_VIEW_W;
  const sy = canvasHeight / SVG_VIEW_H;
  const dxPx = dx1080 * (canvasWidth / 1920);
  if (dxPx !== 0) {
    ctx.translate(dxPx, 0);
  }
  ctx.scale(sx, sy);
  (ctx as unknown as { clip(path: Path2D): void }).clip(new Path2D(svgPathD));
  ctx.scale(1 / sx, 1 / sy);
  if (dxPx !== 0) {
    ctx.translate(-dxPx, 0);
  }
}

export interface VersusVideoSlot {
  x: number;
  y: number;
  width: number;
  height: number;
  cutoutY: number;
  cutoutH: number;
  radius: number;
}

export interface VersusVideoSlots {
  left: VersusVideoSlot;
  right: VersusVideoSlot;
}

export const VERSUS_VIDEO_SLOTS_1080P: VersusVideoSlots = {
  left: { x: 30, y: 202, width: 900, height: 676, cutoutY: 202.5, cutoutH: 675, radius: 16 },
  right: { x: 990, y: 202, width: 900, height: 676, cutoutY: 202.5, cutoutH: 675, radius: 16 }
};

function toEven(value: number): number {
  const rounded = Math.round(value);
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

export function getVersusVideoSlots(resolution: {
  width: number;
  height: number;
}): VersusVideoSlots {
  const s = resolution.width / 1920;
  const mapSlot = (base: VersusVideoSlot): VersusVideoSlot => ({
    x: Math.round(base.x * s),
    y: Math.round(base.y * s),
    width: toEven(base.width * s),
    height: toEven(base.cutoutH * s),
    cutoutY: base.cutoutY * s,
    cutoutH: base.cutoutH * s,
    radius: base.radius * s
  });
  return {
    left: mapSlot(VERSUS_VIDEO_SLOTS_1080P.left),
    right: mapSlot(VERSUS_VIDEO_SLOTS_1080P.right)
  };
}

// Exact registered @napi-rs/canvas Metropolis font faces (weights match OTF OS/2 tables so zero faux-bolding)
const BOLD_FONT = "Metropolis-Bold, Metropolis, Segoe UI, Arial, sans-serif";
const SEMIBOLD_FONT = "Metropolis-SemiBold, Metropolis, Segoe UI, Arial, sans-serif";
const MEDIUM_FONT = "Metropolis-Medium, Metropolis, Segoe UI, Arial, sans-serif";
const REGULAR_ITALIC_FONT = "Metropolis-RegularItalic, Metropolis, Segoe UI, Arial, sans-serif";
const BOLD_ITALIC_FONT = "Metropolis-BoldItalic, Metropolis, Segoe UI, Arial, sans-serif";
const BLACK_ITALIC_FONT = "Metropolis-BlackItalic, Metropolis, Segoe UI, Arial, sans-serif";

// Right-side horizontal mirror shifts (1080p px) matching scripts/build-1v1-assets.ts
const RIGHT_SHIFT_AVATAR = 6.58;
const RIGHT_SHIFT_FLAG = 26.38;

function modeToAssetSlug(gameMode: number | undefined): "osu" | "taiko" | "catch" | "mania" {
  switch (gameMode) {
    case 1:
      return "taiko";
    case 2:
      return "catch";
    case 3:
      return "mania";
    default:
      return "osu";
  }
}

function formatNumber(n: number | null | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return "";
  return Math.round(n).toLocaleString("en-US");
}

function formatStat(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

const VERSUS_IMAGE_CACHE_MAX = 24;
const versusImageCache = new Map<string, Image>();

function lruGetImage(key: string): Image | undefined {
  const hit = versusImageCache.get(key);
  if (!hit) return undefined;
  versusImageCache.delete(key);
  versusImageCache.set(key, hit);
  return hit;
}

function lruSetImage(key: string, img: Image): void {
  if (versusImageCache.has(key)) {
    versusImageCache.delete(key);
  } else if (versusImageCache.size >= VERSUS_IMAGE_CACHE_MAX) {
    const oldest = versusImageCache.keys().next().value;
    if (oldest !== undefined) versusImageCache.delete(oldest);
  }
  versusImageCache.set(key, img);
}

function fileCacheKey(filePath: string, suffix = ""): string {
  try {
    const st = statSync(filePath);
    return `${filePath}|${Math.trunc(st.mtimeMs)}|${st.size}${suffix}`;
  } catch {
    return `${filePath}${suffix}`;
  }
}

async function tryLoadImage(filePath: string | null | undefined): Promise<Image | null> {
  if (!filePath || !existsSync(filePath)) return null;
  const cacheKey = fileCacheKey(filePath);
  const cached = lruGetImage(cacheKey);
  if (cached) return cached;
  try {
    const img = await loadImage(filePath);
    lruSetImage(cacheKey, img);
    return img;
  } catch {
    try {
      // Fall back to sharp PNG transcoding for webp/avif/odd formats.
      const buf = await sharp(filePath).png().toBuffer();
      const img = await loadImage(buf);
      lruSetImage(cacheKey, img);
      return img;
    } catch {
      return null;
    }
  }
}

async function loadBlurredBackground(
  filePath: string,
  width: number,
  height: number,
  blurRadius: number
): Promise<Image> {
  const key = fileCacheKey(filePath, `|blur:${width}x${height}x${blurRadius}`);
  const cached = lruGetImage(key);
  if (cached) return cached;
  const blurredBuf = await sharp(filePath)
    .resize(width, height, { fit: "cover" })
    .blur(blurRadius)
    .png()
    .toBuffer();
  const img = await loadImage(blurredBuf);
  lruSetImage(key, img);
  return img;
}

async function loadRasterizedSvg(
  filePath: string,
  targetW: number,
  targetH: number
): Promise<Image> {
  const key = fileCacheKey(filePath, `|svg:${targetW}x${targetH}`);
  const cached = lruGetImage(key);
  if (cached) return cached;
  const buf = await sharp(filePath)
    .resize(targetW, targetH, { fit: "cover" })
    .png()
    .toBuffer();
  const img = await loadImage(buf);
  lruSetImage(key, img);
  return img;
}

function drawCoverImage(
  ctx: Canvas2DContext,
  img: Image,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  const imgRatio = img.width / Math.max(1, img.height);
  const boxRatio = w / Math.max(1, h);
  let sx = 0;
  let sy = 0;
  let sw = img.width;
  let sh = img.height;
  if (imgRatio > boxRatio) {
    sw = img.height * boxRatio;
    sx = (img.width - sw) / 2;
  } else {
    sh = img.width / boxRatio;
    sy = (img.height - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function drawRoundedRectPath(
  ctx: Canvas2DContext,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function drawAutoText(
  ctx: Canvas2DContext,
  text: string,
  options: {
    x: number;
    y: number;
    maxWidth: number;
    fontSize: number;
    minFontSize?: number;
    fontFamily?: string;
    weight?: number;
    italic?: boolean;
    color: string;
    align?: "left" | "center" | "right";
    baseline?: "top" | "middle" | "bottom";
    shadow?: { color: string; blur: number; offsetX?: number; offsetY?: number };
    fadeRight?: { startX: number; endX: number; canvasWidth: number };
  }
): void {
  const trimmed = text.trim();
  if (!trimmed) return;

  const weight = options.weight ?? 700;
  const italicPrefix = options.italic ? "italic " : "";
  const family = options.fontFamily ?? (options.italic ? BOLD_ITALIC_FONT : BOLD_FONT);
  const minSize = options.minFontSize ?? Math.max(10, Math.round(options.fontSize * 0.45));
  let fontSize = options.fontSize;

  ctx.save();
  ctx.font = `${italicPrefix}${weight} ${fontSize}px ${family}`;
  while (fontSize > minSize && ctx.measureText(trimmed).width > options.maxWidth) {
    fontSize -= 1;
    ctx.font = `${italicPrefix}${weight} ${fontSize}px ${family}`;
  }

  ctx.textAlign = options.align ?? "left";
  ctx.textBaseline = options.baseline ?? "middle";

  if (options.shadow) {
    ctx.shadowColor = options.shadow.color;
    ctx.shadowBlur = options.shadow.blur;
    ctx.shadowOffsetX = options.shadow.offsetX ?? 0;
    ctx.shadowOffsetY = options.shadow.offsetY ?? 0;
  }

  if (options.fadeRight) {
    const startPx = options.x + options.fadeRight.startX * options.maxWidth;
    const endPx = options.x + options.fadeRight.endX * options.maxWidth;
    const grad = ctx.createLinearGradient(startPx, 0, endPx, 0);
    grad.addColorStop(0, options.color);
    grad.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = grad;
  } else {
    ctx.fillStyle = options.color;
  }

  ctx.fillText(trimmed, options.x, options.y, options.fadeRight ? undefined : options.maxWidth);
  ctx.restore();
}

function resolveBackgroundFile(
  assetsRoot: string,
  preset: VersusBackgroundPreset,
  customBackgroundPath: string | null | undefined,
  beatmapBgPath: string | null | undefined
): { path: string | null; isBeatmapBg: boolean } {
  const bgDir = path.join(assetsRoot, "design_kit", "osutr_bg");
  switch (preset) {
    case "osutr_red":
    case "osutr_default":
      return { path: path.join(bgDir, "kırmızı.jpg"), isBeatmapBg: false };
    case "osutr_gray":
      return { path: path.join(bgDir, "gri.jpg"), isBeatmapBg: false };
    case "osutr_white":
      return { path: path.join(bgDir, "beyaz.jpg"), isBeatmapBg: false };
    case "beatmap_bg":
      return { path: beatmapBgPath ?? path.join(bgDir, "kırmızı.jpg"), isBeatmapBg: Boolean(beatmapBgPath) };
    case "custom":
      return {
        path: customBackgroundPath && existsSync(customBackgroundPath)
          ? customBackgroundPath
          : path.join(bgDir, "kırmızı.jpg"),
        isBeatmapBg: false
      };
  }
}

export interface ComposeVersusOptions {
  assetsRoot: string;
  previewMode?: boolean;
  resolution?: { width: number; height: number };
}

const BADGE_ORDER_LEFT: PlaystyleInput[] = ["keyboard", "mouse", "tablet", "touch"];
const BADGE_ORDER_RIGHT: PlaystyleInput[] = ["touch", "tablet", "mouse", "keyboard"];

export async function composeVersusOverlay(
  rawContext: VersusRenderContext,
  options: ComposeVersusOptions
): Promise<ComposedResult> {
  const versusContext = VersusRenderContextSchema.parse(rawContext);
  await registerAssetsFonts(options.assetsRoot);

  const width = versusContext.resolution.width;
  const height = versusContext.resolution.height;
  const s = width / 1920;

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d") as unknown as Canvas2DContext;

  const beatmapBgPath =
    versusContext.left.context.beatmap.backgroundPath ??
    versusContext.right.context.beatmap.backgroundPath;

  // 1. Full-frame background
  const bgResolved = resolveBackgroundFile(
    options.assetsRoot,
    versusContext.backgroundPreset,
    versusContext.customBackgroundPath,
    beatmapBgPath
  );
  if (bgResolved.path && existsSync(bgResolved.path)) {
    if (bgResolved.isBeatmapBg) {
      const blurredImg = await loadBlurredBackground(
        bgResolved.path,
        width,
        height,
        Math.max(1, Math.round(16 * s))
      );
      ctx.drawImage(blurredImg, 0, 0, width, height);
      ctx.fillStyle = "rgba(10, 12, 18, 0.56)";
      ctx.fillRect(0, 0, width, height);
    } else {
      const bgImg = await tryLoadImage(bgResolved.path);
      if (bgImg) {
        drawCoverImage(ctx, bgImg, 0, 0, width, height);
      } else {
        ctx.fillStyle = "#1c1218";
        ctx.fillRect(0, 0, width, height);
      }
    }
  } else {
    ctx.fillStyle = "#1c1218";
    ctx.fillRect(0, 0, width, height);
  }

  // 2. Gameplay video cutouts
  const slots = getVersusVideoSlots({ width, height });
  const previewBgImg = options.previewMode ? await tryLoadImage(beatmapBgPath) : null;

  for (const [side, slot, label] of [
    ["left", slots.left, "SOL OYUNCU · 4:3"],
    ["right", slots.right, "SAĞ OYUNCU · 4:3"]
  ] as const) {
    ctx.save();
    drawRoundedRectPath(ctx, slot.x, slot.cutoutY, slot.width, slot.cutoutH, slot.radius);
    if (options.previewMode) {
      ctx.clip();
      ctx.fillStyle = "#0b0d12";
      ctx.fillRect(slot.x, slot.cutoutY, slot.width, slot.cutoutH);
      if (previewBgImg) {
        ctx.save();
        ctx.globalAlpha = 0.2;
        drawCoverImage(ctx, previewBgImg, slot.x, slot.cutoutY, slot.width, slot.cutoutH);
        ctx.restore();
      }
      drawAutoText(ctx, label, {
        x: slot.x + slot.width / 2,
        y: slot.cutoutY + slot.cutoutH / 2 - 14 * s,
        maxWidth: slot.width - 60 * s,
        fontSize: 22 * s,
        color: "rgba(233, 228, 218, 0.55)",
        align: "center",
        weight: 600
      });
      const sideCtx = side === "left" ? versusContext.left.context : versusContext.right.context;
      const modsText = sideCtx.score.mods.length > 0 ? sideCtx.score.mods.join("") : "NM";
      drawAutoText(
        ctx,
        `${Math.round(sideCtx.score.pp)}pp · ${sideCtx.score.accuracy.toFixed(2)}% · ${modsText}`,
        {
          x: slot.x + slot.width / 2,
          y: slot.cutoutY + slot.cutoutH / 2 + 18 * s,
          maxWidth: slot.width - 60 * s,
          fontSize: 16 * s,
          color: "rgba(233, 228, 218, 0.42)",
          align: "center",
          weight: 500
        }
      );
    } else {
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillStyle = "#000000";
      ctx.fill();
    }
    ctx.restore();
  }

  // 3. Bottom-left beatmap BG clipped upright to the EXACT path36 vector contour
  const mapBgImg = await tryLoadImage(beatmapBgPath);
  ctx.save();
  clipExactSvgPath(ctx, PATH_BEATMAP_CARD, width, height);
  ctx.fillStyle = "#23292e";
  ctx.fillRect((63.51 - 2) * s, (909.88 - 2) * s, (845.45 + 4) * s, (131.73 + 4) * s);
  if (mapBgImg) {
    drawCoverImage(ctx, mapBgImg, (63.51 - 2) * s, (909.88 - 2) * s, (845.45 + 4) * s, (131.73 + 4) * s);
    // Subtle dark gradient scrim so left/right pills pop cleanly
    const scrim = ctx.createLinearGradient(63.5 * s, 0, 909 * s, 0);
    scrim.addColorStop(0, "rgba(18, 22, 26, 0.42)");
    scrim.addColorStop(0.55, "rgba(18, 22, 26, 0.25)");
    scrim.addColorStop(1, "rgba(18, 22, 26, 0.48)");
    ctx.fillStyle = scrim;
    ctx.fillRect((63.51 - 2) * s, (909.88 - 2) * s, (845.45 + 4) * s, (131.73 + 4) * s);
  }
  ctx.restore();

  // 4. Player avatars clipped upright to exact path16 / path67 vector contours
  const drawSlantedAvatar = async (
    avatarPath: string | null,
    svgPathD: string,
    x: number,
    y: number,
    w: number,
    h: number,
    dx1080 = 0
  ) => {
    const img = await tryLoadImage(avatarPath);
    ctx.save();
    clipExactSvgPath(ctx, svgPathD, width, height, dx1080);
    ctx.fillStyle = "#23292e";
    ctx.fillRect((x + dx1080 - 2) * s, (y - 2) * s, (w + 4) * s, (h + 4) * s);
    if (img) {
      drawCoverImage(ctx, img, (x + dx1080 - 2) * s, (y - 2) * s, (w + 4) * s, (h + 4) * s);
    } else {
      drawAutoText(ctx, "osu!", {
        x: (x + dx1080 + w / 2) * s,
        y: (y + h / 2) * s,
        maxWidth: w * s * 0.7,
        fontSize: 30 * s,
        fontFamily: BOLD_FONT,
        weight: 700,
        color: "rgba(233,228,218,0.4)",
        align: "center"
      });
    }
    ctx.restore();
  };

  await drawSlantedAvatar(versusContext.left.context.player.avatarPath, PATH_LEFT_AVATAR, 63.51, 27.58, 212.73, 131.73, 0);
  await drawSlantedAvatar(versusContext.right.context.player.avatarPath, PATH_RIGHT_AVATAR, 1637.19, 27.58, 212.73, 131.73, RIGHT_SHIFT_AVATAR);

  // 5. Country flags clipped upright to exact path9 / path60 vector contours (mirrored)
  const drawSlantedFlag = async (
    countryCode: string,
    svgPathD: string,
    x: number,
    y: number,
    w: number,
    h: number,
    dx1080 = 0
  ) => {
    const cc = (countryCode || "TR").toLowerCase();
    const candidates = [
      path.join(options.assetsRoot, "flags", `${cc}.png`),
      path.join(options.assetsRoot, "flags", `${cc}.svg`),
      ...(cc === "xx"
        ? []
        : [
            path.join(options.assetsRoot, "flags", "tr.png"),
            path.join(options.assetsRoot, "flags", "tr.svg")
          ])
    ];
    let img: Image | null = null;
    for (const candidate of candidates) {
      if (!existsSync(candidate)) continue;
      if (candidate.toLowerCase().endsWith(".svg")) {
        try {
          img = await loadRasterizedSvg(candidate, Math.round(w * s * 2), Math.round(h * s * 2));
          break;
        } catch {
          // try next
        }
      } else {
        img = await tryLoadImage(candidate);
        if (img) break;
      }
    }
    ctx.save();
    clipExactSvgPath(ctx, svgPathD, width, height, dx1080);
    ctx.fillStyle = "#e30d40";
    ctx.fillRect((x + dx1080 - 2) * s, (y - 2) * s, (w + 4) * s, (h + 4) * s);
    if (img) {
      drawCoverImage(ctx, img, (x + dx1080 - 2) * s, (y - 2) * s, (w + 4) * s, (h + 4) * s);
    }
    ctx.restore();
  };

  await drawSlantedFlag(versusContext.left.context.player.countryCode, PATH_LEFT_FLAG, 252.21, 99.2, 85.07, 52.68, 0);
  await drawSlantedFlag(versusContext.right.context.player.countryCode, PATH_RIGHT_FLAG, 1556.34, 99.2, 85.07, 52.68, RIGHT_SHIFT_FLAG);

  // 6. Static foreground PNG from 1v1 overlay.cdr (mirrored pills, bezels, video frames, osu!TR logo)
  const fgPath = path.join(options.assetsRoot, "versus", "versus_overlay_fg.png");
  const fgImg = await tryLoadImage(fgPath);
  if (fgImg) {
    ctx.drawImage(fgImg, 0, 0, width, height);
  }

  // 6b. Dynamic gamemode icons (auto from .osr gameMode: osu / taiko / catch / mania)
  const leftModeSlug = modeToAssetSlug(versusContext.left.context.score.gameMode);
  const rightModeSlug = modeToAssetSlug(versusContext.right.context.score.gameMode);
  for (const modeFile of [
    `mode_left_${leftModeSlug}.png`,
    `mode_right_${rightModeSlug}.png`,
    `mode_map_${leftModeSlug}.png`
  ]) {
    const modeImg = await tryLoadImage(path.join(options.assetsRoot, "versus", modeFile));
    if (modeImg) {
      ctx.drawImage(modeImg, 0, 0, width, height);
    }
  }

  // 7. Peripheral equipment badges (strictly mirrored about x=960)
  const badgeVisualH = 46.12;
  const badgeTop = 120.25;

  const leftPlaystyle = BADGE_ORDER_LEFT.filter((p) =>
    versusContext.left.playstyle.includes(p)
  );
  let leftVisX = 462.65;
  for (const kind of leftPlaystyle) {
    const bp = path.join(options.assetsRoot, "versus", `badge_left_${kind}.png`);
    const bImg = await tryLoadImage(bp);
    const visW = kind === "keyboard" ? 133.94 : 94.48;
    if (bImg) {
      ctx.drawImage(
        bImg,
        (leftVisX - BADGE_PAD_1080) * s,
        (badgeTop - BADGE_PAD_1080) * s,
        (visW + 2 * BADGE_PAD_1080) * s,
        (badgeVisualH + 2 * BADGE_PAD_1080) * s
      );
    }
    leftVisX += visW - 10.39;
  }

  const rightPlaystyle = BADGE_ORDER_RIGHT.filter((p) =>
    versusContext.right.playstyle.includes(p)
  );
  // Mirror exact left start x=462.65 -> right outer edge = 1920 - 462.65 = 1457.35
  let rightEdge = 1920 - 462.65;
  for (let i = rightPlaystyle.length - 1; i >= 0; i -= 1) {
    const kind = rightPlaystyle[i]!;
    const bp = path.join(options.assetsRoot, "versus", `badge_right_${kind}.png`);
    const bImg = await tryLoadImage(bp);
    const visW = kind === "keyboard" ? 133.94 : 94.48;
    const drawVisX = rightEdge - visW;
    if (bImg) {
      ctx.drawImage(
        bImg,
        (drawVisX - BADGE_PAD_1080) * s,
        (badgeTop - BADGE_PAD_1080) * s,
        (visW + 2 * BADGE_PAD_1080) * s,
        (badgeVisualH + 2 * BADGE_PAD_1080) * s
      );
    }
    rightEdge = drawVisX + 10.39;
  }

  // 8. Typography — Metropolis SemiBold (pills) + Bold (dates), all upright
  const leftPlayer = versusContext.left.context.player;
  const rightPlayer = versusContext.right.context.player;

  // Usernames are centred in the free space between the mode icon & global rank pill. All pills lean
  // the same way, so the left and right centres are not exact mirrors of each other.
  drawAutoText(ctx, leftPlayer.username, {
    x: 439.5 * s,
    y: 70 * s,
    maxWidth: 164 * s,
    fontSize: 27 * s,
    minFontSize: 13 * s,
    fontFamily: SEMIBOLD_FONT,
    weight: 600,
    color: "#23292e",
    align: "center"
  });

  // Left global rank (center=616.75, mirror of 1303.25)
  const leftGlobalRankStr = formatNumber(leftPlayer.globalRank);
  if (leftGlobalRankStr) {
    drawAutoText(ctx, `#${leftGlobalRankStr}`, {
      x: 616.75 * s,
      y: 90 * s,
      maxWidth: 164 * s,
      fontSize: 27 * s,
      minFontSize: 14 * s,
      fontFamily: SEMIBOLD_FONT,
      weight: 600,
      color: "#e9e4da",
      align: "center"
    });
  }

  // Left country rank (center=408, mirror of 1512)
  const leftCountryRankStr = formatNumber(leftPlayer.countryRank);
  if (leftCountryRankStr) {
    drawAutoText(ctx, `#${leftCountryRankStr}`, {
      x: 408 * s,
      y: 129 * s,
      maxWidth: 118 * s,
      fontSize: 26 * s,
      minFontSize: 14 * s,
      fontFamily: SEMIBOLD_FONT,
      weight: 600,
      color: "#23292e",
      align: "center"
    });
  }

  // Left replay date pill (center=811.68, mirror of 1108.32)
  if (versusContext.left.replayDateText.trim()) {
    drawAutoText(ctx, versusContext.left.replayDateText.trim(), {
      x: 811.68 * s,
      y: 180.2 * s,
      maxWidth: 116 * s,
      fontSize: 16.5 * s,
      minFontSize: 11 * s,
      fontFamily: BOLD_FONT,
      weight: 700,
      color: "#23292e",
      align: "center"
    });
  }

  // Right username (centred like the left one)
  drawAutoText(ctx, rightPlayer.username, {
    x: 1486.5 * s,
    y: 70 * s,
    maxWidth: 164 * s,
    fontSize: 27 * s,
    minFontSize: 13 * s,
    fontFamily: SEMIBOLD_FONT,
    weight: 600,
    color: "#e9e4da",
    align: "center"
  });

  // Right global rank (exact mirror: 1920 - 616.75 = 1303.25)
  const rightGlobalRankStr = formatNumber(rightPlayer.globalRank);
  if (rightGlobalRankStr) {
    drawAutoText(ctx, `#${rightGlobalRankStr}`, {
      x: 1303.25 * s,
      y: 90 * s,
      maxWidth: 164 * s,
      fontSize: 27 * s,
      minFontSize: 14 * s,
      fontFamily: SEMIBOLD_FONT,
      weight: 600,
      color: "#23292e",
      align: "center"
    });
  }

  // Right country rank (exact mirror: 1920 - 408 = 1512)
  const rightCountryRankStr = formatNumber(rightPlayer.countryRank);
  if (rightCountryRankStr) {
    drawAutoText(ctx, `#${rightCountryRankStr}`, {
      x: 1512 * s,
      y: 129 * s,
      maxWidth: 118 * s,
      fontSize: 26 * s,
      minFontSize: 14 * s,
      fontFamily: SEMIBOLD_FONT,
      weight: 600,
      color: "#e9e4da",
      align: "center"
    });
  }

  // Right replay date pill (exact mirror: 1920 - 811.68 = 1108.32)
  if (versusContext.right.replayDateText.trim()) {
    drawAutoText(ctx, versusContext.right.replayDateText.trim(), {
      x: 1108.32 * s,
      y: 180.2 * s,
      maxWidth: 116 * s,
      fontSize: 16.5 * s,
      minFontSize: 11 * s,
      fontFamily: BOLD_FONT,
      weight: 700,
      color: "#23292e",
      align: "center"
    });
  }

  // Bottom-left beatmap info card — clean Metropolis SemiBold/Medium
  const mapInfo = versusContext.left.context.beatmap;
  const mapTitleText = `${mapInfo.artist} - ${mapInfo.title} [${mapInfo.version}]`;
  drawAutoText(ctx, mapTitleText, {
    x: 158 * s,
    y: 912 * s,
    maxWidth: 462 * s,
    fontSize: 17 * s,
    minFontSize: 11 * s,
    fontFamily: SEMIBOLD_FONT,
    weight: 600,
    color: "#23292e",
    align: "left"
  });

  drawAutoText(ctx, versusContext.beatmapStats.starRating.toFixed(2), {
    x: 158.5 * s,
    y: 962.5 * s,
    maxWidth: 66 * s,
    fontSize: 20.5 * s,
    minFontSize: 13 * s,
    fontFamily: BOLD_FONT,
    weight: 700,
    color: "#23292e",
    align: "center"
  });

  drawAutoText(ctx, `BPM:${formatStat(versusContext.beatmapStats.bpm)}`, {
    x: 116 * s,
    y: 1012 * s,
    maxWidth: 114 * s,
    fontSize: 19.5 * s,
    minFontSize: 12 * s,
    fontFamily: SEMIBOLD_FONT,
    weight: 600,
    color: "#23292e",
    align: "center"
  });

  const statPills: Array<{ label: string; centerX: number }> = [
    { label: `HP:${formatStat(versusContext.beatmapStats.hp)}`, centerX: 543.7 },
    { label: `OD:${formatStat(versusContext.beatmapStats.od)}`, centerX: 634.0 },
    { label: `AR:${formatStat(versusContext.beatmapStats.ar)}`, centerX: 724.9 },
    { label: `CS:${formatStat(versusContext.beatmapStats.cs)}`, centerX: 817.3 }
  ];
  for (const pill of statPills) {
    drawAutoText(ctx, pill.label, {
      x: pill.centerX * s,
      y: 1012 * s,
      maxWidth: 78 * s,
      fontSize: 18.5 * s,
      minFontSize: 12 * s,
      fontFamily: SEMIBOLD_FONT,
      weight: 600,
      color: "#23292e",
      align: "center"
    });
  }

  const pngBuffer = canvas.toBuffer("image/png");
  return {
    pngBuffer,
    width,
    height,
    scaleX: s,
    scaleY: height / 1080,
    channels: 4,
    hasAlpha: !options.previewMode
  };
}

export async function composeVersusThumbnail(
  rawContext: VersusRenderContext,
  options: { assetsRoot: string }
): Promise<ComposedResult> {
  const versusContext = VersusRenderContextSchema.parse(rawContext);
  await registerAssetsFonts(options.assetsRoot);

  // Exact 1280x720 replica of Figma 1865:6325 "Multi Template"
  const width = 1280;
  const height = 720;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d") as unknown as Canvas2DContext;

  const beatmapBgPath =
    versusContext.left.context.beatmap.backgroundPath ??
    versusContext.right.context.beatmap.backgroundPath;

  // 1. Beatmap BG blurred + gradient tint
  if (beatmapBgPath && existsSync(beatmapBgPath)) {
    const bgBuf = await sharp(beatmapBgPath)
      .resize(width, height, { fit: "cover" })
      .blur(6)
      .png()
      .toBuffer();
    const bgImg = await loadImage(bgBuf);
    ctx.drawImage(bgImg, 0, 0, width, height);
  } else {
    ctx.fillStyle = "#181c24";
    ctx.fillRect(0, 0, width, height);
  }

  const tintGrad = ctx.createLinearGradient(0, 0, 0, height);
  tintGrad.addColorStop(0, "rgba(35, 41, 46, 0.35)");
  tintGrad.addColorStop(1, "rgba(26, 31, 35, 0.45)");
  ctx.fillStyle = tintGrad;
  ctx.fillRect(0, 0, width, height);

  // 2. Ambient watermark + radial glow layer (reused from solo Figma template)
  const ambientPath = path.join(options.assetsRoot, "frames", "thumbnail_figma_ambient.png");
  const ambientImg = await tryLoadImage(ambientPath);
  if (ambientImg) {
    ctx.drawImage(ambientImg, 0, 0, width, height);
  }

  // 3. Static frame (outer border + top-left osu! badge + top-right star capsule)
  const framePath = path.join(options.assetsRoot, "versus", "versus_thumb_frame.png");
  const frameImg = await tryLoadImage(framePath);
  if (frameImg) {
    ctx.drawImage(frameImg, 0, 0, width, height);
  }

  // 4. Top-right star rating (Figma 1865:6358 at 1060..1250, y=30..90) — Metropolis BoldItalic
  drawAutoText(ctx, `${versusContext.beatmapStats.starRating.toFixed(2)}*`, {
    x: 1155,
    y: 61,
    maxWidth: 150,
    fontSize: 40,
    minFontSize: 22,
    fontFamily: BOLD_ITALIC_FONT,
    weight: 700,
    italic: true,
    color: "#E9E4DA",
    align: "center"
  });

  // 5. Left & Right circular avatars (Figma 1865:6350 / 1865:6353)
  const drawCircleAvatar = async (avatarPath: string | null, x: number, y: number, w: number, h: number) => {
    const img = await tryLoadImage(avatarPath);
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.52)";
    ctx.shadowBlur = 42;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = "#252a40";
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    ctx.clip();
    if (img) {
      drawCoverImage(ctx, img, x, y, w, h);
    } else {
      ctx.fillStyle = "#252a40";
      ctx.fillRect(x, y, w, h);
      drawAutoText(ctx, "osu!", {
        x: x + w / 2,
        y: y + h / 2,
        maxWidth: w * 0.7,
        fontSize: 52,
        color: "#e9e4da",
        align: "center"
      });
    }
    ctx.restore();
  };

  await drawCircleAvatar(versusContext.left.context.player.avatarPath, 78, 108, 257, 256);
  await drawCircleAvatar(versusContext.right.context.player.avatarPath, 945, 108, 257, 256);

  // 6. Player names, country ranks, and center VS (Figma 1865:6345 with dynamic non-overlap bounds)
  const lp = versusContext.left.context.player;
  const rp = versusContext.right.context.player;
  const textShadow = { color: "rgba(0,0,0,0.85)", blur: 28, offsetX: 0, offsetY: 2 };

  // Measure real italic "VS" half-width so long ranks auto-shrink with a clean gap before hitting VS.
  ctx.save();
  ctx.font = `italic 900 132px ${BLACK_ITALIC_FONT}`;
  const vsHalfW = Math.ceil(ctx.measureText("VS").width / 2);
  ctx.restore();
  const vsGap = 24;
  const leftRankMaxW = Math.max(100, (640 - vsHalfW - vsGap) - 352);
  const rightRankMaxW = Math.max(100, 928 - (640 + vsHalfW + vsGap));

  drawAutoText(ctx, lp.username, {
    x: 352,
    y: 142,
    maxWidth: 540,
    fontSize: 72,
    minFontSize: 26,
    fontFamily: BOLD_ITALIC_FONT,
    weight: 700,
    italic: true,
    color: "#E9E4DA",
    align: "left",
    shadow: textShadow
  });

  const leftTr = lp.countryRank ? `${lp.countryCode}#${lp.countryRank}` : lp.countryCode;
  drawAutoText(ctx, leftTr, {
    x: 352,
    y: 220,
    maxWidth: leftRankMaxW,
    fontSize: 52,
    minFontSize: 20,
    fontFamily: BOLD_ITALIC_FONT,
    weight: 700,
    italic: true,
    color: "#E9E4DA",
    align: "left",
    shadow: textShadow
  });

  // Center VS (Figma 1865:6354) — Metropolis BlackItalic
  drawAutoText(ctx, "VS", {
    x: 640,
    y: 247,
    maxWidth: 220,
    fontSize: 132,
    minFontSize: 80,
    fontFamily: BLACK_ITALIC_FONT,
    weight: 900,
    italic: true,
    color: "#E9E4DA",
    align: "center",
    shadow: { color: "rgba(0,0,0,0.75)", blur: 36, offsetX: 0, offsetY: 4 }
  });

  const rightTr = rp.countryRank ? `${rp.countryCode}#${rp.countryRank}` : rp.countryCode;
  drawAutoText(ctx, rightTr, {
    x: 928,
    y: 274,
    maxWidth: rightRankMaxW,
    fontSize: 52,
    minFontSize: 20,
    fontFamily: BOLD_ITALIC_FONT,
    weight: 700,
    italic: true,
    color: "#E9E4DA",
    align: "right",
    shadow: textShadow
  });

  drawAutoText(ctx, rp.username, {
    x: 928,
    y: 348,
    maxWidth: 540,
    fontSize: 72,
    minFontSize: 26,
    fontFamily: BOLD_ITALIC_FONT,
    weight: 700,
    italic: true,
    color: "#E9E4DA",
    align: "right",
    shadow: textShadow
  });

  // 7. Beatmap artist / title / [version] block (Figma 1865:6341) — Metropolis RegularItalic
  const bm = versusContext.left.context.beatmap;
  const mapFade = { startX: 0.5, endX: 1, canvasWidth: width };
  const mapShadow = { color: "rgba(0,0,0,0.85)", blur: 32, offsetX: 0, offsetY: 2 };

  drawAutoText(ctx, bm.artist, {
    x: 60,
    y: 423,
    maxWidth: 1160,
    fontSize: 60,
    minFontSize: 30,
    fontFamily: REGULAR_ITALIC_FONT,
    weight: 400,
    italic: true,
    color: "#FBFAF9",
    align: "left",
    shadow: mapShadow,
    fadeRight: mapFade
  });
  drawAutoText(ctx, bm.title, {
    x: 60,
    y: 488,
    maxWidth: 1160,
    fontSize: 60,
    minFontSize: 30,
    fontFamily: REGULAR_ITALIC_FONT,
    weight: 400,
    italic: true,
    color: "#DBD3C2",
    align: "left",
    shadow: mapShadow,
    fadeRight: mapFade
  });
  drawAutoText(ctx, `[${bm.version}]`, {
    x: 60,
    y: 553,
    maxWidth: 1160,
    fontSize: 60,
    minFontSize: 30,
    fontFamily: REGULAR_ITALIC_FONT,
    weight: 400,
    italic: true,
    color: "#DBD3C2",
    align: "left",
    shadow: mapShadow,
    fadeRight: mapFade
  });

  // 8. Mods strip (Figma 1865:6334 at x=60, y=588, 100x100 overlap -40)
  const mods = versusContext.beatmapStats.mods.filter(
    (m) => m.trim().length > 0 && m.trim().toUpperCase() !== "NM"
  );
  if (mods.length > 0) {
    let mx = 60;
    const my = 588;
    const iconSize = 100;
    for (const mod of mods) {
      const modCode = mod.trim().toUpperCase();
      const modPngPath = path.join(options.assetsRoot, "mods", `${modCode}.png`);
      const modImg = await tryLoadImage(modPngPath);
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.5)";
      ctx.shadowBlur = 18;
      if (modImg) {
        ctx.drawImage(modImg, mx, my, iconSize, iconSize);
      } else {
        drawVectorModBadge(ctx, modCode, mx, my + 16, iconSize, 68);
      }
      ctx.restore();
      mx += iconSize - 40;
    }
  }

  const pngBuffer = canvas.toBuffer("image/png");
  return {
    pngBuffer,
    width,
    height,
    scaleX: 1,
    scaleY: 1,
    channels: 4,
    hasAlpha: false
  };
}

function drawSlantedParallelogramPath(
  ctx: Canvas2DContext,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  skewDeg: number
): void {
  const slant = Math.min(w * 0.4, Math.tan((Math.abs(skewDeg) * Math.PI) / 180) * h);
  const pts: Array<[number, number]> =
    skewDeg < 0
      ? [
          [x + slant, y],
          [x + w, y],
          [x + w - slant, y + h],
          [x, y + h]
        ]
      : [
          [x, y],
          [x + w - slant, y],
          [x + w, y + h],
          [x + slant, y + h]
        ];
  const r = Math.max(0, Math.min(radius, h * 0.25, w * 0.15));
  ctx.beginPath();
  if (r <= 0.25) {
    ctx.moveTo(pts[0][0], pts[0][1]);
    ctx.lineTo(pts[1][0], pts[1][1]);
    ctx.lineTo(pts[2][0], pts[2][1]);
    ctx.lineTo(pts[3][0], pts[3][1]);
    ctx.closePath();
    return;
  }
  const midX = (pts[0][0] + pts[1][0]) / 2;
  const midY = (pts[0][1] + pts[1][1]) / 2;
  ctx.moveTo(midX, midY);
  for (let i = 1; i <= 4; i++) {
    const p1 = pts[i % 4];
    const p2 = pts[(i + 1) % 4];
    ctx.arcTo(p1[0], p1[1], p2[0], p2[1], r);
  }
  ctx.closePath();
}

export const SHORTS_VIDEO_SLOTS_1080X1920: VersusVideoSlots = {
  left: { x: 20, y: 150, width: 1040, height: 780, cutoutY: 150, cutoutH: 780, radius: 0 },
  right: { x: 20, y: 950, width: 1040, height: 780, cutoutY: 950, cutoutH: 780, radius: 0 }
};

export function getVersusShortsVideoSlots(resolution: { width: number; height: number }): VersusVideoSlots {
  const sx = resolution.width / 1080;
  const sy = resolution.height / 1920;
  const scaleSlot = (s: VersusVideoSlot): VersusVideoSlot => {
    const x = Math.round(s.x * sx);
    const y = Math.round(s.y * sy);
    let width = Math.round(s.width * sx);
    let height = Math.round(s.height * sy);
    if (width % 2 !== 0) width -= 1;
    if (height % 2 !== 0) height -= 1;
    return {
      x,
      y,
      width,
      height,
      cutoutY: s.cutoutY * sy,
      cutoutH: s.cutoutH * sy,
      radius: s.radius * sx
    };
  };
  return {
    left: scaleSlot(SHORTS_VIDEO_SLOTS_1080X1920.left),
    right: scaleSlot(SHORTS_VIDEO_SLOTS_1080X1920.right)
  };
}

export async function composeVersusShortsOverlay(
  rawContext: VersusRenderContext,
  options: ComposeVersusOptions
): Promise<ComposedResult> {
  const versusContext = VersusRenderContextSchema.parse(rawContext);
  await registerAssetsFonts(options.assetsRoot);

  const width = options.resolution?.width ?? 1080;
  const height = options.resolution?.height ?? 1920;
  const sx = width / 1080;
  const sy = height / 1920;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d") as unknown as Canvas2DContext;
  ctx.clearRect(0, 0, width, height);

  // 1. Background frame with two transparent 4:3 cutouts
  const preset = versusContext.backgroundPreset;
  const bgFile =
    preset === "osutr_gray" ? "shorts_bg_dark_minimal.png" : "shorts_bg_osutr_default.png";
  const bgPath = path.join(options.assetsRoot, "versus", bgFile);
  const bgImg = await tryLoadImage(bgPath);
  if (bgImg) {
    ctx.drawImage(bgImg, 0, 0, width, height);
  }

  // 2. Preview placeholders when rendering live UI preview (no gameplay video behind)
  if (options.previewMode) {
    const slots = getVersusShortsVideoSlots({ width, height });
    const drawSlotPreview = async (
      slot: VersusVideoSlot,
      label: string,
      entry: VersusRenderContext["left"]
    ) => {
      ctx.save();
      ctx.fillStyle = "rgba(18, 20, 24, 0.92)";
      ctx.fillRect(slot.x, slot.y, slot.width, slot.height);
      const mapBg = await tryLoadImage(entry.context.beatmap.backgroundPath);
      if (mapBg) {
        ctx.globalAlpha = 0.25;
        drawCoverImage(ctx, mapBg, slot.x, slot.y, slot.width, slot.height);
        ctx.globalAlpha = 1;
      }
      drawAutoText(ctx, label, {
        x: slot.x + slot.width / 2,
        y: slot.y + slot.height / 2 - 18 * sy,
        maxWidth: slot.width * 0.85,
        fontSize: Math.round(32 * sx),
        minFontSize: 16,
        fontFamily: BOLD_FONT,
        weight: 700,
        color: "#e9e4da",
        align: "center"
      });
      const sub = `${Math.round(entry.context.score.pp)}pp · ${entry.context.score.accuracy.toFixed(2)}%`;
      drawAutoText(ctx, sub, {
        x: slot.x + slot.width / 2,
        y: slot.y + slot.height / 2 + 24 * sy,
        maxWidth: slot.width * 0.85,
        fontSize: Math.round(24 * sx),
        minFontSize: 12,
        fontFamily: MEDIUM_FONT,
        weight: 500,
        color: "#a6a199",
        align: "center"
      });
      ctx.restore();
    };
    await drawSlotPreview(slots.left, `ÜST (P1) · ${versusContext.left.context.player.username}`, versusContext.left);
    await drawSlotPreview(slots.right, `ALT (P2) · ${versusContext.right.context.player.username}`, versusContext.right);
  }

  // 3. Draw P1 (top player, bottom-right of top viewport) & P2 (bottom player, top-left of bottom viewport) slanted avatars & flags
  const drawSlantedAvatar = async (
    avatarPath: string | null,
    x: number,
    y: number,
    w: number,
    h: number
  ) => {
    const img = await tryLoadImage(avatarPath);
    ctx.save();
    drawSlantedParallelogramPath(ctx, x * sx, y * sy, w * sx, h * sy, 8 * sx, -21.4);
    ctx.clip();
    if (img) {
      drawCoverImage(ctx, img, x * sx, y * sy, w * sx, h * sy);
    } else {
      ctx.fillStyle = "#23292e";
      ctx.fillRect(x * sx, y * sy, w * sx, h * sy);
      drawAutoText(ctx, "osu!", {
        x: (x + w / 2) * sx,
        y: (y + h / 2) * sy,
        maxWidth: w * 0.7 * sx,
        fontSize: Math.round(28 * sx),
        fontFamily: BOLD_FONT,
        weight: 700,
        color: "#e9e4da",
        align: "center"
      });
    }
    ctx.restore();
  };

  const drawSlantedFlag = async (
    countryCode: string,
    x: number,
    y: number,
    w: number,
    h: number,
    borderColor: string
  ) => {
    const ccUpper = countryCode.toUpperCase();
    const ccLower = countryCode.toLowerCase();
    let flagImg: Image | null =
      (await tryLoadImage(path.join(options.assetsRoot, "flags", `${ccLower}.png`))) ??
      (await tryLoadImage(path.join(options.assetsRoot, "flags", `${ccUpper}.png`)));
    if (!flagImg) {
      const svgPath = [
        path.join(options.assetsRoot, "flags", `${ccLower}.svg`),
        path.join(options.assetsRoot, "flags", `${ccUpper}.svg`)
      ].find((p) => existsSync(p));
      if (svgPath) {
        try {
          const pngBuf = await sharp(svgPath)
            .resize(Math.max(16, Math.round(w * sx * 3)), Math.max(12, Math.round(h * sy * 3)), {
              fit: "cover"
            })
            .png()
            .toBuffer();
          flagImg = await loadImage(pngBuf);
        } catch {
          flagImg = null;
        }
      }
    }
    ctx.save();
    drawSlantedParallelogramPath(ctx, x * sx, y * sy, w * sx, h * sy, 3 * sx, -21.4);
    ctx.save();
    ctx.clip();
    if (flagImg) {
      drawCoverImage(ctx, flagImg, x * sx, y * sy, w * sx, h * sy);
    } else {
      ctx.fillStyle = "#2a3040";
      ctx.fillRect(x * sx, y * sy, w * sx, h * sy);
      drawAutoText(ctx, ccUpper, {
        x: (x + w / 2) * sx,
        y: (y + h / 2) * sy,
        maxWidth: w * 0.9 * sx,
        fontSize: Math.round(13 * sx),
        fontFamily: BOLD_FONT,
        weight: 700,
        color: "#e9e4da",
        align: "center"
      });
    }
    ctx.restore();
    ctx.lineWidth = Math.max(1, 2 * sx);
    ctx.strokeStyle = borderColor;
    ctx.stroke();
    ctx.restore();
  };

  await drawSlantedAvatar(versusContext.left.context.player.avatarPath, 881, 810, 161, 102);
  await drawSlantedAvatar(versusContext.right.context.player.avatarPath, 40, 969, 161, 102);

  // 4. Composite cleaned static foreground (bezels, name bars, PP pills, bottom-right logo)
  const fgPath = path.join(options.assetsRoot, "versus", "shorts_overlay_fg.png");
  const fgImg = await tryLoadImage(fgPath);
  if (fgImg) {
    ctx.drawImage(fgImg, 0, 0, width, height);
  }

  // 4b. Draw player flags above the name bars matching the broadcast reference
  await drawSlantedFlag(versusContext.left.context.player.countryCode, 842, 854, 43, 27, "#e9e4da");
  await drawSlantedFlag(versusContext.right.context.player.countryCode, 211, 972, 43, 27, "#e30d40");

  // 5. Player usernames (P1 inside cream bar, P2 inside dark bar)
  drawAutoText(ctx, versusContext.left.context.player.username, {
    x: 730 * sx,
    y: 884 * sy,
    maxWidth: 210 * sx,
    fontSize: Math.round(26 * sx),
    minFontSize: Math.round(14 * sx),
    fontFamily: MEDIUM_FONT,
    weight: 500,
    color: "#23292e",
    align: "center"
  });

  drawAutoText(ctx, versusContext.right.context.player.username, {
    x: 362 * sx,
    y: 1002 * sy,
    maxWidth: 210 * sx,
    fontSize: Math.round(26 * sx),
    minFontSize: Math.round(14 * sx),
    fontFamily: MEDIUM_FONT,
    weight: 500,
    color: "#e9e4da",
    align: "center"
  });

  const pngBuffer = canvas.toBuffer("image/png");
  return {
    pngBuffer,
    width,
    height,
    scaleX: sx,
    scaleY: sy,
    channels: 4,
    hasAlpha: !options.previewMode
  };
}

export interface ComposeShortsOutroOptions {
  width?: number;
  height?: number;
  line1?: string;
  accentText?: string;
  line2Suffix?: string;
  assetsRoot: string;
}

export async function composeShortsOutroCaption(
  options: ComposeShortsOutroOptions
): Promise<ComposedResult> {
  await registerAssetsFonts(options.assetsRoot);

  const width = options.width ?? 1080;
  const height = options.height ?? 1920;
  const s = width / 1080;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d") as unknown as Canvas2DContext;
  ctx.clearRect(0, 0, width, height);

  const line1 = (options.line1 ?? "Kapışmanın devamı").trim();
  const accentText = (options.accentText ?? "YouTube").trim();
  const line2Suffix = (options.line2Suffix ?? "kanalımızda!").trim();
  const fontSize = Math.round(56 * s);
  const lineGap = Math.round(68 * s);
  const cy = height / 2;

  ctx.save();
  ctx.font = `700 ${fontSize}px ${BOLD_FONT}`;
  ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
  ctx.shadowBlur = Math.round(22 * s);
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = Math.round(4 * s);

  // Line 1 centered
  if (line1) {
    ctx.textAlign = "center";
    ctx.fillStyle = "#F3EFE7";
    ctx.fillText(line1, width / 2, cy - lineGap / 2);
  }

  // Line 2: "<accentText> <line2Suffix>" measured together for dead-center alignment
  const spacer = accentText && line2Suffix ? " " : "";
  const wAccent = accentText ? ctx.measureText(accentText).width : 0;
  const wSpace = spacer ? ctx.measureText(spacer).width : 0;
  const wSuffix = line2Suffix ? ctx.measureText(line2Suffix).width : 0;
  const totalW = wAccent + wSpace + wSuffix;
  let cursorX = width / 2 - totalW / 2;
  const line2Y = line1 ? cy + lineGap / 2 : cy;

  ctx.textAlign = "left";
  if (accentText) {
    ctx.fillStyle = "#E41B42";
    ctx.fillText(accentText, cursorX, line2Y);
    cursorX += wAccent + wSpace;
  }
  if (line2Suffix) {
    ctx.fillStyle = "#F3EFE7";
    ctx.fillText(line2Suffix, cursorX, line2Y);
  }
  ctx.restore();

  const pngBuffer = canvas.toBuffer("image/png");
  return {
    pngBuffer,
    width,
    height,
    scaleX: s,
    scaleY: s,
    channels: 4,
    hasAlpha: true
  };
}
