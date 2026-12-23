import { createCanvas, GlobalFonts, loadImage, type Canvas, type Image } from "@napi-rs/canvas";
import { readFile, stat, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import sharp from "sharp";
import {
  TemplateSchema,
  type Dimensions,
  type LayerShadow,
  type RenderContext,
  type Template,
  type TemplateLayer
} from "@osu-render/contracts";
import { resolveModsList, resolveTemplateString } from "./bindings.js";
import { drawVectorGradeEmblem, drawVectorModBadge, type Canvas2DContext } from "./placeholders.js";

export interface ComposeOptions {
  assetsRoot?: string;
  workspaceRoot?: string;
  videoResolution?: Dimensions;
  targetResolution?: Dimensions;
}

export interface ComposedResult {
  pngBuffer: Buffer;
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  channels: number;
  hasAlpha: boolean;
}

const loadedFontDirs = new Set<string>();

export async function registerAssetsFonts(assetsRoot?: string): Promise<void> {
  if (!assetsRoot) return;
  const resolvedRoot = path.resolve(assetsRoot);
  if (loadedFontDirs.has(resolvedRoot)) return;
  const fontsDir = path.join(resolvedRoot, "fonts");
  try {
    await stat(fontsDir);
    const entries = await readdir(fontsDir);
    for (const file of entries) {
      if (!/\.(ttf|otf)$/i.test(file)) continue;
      const fullPath = path.join(fontsDir, file);
      const stem = path.basename(file, path.extname(file));
      try {
        // Register using intrinsic family name, plus stem alias when different.
        GlobalFonts.registerFromPath(fullPath);
        GlobalFonts.registerFromPath(fullPath, stem);
      } catch {
        // ignore registration failure
      }
    }
    loadedFontDirs.add(resolvedRoot);
  } catch {
    // directory doesn't exist or can't be read – skip silently
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    const s = await stat(filePath);
    return s.isFile();
  } catch {
    return false;
  }
}

function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(rootDir);
  if (process.platform === "win32") {
    const t = resolvedTarget.toLowerCase();
    const r = resolvedRoot.toLowerCase();
    return t === r || t.startsWith(r + path.sep);
  }
  return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + path.sep);
}

export async function resolveAssetPath(
  rawSrc: string,
  context: RenderContext,
  options: ComposeOptions
): Promise<string | null> {
  const resolved = resolveTemplateString(rawSrc, context);
  const candidate = resolved.text.trim();
  if (candidate.length === 0 || candidate.includes("\0")) return null;

  const workspaceRoot = path.resolve(
    options.workspaceRoot ?? (options.assetsRoot ? path.dirname(options.assetsRoot) : process.cwd())
  );
  const assetsRoot = path.resolve(options.assetsRoot ?? path.join(workspaceRoot, "assets"));

  // Absolute path – permit only inside assetsRoot/workspaceRoot or explicitly bound context paths.
  if (path.isAbsolute(candidate)) {
    const resolvedCandidate = path.resolve(candidate);
    const hasTemplateBinding = rawSrc.includes("{{");
    const allowedDynamicPaths = [
      context.player.avatarPath,
      context.beatmap.backgroundPath
    ]
      .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      .map((p) => path.resolve(p));
    const matchesDynamic =
      hasTemplateBinding &&
      allowedDynamicPaths.some((allowed) =>
        process.platform === "win32"
          ? allowed.toLowerCase() === resolvedCandidate.toLowerCase()
          : allowed === resolvedCandidate
      );

    if (
      !matchesDynamic &&
      !isPathInsideDir(resolvedCandidate, assetsRoot) &&
      !isPathInsideDir(resolvedCandidate, workspaceRoot)
    ) {
      return null;
    }
    if (await fileExists(resolvedCandidate)) return resolvedCandidate;
    return null;
  }

  // Reject Windows-style drive paths when running on POSIX.
  if (path.win32.isAbsolute(candidate)) return null;

  // Relative to workspaceRoot (confined)
  const fromWorkspace = path.resolve(workspaceRoot, candidate);
  if (isPathInsideDir(fromWorkspace, workspaceRoot) && (await fileExists(fromWorkspace))) {
    return fromWorkspace;
  }

  // Relative to assetsRoot (confined)
  const fromAssets = path.resolve(assetsRoot, candidate);
  if (isPathInsideDir(fromAssets, assetsRoot) && (await fileExists(fromAssets))) {
    return fromAssets;
  }

  return null;
}

function drawRoundedRectPath(
  ctx: Canvas2DContext,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawParallelogramPath(
  ctx: Canvas2DContext,
  x: number,
  y: number,
  width: number,
  height: number,
  skew = 10
): void {
  const s = Math.max(0, Math.min(skew, width / 3));
  ctx.beginPath();
  ctx.moveTo(x + s, y);
  ctx.lineTo(x + width - s, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + s);
  ctx.lineTo(x + width, y + height - s);
  ctx.quadraticCurveTo(x + width, y + height, x + width - s, y + height);
  ctx.lineTo(x + s, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - s);
  ctx.lineTo(x, y + s);
  ctx.quadraticCurveTo(x, y, x + s, y);
  ctx.closePath();
}

export function drawSlantedParallelogramPath(
  ctx: Canvas2DContext,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  skewDeg: number
): void {
  const rawSlant = Math.tan((Math.abs(skewDeg) * Math.PI) / 180) * h;
  const slant = Math.min(rawSlant, w * 0.48);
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
  const r = Math.max(0, Math.min(radius, (w - slant) / 2, h / 2));
  const midStartX = (pts[3]![0] + pts[0]![0]) / 2;
  const midStartY = (pts[3]![1] + pts[0]![1]) / 2;
  ctx.beginPath();
  ctx.moveTo(midStartX, midStartY);
  for (let i = 0; i < 4; i += 1) {
    const curr = pts[i]!;
    const next = pts[(i + 1) % 4]!;
    ctx.arcTo(curr[0], curr[1], next[0], next[1], r);
  }
  ctx.closePath();
}

function buildMaskPath(
  ctx: Canvas2DContext,
  mask: string,
  x: number,
  y: number,
  w: number,
  h: number,
  borderRadius: number,
  maskSkewDeg?: number
): void {
  if (mask === "parallelogram" && maskSkewDeg && Math.abs(maskSkewDeg) >= 0.5) {
    drawSlantedParallelogramPath(ctx, x, y, w, h, borderRadius > 0 ? borderRadius : 8, maskSkewDeg);
    return;
  }
  switch (mask) {
    case "circle": {
      const rx = w / 2;
      const ry = h / 2;
      ctx.beginPath();
      ctx.ellipse(x + rx, y + ry, rx, ry, 0, 0, Math.PI * 2);
      ctx.closePath();
      break;
    }
    case "rounded":
    case "parallelogram":
      drawRoundedRectPath(ctx, x, y, w, h, borderRadius > 0 ? borderRadius : 8);
      break;
    case "rect":
    default:
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      break;
  }
}

function applyClipMask(
  ctx: Canvas2DContext,
  mask: string,
  x: number,
  y: number,
  w: number,
  h: number,
  borderRadius: number,
  maskSkewDeg?: number
): void {
  buildMaskPath(ctx, mask, x, y, w, h, borderRadius, maskSkewDeg);
  ctx.clip();
}

function applyShadow(
  ctx: Canvas2DContext,
  shadow: LayerShadow | undefined,
  s: number
): void {
  if (!shadow) return;
  ctx.shadowColor = shadow.color;
  ctx.shadowBlur = shadow.blur * s;
  ctx.shadowOffsetX = shadow.offsetX * s;
  ctx.shadowOffsetY = shadow.offsetY * s;
}

function clearShadow(ctx: Canvas2DContext): void {
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
}

async function renderBeatmapBg(
  ctx: Canvas2DContext,
  layer: TemplateLayer & { type: "beatmap_bg" },
  dx: number,
  dy: number,
  lw: number,
  lh: number,
  context: RenderContext,
  options: ComposeOptions,
  s: number
): Promise<void> {
  const bgPath = await resolveAssetPath(layer.src, context, options);

  if (bgPath) {
    try {
      let pipeline = sharp(bgPath).resize(
        Math.max(1, Math.round(lw)),
        Math.max(1, Math.round(lh)),
        { fit: "cover", position: "centre" }
      );
      if (layer.blurPx > 0.3) {
        pipeline = pipeline.blur(layer.blurPx * s);
      }
      const buf = await pipeline.png().toBuffer();
      const img = await loadImage(buf);
      ctx.drawImage(img, dx, dy, lw, lh);
    } catch {
      // fallback to gradient
      const grad = ctx.createLinearGradient(dx, dy, dx + lw, dy + lh);
      grad.addColorStop(0, layer.fallbackColor);
      grad.addColorStop(1, "#090b12");
      ctx.fillStyle = grad;
      ctx.fillRect(dx, dy, lw, lh);
    }
  } else {
    const grad = ctx.createLinearGradient(dx, dy, dx + lw, dy + lh);
    grad.addColorStop(0, layer.fallbackColor);
    grad.addColorStop(1, "#090b12");
    ctx.fillStyle = grad;
    ctx.fillRect(dx, dy, lw, lh);
  }

  // Dim overlay
  if (layer.dim > 0) {
    ctx.fillStyle = `rgba(0,0,0,${layer.dim})`;
    ctx.fillRect(dx, dy, lw, lh);
  }

  // Optional gradient stops
  if (layer.gradient && layer.gradient.stops.length > 0) {
    const angleRad = ((layer.gradient.angleDeg ?? 180) * Math.PI) / 180;
    const cx = dx + lw / 2;
    const cy = dy + lh / 2;
    const halfLen = Math.sqrt(lw * lw + lh * lh) / 2;
    const x0 = cx - Math.cos(angleRad) * halfLen;
    const y0 = cy - Math.sin(angleRad) * halfLen;
    const x1 = cx + Math.cos(angleRad) * halfLen;
    const y1 = cy + Math.sin(angleRad) * halfLen;
    const grad = ctx.createLinearGradient(x0, y0, x1, y1);
    for (const stop of layer.gradient.stops) {
      grad.addColorStop(stop.offset, stop.color);
    }
    ctx.fillStyle = grad;
    ctx.fillRect(dx, dy, lw, lh);
  }

  // Vignette
  if (layer.vignette > 0) {
    const cx = dx + lw / 2;
    const cy = dy + lh / 2;
    const maxR = Math.sqrt(lw * lw + lh * lh) / 2;
    const vignetteGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, maxR);
    vignetteGrad.addColorStop(0, "rgba(0,0,0,0)");
    vignetteGrad.addColorStop(1, `rgba(0,0,0,${layer.vignette})`);
    ctx.fillStyle = vignetteGrad;
    ctx.fillRect(dx, dy, lw, lh);
  }
}

async function renderStaticPng(
  ctx: Canvas2DContext,
  layer: TemplateLayer & { type: "static_png" },
  dx: number,
  dy: number,
  lw: number,
  lh: number,
  context: RenderContext,
  options: ComposeOptions
): Promise<void> {
  const srcPath = await resolveAssetPath(layer.src, context, options);
  if (!srcPath) return;

  try {
    const isSvg = srcPath.toLowerCase().endsWith(".svg");
    const targetW = Math.max(1, Math.round(lw));
    const targetH = Math.max(1, Math.round(lh));

    if (isSvg) {
      // Rasterize native SVG directly at the target pixel dimensions so vectors stay sharp at any resolution.
      const density = Math.min(600, Math.max(72, Math.round(144 * Math.max(1, Math.max(targetW, targetH) / 512))));
      const sharpFit = layer.fit === "contain" ? "contain" : layer.fit === "cover" ? "cover" : "fill";
      const svgPngBuf = await sharp(srcPath, { density })
        .resize(targetW, targetH, {
          fit: sharpFit,
          background: { r: 0, g: 0, b: 0, alpha: 0 }
        })
        .png()
        .toBuffer();
      const img = await loadImage(svgPngBuf);
      ctx.drawImage(img, dx, dy, lw, lh);
      return;
    }

    const img = await loadImage(srcPath);
    switch (layer.fit) {
      case "fill":
        ctx.drawImage(img, dx, dy, lw, lh);
        break;
      case "contain": {
        const aspect = Math.min(lw / img.width, lh / img.height);
        const drawW = img.width * aspect;
        const drawH = img.height * aspect;
        const ox = dx + (lw - drawW) / 2;
        const oy = dy + (lh - drawH) / 2;
        ctx.drawImage(img, ox, oy, drawW, drawH);
        break;
      }
      case "cover": {
        const aspect = Math.max(lw / img.width, lh / img.height);
        const scaledW = img.width * aspect;
        const scaledH = img.height * aspect;
        ctx.save();
        ctx.beginPath();
        ctx.rect(dx, dy, lw, lh);
        ctx.clip();
        ctx.drawImage(img, dx + (lw - scaledW) / 2, dy + (lh - scaledH) / 2, scaledW, scaledH);
        ctx.restore();
        break;
      }
    }
  } catch {
    // silently ignore missing image
  }
}

async function renderImage(
  ctx: Canvas2DContext,
  layer: TemplateLayer & { type: "image" },
  dx: number,
  dy: number,
  lw: number,
  lh: number,
  context: RenderContext,
  options: ComposeOptions,
  s: number
): Promise<void> {
  // Shadow on outer shape before clipping
  if (layer.shadow) {
    ctx.save();
    applyShadow(ctx, layer.shadow, s);
    buildMaskPath(ctx, layer.mask, dx, dy, lw, lh, layer.borderRadius * s, layer.maskSkewDeg);
    ctx.fillStyle = "rgba(0,0,0,0.6)";
    ctx.fill();
    ctx.restore();
  }

  ctx.save();
  applyClipMask(ctx, layer.mask, dx, dy, lw, lh, layer.borderRadius * s, layer.maskSkewDeg);

  const srcPath = await resolveAssetPath(layer.src, context, options);
  if (srcPath) {
    try {
      const img = await loadImage(srcPath);
      switch (layer.fit) {
        case "cover": {
          const aspect = Math.max(lw / img.width, lh / img.height);
          const scaledW = img.width * aspect;
          const scaledH = img.height * aspect;
          ctx.drawImage(img, dx + (lw - scaledW) / 2, dy + (lh - scaledH) / 2, scaledW, scaledH);
          break;
        }
        case "contain": {
          const aspect = Math.min(lw / img.width, lh / img.height);
          const drawW = img.width * aspect;
          const drawH = img.height * aspect;
          ctx.drawImage(img, dx + (lw - drawW) / 2, dy + (lh - drawH) / 2, drawW, drawH);
          break;
        }
        case "fill":
        default:
          ctx.drawImage(img, dx, dy, lw, lh);
          break;
      }
    } catch {
      // fallback
      ctx.fillStyle = layer.fallbackColor;
      ctx.fillRect(dx, dy, lw, lh);
      if (layer.fallbackText) {
        ctx.save();
        ctx.font = `600 ${Math.max(10, Math.round(lh * 0.2))}px Segoe UI, Inter, Arial, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#FFFFFF";
        ctx.fillText(layer.fallbackText, dx + lw / 2, dy + lh / 2);
        ctx.restore();
      }
    }
  } else {
    ctx.fillStyle = layer.fallbackColor;
    ctx.fillRect(dx, dy, lw, lh);
    if (layer.fallbackText) {
      ctx.save();
      ctx.font = `600 ${Math.max(10, Math.round(lh * 0.2))}px Segoe UI, Inter, Arial, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#FFFFFF";
      ctx.fillText(layer.fallbackText, dx + lw / 2, dy + lh / 2);
      ctx.restore();
    }
  }

  ctx.restore(); // unclip

  // Border
  if (layer.borderColor && layer.borderWidth > 0) {
    ctx.save();
    ctx.strokeStyle = layer.borderColor;
    ctx.lineWidth = layer.borderWidth * s;
    buildMaskPath(ctx, layer.mask, dx, dy, lw, lh, layer.borderRadius * s, layer.maskSkewDeg);
    ctx.stroke();
    ctx.restore();
  }
}

async function renderFlag(
  ctx: Canvas2DContext,
  layer: TemplateLayer & { type: "flag" },
  dx: number,
  dy: number,
  lw: number,
  lh: number,
  context: RenderContext,
  options: ComposeOptions,
  s: number
): Promise<void> {
  const assetsRoot = options.assetsRoot ?? path.join(
    options.workspaceRoot ?? process.cwd(),
    "assets"
  );

  const cc = resolveTemplateString(layer.countryCode, context).text.trim().toLowerCase();

  // Shadow
  if (layer.shadow) {
    ctx.save();
    applyShadow(ctx, layer.shadow, s);
    applyClipMask(ctx, layer.mask, dx, dy, lw, lh, layer.borderRadius * s, layer.maskSkewDeg);
    ctx.fillStyle = "rgba(0,0,0,0.01)";
    ctx.fill();
    ctx.restore();
  }

  let svgPath: string | null = null;

  // Try assetsRoot/flags/${cc}.svg
  const localFlag = path.join(assetsRoot, "flags", `${cc}.svg`);
  if (await fileExists(localFlag)) {
    svgPath = localFlag;
  } else {
    // Try flag-icons package
    try {
      const require = createRequire(import.meta.url);
      const flagPkgJson = require.resolve("flag-icons/package.json");
      const pkgFlagDir = path.join(path.dirname(flagPkgJson), "flags", "4x3", `${cc}.svg`);
      if (await fileExists(pkgFlagDir)) {
        svgPath = pkgFlagDir;
      }
    } catch {
      // flag-icons not available
    }
  }

  ctx.save();
  applyClipMask(ctx, layer.mask, dx, dy, lw, lh, layer.borderRadius * s, layer.maskSkewDeg);

  if (svgPath) {
    try {
      const rasterized = await sharp(svgPath)
        .resize(Math.max(4, Math.round(lw * 2)), Math.max(4, Math.round(lh * 2)), { fit: "cover" })
        .png()
        .toBuffer();
      const img = await loadImage(rasterized);
      ctx.drawImage(img, dx, dy, lw, lh);
    } catch {
      // fallback
      ctx.fillStyle = "#2a3040";
      ctx.fillRect(dx, dy, lw, lh);
      ctx.save();
      ctx.font = `700 ${Math.max(10, Math.round(lh * 0.4))}px Segoe UI, Inter, Arial, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#FFFFFF";
      ctx.fillText(cc.toUpperCase(), dx + lw / 2, dy + lh / 2);
      ctx.restore();
    }
  } else {
    // Clean fallback slate rectangle with uppercase country code
    ctx.fillStyle = "#2a3040";
    ctx.fillRect(dx, dy, lw, lh);
    ctx.save();
    ctx.font = `700 ${Math.max(10, Math.round(lh * 0.4))}px Segoe UI, Inter, Arial, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#FFFFFF";
    ctx.fillText(cc.toUpperCase(), dx + lw / 2, dy + lh / 2);
    ctx.restore();
  }

  ctx.restore(); // unclip

  // Border
  if (layer.borderColor && layer.borderWidth > 0) {
    ctx.save();
    ctx.strokeStyle = layer.borderColor;
    ctx.lineWidth = layer.borderWidth * s;
    buildMaskPath(ctx, layer.mask, dx, dy, lw, lh, layer.borderRadius * s, layer.maskSkewDeg);
    ctx.stroke();
    ctx.restore();
  }
}

async function renderText(
  ctx: Canvas2DContext,
  layer: TemplateLayer & { type: "text" },
  dx: number,
  dy: number,
  lw: number,
  lh: number,
  context: RenderContext,
  options: ComposeOptions,
  s: number,
  scaleX: number
): Promise<void> {
  const res = resolveTemplateString(layer.text, context);

  if (layer.hideIfEmpty && (res.text.trim().length === 0 || res.hasEmptyToken)) {
    return; // skip entire layer including background
  }

  let displayText = res.text;
  if (layer.decimalSeparator === ",") {
    displayText = displayText.replace(/(\d)\.(\d)/g, "$1,$2");
  }
  if (layer.uppercase) {
    displayText = displayText.toUpperCase();
  }

  // Background
  const bg = layer.background;
  if (bg) {
    ctx.save();
    drawRoundedRectPath(ctx, dx, dy, lw, lh, bg.borderRadius * s);

    if (bg.gradientEndColor) {
      const angleRad = ((bg.gradientAngleDeg ?? 135) * Math.PI) / 180;
      const cx = dx + lw / 2;
      const cy = dy + lh / 2;
      const halfLen = Math.sqrt(lw * lw + lh * lh) / 2;
      const grad = ctx.createLinearGradient(
        cx - Math.cos(angleRad) * halfLen,
        cy - Math.sin(angleRad) * halfLen,
        cx + Math.cos(angleRad) * halfLen,
        cy + Math.sin(angleRad) * halfLen
      );
      grad.addColorStop(0, bg.color);
      grad.addColorStop(1, bg.gradientEndColor);
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = bg.color;
    }
    ctx.fill();

    if (bg.borderColor && bg.borderWidth > 0) {
      ctx.strokeStyle = bg.borderColor;
      ctx.lineWidth = bg.borderWidth * s;
      drawRoundedRectPath(ctx, dx, dy, lw, lh, bg.borderRadius * s);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Compute text positioning
  const padX = (bg?.paddingX ?? 0) * s;
  const effectiveMaxWidth = layer.maxWidth ? layer.maxWidth * scaleX : Math.max(8, lw - padX * 2);

  let fontSize = Math.round(layer.fontSize * s);
  const minFontSize = Math.max(8, Math.round(layer.minFontSize * s));
  const fontWeightStr = String(layer.fontWeight ?? (layer.bold ? 700 : 400));

  // Auto-shrink
  if (layer.autoShrink) {
    while (fontSize > minFontSize) {
      const fontItalic = layer.italic ? "italic " : "";
      ctx.font = `${fontItalic}${fontWeightStr} ${fontSize}px ${layer.fontFamily}`;
      if (ctx.measureText(displayText).width <= effectiveMaxWidth) break;
      fontSize--;
    }
  }

  // Ellipsize if still too wide at minFontSize (skip ellipsize when fadeRight masks overflow)
  const fontItalic = layer.italic ? "italic " : "";
  ctx.font = `${fontItalic}${fontWeightStr} ${fontSize}px ${layer.fontFamily}`;

  if (!layer.fadeRight && ctx.measureText(displayText).width > effectiveMaxWidth) {
    while (displayText.length > 1 && ctx.measureText(displayText + "…").width > effectiveMaxWidth) {
      displayText = displayText.slice(0, -1);
    }
    displayText += "…";
  }

  // Horizontal alignment
  let textX: number;
  switch (layer.align) {
    case "left":
      textX = dx + padX;
      ctx.textAlign = "left";
      break;
    case "center":
      textX = dx + lw / 2;
      ctx.textAlign = "center";
      break;
    case "right":
      textX = dx + lw - padX;
      ctx.textAlign = "right";
      break;
  }

  // Vertical alignment
  let textY: number;
  switch (layer.verticalAlign) {
    case "top":
      textY = dy + fontSize * 0.5 + (bg?.paddingY ?? 0) * s;
      break;
    case "bottom":
      textY = dy + lh - fontSize * 0.3 - (bg?.paddingY ?? 0) * s;
      break;
    case "middle":
    default:
      textY = dy + lh / 2;
      break;
  }

  const baseline =
    layer.verticalAlign === "top"
      ? "top"
      : layer.verticalAlign === "bottom"
        ? "bottom"
        : "middle";

  const drawTextCore = (target: Canvas2DContext, tx: number, ty: number): void => {
    target.font = `${fontItalic}${fontWeightStr} ${fontSize}px ${layer.fontFamily}`;
    target.textAlign = layer.align;
    target.textBaseline = baseline;

    // Shadow
    if (layer.shadow) {
      target.save();
      applyShadow(target, layer.shadow, s);
      target.fillStyle = layer.color;
      target.fillText(displayText, tx, ty);
      target.restore();
    }

    // Stroke
    if (layer.stroke && layer.stroke.width > 0) {
      target.save();
      clearShadow(target);
      target.strokeStyle = layer.stroke.color;
      target.lineWidth = layer.stroke.width * s;
      target.lineJoin = "round";
      target.strokeText(displayText, tx, ty);
      target.restore();
    }

    // Fill
    clearShadow(target);
    target.fillStyle = layer.color;
    target.fillText(displayText, tx, ty);
  };

  if (layer.fadeRight) {
    const shadowMargin = Math.ceil(((layer.shadow?.blur ?? 0) * 2 + 16) * s);
    const offW = Math.max(1, Math.ceil(lw + shadowMargin * 2));
    const offH = Math.max(1, Math.ceil(lh + shadowMargin * 2));
    const off = createCanvas(offW, offH);
    const octx = off.getContext("2d");
    drawTextCore(octx, textX - dx + shadowMargin, textY - dy + shadowMargin);

    octx.save();
    octx.globalCompositeOperation = "destination-in";
    const startPx = shadowMargin + lw * layer.fadeRight.startX;
    const endPx = shadowMargin + lw * layer.fadeRight.endX;
    const maskGrad = octx.createLinearGradient(startPx, 0, endPx, 0);
    maskGrad.addColorStop(0, "rgba(255, 255, 255, 1)");
    maskGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
    octx.fillStyle = maskGrad;
    octx.fillRect(0, 0, offW, offH);
    octx.restore();

    ctx.drawImage(off, dx - shadowMargin, dy - shadowMargin, offW, offH);
    return;
  }

  drawTextCore(ctx, textX, textY);
}

async function renderModStrip(
  ctx: Canvas2DContext,
  layer: TemplateLayer & { type: "mod_strip" },
  dx: number,
  dy: number,
  lw: number,
  lh: number,
  context: RenderContext,
  options: ComposeOptions,
  s: number
): Promise<void> {
  const assetsRoot = options.assetsRoot ?? path.join(
    options.workspaceRoot ?? process.cwd(),
    "assets"
  );

  let mods = resolveModsList(layer.mods, context).filter((m) => {
    if (layer.hideNoMod && (m === "NM" || m === "NOMOD")) return false;
    return true;
  });

  if (mods.length === 0) return;

  const iw = layer.iconWidth * s;
  const ih = layer.iconHeight * s;
  const gap = layer.gap * s;
  const totalWidth = mods.length * iw + (mods.length - 1) * gap;

  let startX: number;
  switch (layer.align) {
    case "left":
      startX = dx;
      break;
    case "center":
      startX = dx + (lw - totalWidth) / 2;
      break;
    case "right":
      startX = dx + lw - totalWidth;
      break;
  }

  const iy = dy + (lh - ih) / 2;
  const drawIndex = async (i: number): Promise<void> => {
    const mod = mods[i]!;
    const ix = startX + i * (iw + gap);

    const customModPngPath = layer.iconDir
      ? path.join(assetsRoot, layer.iconDir, `${mod}.png`)
      : null;
    const defaultModPngPath = path.join(assetsRoot, "mods", `${mod}.png`);
    const modPngPath =
      customModPngPath && (await fileExists(customModPngPath))
        ? customModPngPath
        : defaultModPngPath;

    if (await fileExists(modPngPath)) {
      try {
        // Shadow for each icon
        if (layer.shadow) {
          ctx.save();
          applyShadow(ctx, layer.shadow, s);
        }
        const img = await loadImage(modPngPath);
        ctx.drawImage(img, ix, iy, iw, ih);
        if (layer.shadow) {
          ctx.restore();
        }
      } catch {
        drawVectorModBadge(ctx, mod, ix, iy, iw, ih);
      }
    } else {
      drawVectorModBadge(ctx, mod, ix, iy, iw, ih);
    }
  };

  if (layer.reverseStack) {
    for (let i = mods.length - 1; i >= 0; i--) {
      await drawIndex(i);
    }
  } else {
    for (let i = 0; i < mods.length; i++) {
      await drawIndex(i);
    }
  }
}

async function renderGradeIcon(
  ctx: Canvas2DContext,
  layer: TemplateLayer & { type: "grade_icon" },
  dx: number,
  dy: number,
  lw: number,
  lh: number,
  context: RenderContext,
  options: ComposeOptions,
  s: number
): Promise<void> {
  const assetsRoot = options.assetsRoot ?? path.join(
    options.workspaceRoot ?? process.cwd(),
    "assets"
  );

  const grade = resolveTemplateString(layer.grade, context).text.trim().toUpperCase();
  if (grade.length === 0) return;

  const customGradePngPath = layer.iconDir
    ? path.join(assetsRoot, layer.iconDir, `${grade}.png`)
    : null;
  const defaultGradePngPath = path.join(assetsRoot, "grades", `${grade}.png`);
  const gradePngPath =
    customGradePngPath && (await fileExists(customGradePngPath))
      ? customGradePngPath
      : defaultGradePngPath;

  if (await fileExists(gradePngPath)) {
    try {
      // Shadow
      if (layer.shadow) {
        ctx.save();
        applyShadow(ctx, layer.shadow, s);
      }

      const img = await loadImage(gradePngPath);

      if (layer.fit === "contain") {
        const aspect = Math.min(lw / img.width, lh / img.height);
        const drawW = img.width * aspect;
        const drawH = img.height * aspect;
        ctx.drawImage(img, dx + (lw - drawW) / 2, dy + (lh - drawH) / 2, drawW, drawH);
      } else {
        ctx.drawImage(img, dx, dy, lw, lh);
      }

      if (layer.shadow) {
        ctx.restore();
      }
    } catch {
      drawVectorGradeEmblem(ctx, grade, dx, dy, lw, lh);
    }
  } else {
    drawVectorGradeEmblem(ctx, grade, dx, dy, lw, lh);
  }
}

export async function composeTemplate(
  templateInput: Template | unknown,
  context: RenderContext,
  options?: ComposeOptions
): Promise<ComposedResult> {
  const template = TemplateSchema.parse(templateInput);

  await registerAssetsFonts(options?.assetsRoot);

  let scaleX = 1;
  let scaleY = 1;

  if (options?.targetResolution) {
    scaleX = options.targetResolution.width / template.canvas.width;
    scaleY = options.targetResolution.height / template.canvas.height;
  } else if (
    template.purpose === "video_overlay" &&
    template.placement.scaleWithVideo &&
    options?.videoResolution
  ) {
    const s = options.videoResolution.height / template.referenceResolution.height;
    scaleX = s;
    scaleY = s;
  }

  const outWidth = Math.max(1, Math.round(template.canvas.width * scaleX));
  const outHeight = Math.max(1, Math.round(template.canvas.height * scaleY));

  const canvas = createCanvas(outWidth, outHeight);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, outWidth, outHeight);

  // Stable sort by zIndex ascending, filtering visibility and conditional showWhen rules
  const visibleLayers = template.layers
    .filter((l) => {
      if (!l.visible) return false;
      if (l.showWhen === "fc" && context.score.nMiss !== 0) return false;
      if (l.showWhen === "has_miss" && context.score.nMiss <= 0) return false;
      return true;
    })
    .slice()
    .sort((a, b) => a.zIndex - b.zIndex);

  for (const layer of visibleLayers) {
    const lx = layer.x * scaleX;
    const ly = layer.y * scaleY;
    const lw = layer.width * scaleX;
    const lh = layer.height * scaleY;
    const s = Math.min(scaleX, scaleY);

    ctx.save();
    ctx.globalAlpha = layer.opacity;

    if (layer.skewX !== 0 || layer.rotation !== 0) {
      const cx = lx + lw / 2;
      const cy = ly + lh / 2;
      ctx.translate(cx, cy);
      if (layer.rotation !== 0) {
        ctx.rotate((layer.rotation * Math.PI) / 180);
      }
      if (layer.skewX !== 0) {
        ctx.transform(1, 0, Math.tan((layer.skewX * Math.PI) / 180), 1, 0, 0);
      }
    }

    // Draw position in local or global coords
    const drawX = layer.skewX !== 0 || layer.rotation !== 0 ? -lw / 2 : lx;
    const drawY = layer.skewX !== 0 || layer.rotation !== 0 ? -lh / 2 : ly;

    switch (layer.type) {
      case "beatmap_bg":
        await renderBeatmapBg(ctx, layer, drawX, drawY, lw, lh, context, options ?? {}, s);
        break;

      case "static_png":
        await renderStaticPng(ctx, layer, drawX, drawY, lw, lh, context, options ?? {});
        break;

      case "image":
        await renderImage(ctx, layer, drawX, drawY, lw, lh, context, options ?? {}, s);
        break;

      case "flag":
        await renderFlag(ctx, layer, drawX, drawY, lw, lh, context, options ?? {}, s);
        break;

      case "text":
        await renderText(ctx, layer, drawX, drawY, lw, lh, context, options ?? {}, s, scaleX);
        break;

      case "mod_strip":
        await renderModStrip(ctx, layer, drawX, drawY, lw, lh, context, options ?? {}, s);
        break;

      case "grade_icon":
        await renderGradeIcon(ctx, layer, drawX, drawY, lw, lh, context, options ?? {}, s);
        break;
    }

    ctx.restore();
  }

  const pngBuffer = canvas.toBuffer("image/png");

  const meta = await sharp(pngBuffer).metadata();
  if (meta.width !== outWidth || meta.height !== outHeight) {
    throw new Error(
      `Output size mismatch: expected ${outWidth}x${outHeight}, got ${meta.width}x${meta.height}`
    );
  }

  return {
    pngBuffer,
    width: outWidth,
    height: outHeight,
    scaleX,
    scaleY,
    channels: meta.channels ?? 4,
    hasAlpha: Boolean(meta.hasAlpha)
  };
}

export async function composeTemplateFromFile(
  templatePath: string,
  context: RenderContext,
  options?: ComposeOptions
): Promise<ComposedResult> {
  const raw = await readFile(templatePath, "utf-8");
  const parsed = JSON.parse(raw);
  return composeTemplate(parsed, context, options);
}

export async function exportImageFormat(
  pngBuffer: Buffer,
  format: "png" | "webp" | "jpeg",
  quality = 90
): Promise<Buffer> {
  switch (format) {
    case "png":
      return sharp(pngBuffer).png().toBuffer();
    case "webp":
      return sharp(pngBuffer).webp({ quality }).toBuffer();
    case "jpeg":
      return sharp(pngBuffer).jpeg({ quality }).toBuffer();
  }
}
