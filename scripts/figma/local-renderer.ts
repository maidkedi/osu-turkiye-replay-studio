import { createRequire } from "node:module";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  extractDropShadow,
  extractSolidFillColor,
  figmaColorToRgba,
  type FigmaNode,
  type FigmaPaint,
  type FigmaPathGeometry,
  type FigmaRect
} from "./parser.js";

interface CanvasGradientLike {
  addColorStop(offset: number, color: string): void;
}

interface SKRSContext2D {
  fillStyle: string | CanvasGradientLike;
  font: string;
  textAlign: string;
  textBaseline: string;
  globalAlpha: number;
  globalCompositeOperation: string;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  save(): void;
  restore(): void;
  scale(x: number, y: number): void;
  translate(x: number, y: number): void;
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  arc(x: number, y: number, r: number, start: number, end: number): void;
  closePath(): void;
  fill(path?: unknown, fillRule?: "nonzero" | "evenodd"): void;
  fillText(text: string, x: number, y: number): void;
  drawImage(img: unknown, x: number, y: number, w: number, h: number): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradientLike;
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number
  ): CanvasGradientLike;
}

interface CanvasLike {
  width: number;
  height: number;
  getContext(type: "2d"): SKRSContext2D;
  toBuffer(mime: "image/png"): Buffer;
}

interface CanvasModule {
  createCanvas(width: number, height: number): CanvasLike;
  loadImage(src: Buffer): Promise<unknown>;
  Path2D: new (path?: string) => unknown;
  GlobalFonts: {
    loadFontsFromDir(dir: string): number;
    registerFromPath(fontPath: string, nameAlias?: string): boolean;
  };
}

const composerRequire = createRequire(
  new URL("../../packages/composer/package.json", import.meta.url)
);
const { createCanvas, loadImage, Path2D, GlobalFonts } = composerRequire(
  "@napi-rs/canvas"
) as CanvasModule;

const loadedFontDirs = new Set<string>();

export function registerLocalFonts(fontsDir: string): void {
  if (loadedFontDirs.has(fontsDir)) return;
  if (!existsSync(fontsDir)) return;
  try {
    GlobalFonts.loadFontsFromDir(fontsDir);
    for (const file of readdirSync(fontsDir)) {
      if (!/\.(ttf|otf)$/i.test(file)) continue;
      const stem = path.basename(file, path.extname(file));
      try {
        GlobalFonts.registerFromPath(path.join(fontsDir, file), stem);
      } catch {
        // ignore
      }
    }
    loadedFontDirs.add(fontsDir);
  } catch {
    // ignore font load errors
  }
}

function createCanvasPaintStyle(
  ctx: SKRSContext2D,
  paint: FigmaPaint,
  width: number,
  height: number
): string | CanvasGradientLike | null {
  if (paint.visible === false) return null;
  const paintOpacity = paint.opacity ?? 1;

  if (paint.type === "SOLID" && paint.color) {
    return figmaColorToRgba(paint.color, paintOpacity);
  }

  if (
    paint.type === "GRADIENT_LINEAR" &&
    Array.isArray(paint.gradientStops) &&
    paint.gradientStops.length >= 2
  ) {
    const p0 = paint.gradientHandlePositions?.[0] ?? { x: 0, y: 0 };
    const p1 = paint.gradientHandlePositions?.[1] ?? { x: 0, y: 1 };
    const grad = ctx.createLinearGradient(p0.x * width, p0.y * height, p1.x * width, p1.y * height);
    for (const stop of paint.gradientStops) {
      grad.addColorStop(
        Math.max(0, Math.min(1, stop.position)),
        figmaColorToRgba(stop.color, paintOpacity)
      );
    }
    return grad;
  }

  return null;
}

function drawRadialEllipseFill(
  ctx: SKRSContext2D,
  paint: FigmaPaint,
  width: number,
  height: number
): boolean {
  if (
    paint.type !== "GRADIENT_RADIAL" ||
    paint.visible === false ||
    !Array.isArray(paint.gradientStops) ||
    paint.gradientStops.length < 2
  ) {
    return false;
  }

  const paintOpacity = paint.opacity ?? 1;
  const rx = Math.max(1, width / 2);
  const ry = Math.max(1, height / 2);

  ctx.save();
  ctx.translate(rx, ry);
  ctx.scale(rx, ry);
  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  for (const stop of paint.gradientStops) {
    grad.addColorStop(
      Math.max(0, Math.min(1, stop.position)),
      figmaColorToRgba(stop.color, paintOpacity)
    );
  }
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, Math.PI * 2);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  return true;
}

function drawGeometryPaints(
  ctx: SKRSContext2D,
  geometries: readonly FigmaPathGeometry[],
  paints: readonly FigmaPaint[],
  width: number,
  height: number,
  node: FigmaNode
): void {
  const shadow = extractDropShadow(node.effects);
  let shadowApplied = false;

  for (const paint of paints) {
    if (paint.type === "GRADIENT_RADIAL") {
      drawRadialEllipseFill(ctx, paint, width, height);
      continue;
    }

    const style = createCanvasPaintStyle(ctx, paint, width, height);
    if (!style) continue;

    ctx.save();
    if (shadow && !shadowApplied) {
      ctx.shadowColor = shadow.color;
      ctx.shadowBlur = shadow.blur;
      ctx.shadowOffsetX = shadow.offsetX;
      ctx.shadowOffsetY = shadow.offsetY;
      shadowApplied = true;
    } else {
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    }

    ctx.fillStyle = style;
    for (const geom of geometries) {
      const p2d = new Path2D(geom.path);
      const rule = geom.windingRule === "EVENODD" ? "evenodd" : "nonzero";
      ctx.fill(p2d, rule);
    }
    ctx.restore();
  }
}

async function renderNodeRecursive(
  ctx: SKRSContext2D,
  node: FigmaNode,
  frameBox: FigmaRect,
  imageFillBuffers: ReadonlyMap<string, Buffer>,
  parentBox: FigmaRect | null = null,
  inheritedShadow?: ReturnType<typeof extractDropShadow>
): Promise<void> {
  if (node.visible === false) return;

  const bb = node.absoluteBoundingBox;
  const relX = bb ? bb.x - frameBox.x : 0;
  const relY = bb ? bb.y - frameBox.y : 0;
  const width = node.size?.x ?? bb?.width ?? 0;
  const height = node.size?.y ?? bb?.height ?? 0;

  const nodeShadow = extractDropShadow(node.effects) ?? inheritedShadow;

  // Special case: masked image tint group (e.g. Title -> Gamemode -> osu: [mode-osu MASK, solid fill])
  if (
    (node.type === "GROUP" || node.type === "FRAME") &&
    Array.isArray(node.children) &&
    node.children.length >= 2 &&
    node.children[0]?.isMask
  ) {
    const maskNode = node.children[0]!;
    const maskImgPaint = (maskNode.fills ?? []).find(
      (f) => f.type === "IMAGE" && f.visible !== false && f.imageRef
    );
    const tintNode = node.children.slice(1).find((c) => c.visible !== false);
    const tintColor = tintNode ? extractSolidFillColor(tintNode.fills) : undefined;
    const imgBuf = maskImgPaint?.imageRef ? imageFillBuffers.get(maskImgPaint.imageRef) : undefined;

    if (imgBuf && tintColor && maskNode.absoluteBoundingBox) {
      const mbb = maskNode.absoluteBoundingBox;
      const mw = Math.max(1, Math.round(mbb.width * 2));
      const mh = Math.max(1, Math.round(mbb.height * 2));
      const off = createCanvas(mw, mh);
      const octx = off.getContext("2d");
      const img = await loadImage(imgBuf);
      octx.drawImage(img, 0, 0, mw, mh);
      octx.globalCompositeOperation = "source-in";
      octx.fillStyle = tintColor;
      octx.fillRect(0, 0, mw, mh);

      ctx.save();
      ctx.globalAlpha *= node.opacity ?? 1;
      if (nodeShadow) {
        ctx.shadowColor = nodeShadow.color;
        ctx.shadowBlur = nodeShadow.blur;
        ctx.shadowOffsetX = nodeShadow.offsetX;
        ctx.shadowOffsetY = nodeShadow.offsetY;
      }
      ctx.drawImage(off, mbb.x - frameBox.x, mbb.y - frameBox.y, mbb.width, mbb.height);
      ctx.restore();
      return;
    }
  }

  // Vector / Boolean Operation / Rectangle / Ellipse with explicit Figma path geometry
  if (
    (node.fillGeometry && node.fillGeometry.length > 0) ||
    (node.strokeGeometry && node.strokeGeometry.length > 0)
  ) {
    ctx.save();
    ctx.globalAlpha *= node.opacity ?? 1;

    // Apply exact rotated/sheared relativeTransform when present (critical for rotated radial glow ellipses!)
    const rt = node.relativeTransform;
    const hasRotationOrShear =
      rt != null && (Math.abs(rt[0][1]) > 0.0005 || Math.abs(rt[1][0]) > 0.0005);

    if (hasRotationOrShear && rt && parentBox) {
      const originX = parentBox.x - frameBox.x;
      const originY = parentBox.y - frameBox.y;
      ctx.transform(rt[0][0], rt[1][0], rt[0][1], rt[1][1], originX + rt[0][2], originY + rt[1][2]);
    } else {
      ctx.translate(relX, relY);
    }

    if (node.fillGeometry && node.fillGeometry.length > 0 && node.fills && node.fills.length > 0) {
      drawGeometryPaints(ctx, node.fillGeometry, node.fills, width, height, node);
    }

    if (
      node.strokeGeometry &&
      node.strokeGeometry.length > 0 &&
      node.strokes &&
      node.strokes.length > 0
    ) {
      drawGeometryPaints(ctx, node.strokeGeometry, node.strokes, width, height, node);
    }

    ctx.restore();
    if (node.type === "BOOLEAN_OPERATION") return;
  }

  // Static TEXT node (e.g. Title -> "osu!")
  if (node.type === "TEXT" && node.characters) {
    const color = extractSolidFillColor(node.fills) ?? "#FFFFFF";
    const fontSize = Math.max(10, Math.round(node.style?.fontSize ?? 32));
    const weight = String(Math.round(node.style?.fontWeight ?? 700));
    const italic = node.style?.italic ? "italic " : "";
    const ps = node.style?.fontPostScriptName?.trim();
    const fam = node.style?.fontFamily?.trim();
    const family = [ps, fam, "Segoe UI", "Inter", "Arial", "sans-serif"]
      .filter((v): v is string => Boolean(v))
      .join(", ");

    ctx.save();
    ctx.globalAlpha *= node.opacity ?? 1;
    ctx.font = `${italic}${weight} ${fontSize}px ${family}`;
    ctx.fillStyle = color;
    ctx.textBaseline = "middle";
    const align = (node.style?.textAlignHorizontal ?? "LEFT").toUpperCase();
    let tx = relX;
    if (align === "CENTER") {
      ctx.textAlign = "center";
      tx = relX + width / 2;
    } else if (align === "RIGHT") {
      ctx.textAlign = "right";
      tx = relX + width;
    } else {
      ctx.textAlign = "left";
    }
    const ty = relY + height / 2;

    if (nodeShadow) {
      ctx.shadowColor = nodeShadow.color;
      ctx.shadowBlur = nodeShadow.blur;
      ctx.shadowOffsetX = nodeShadow.offsetX;
      ctx.shadowOffsetY = nodeShadow.offsetY;
    }
    ctx.fillText(node.characters, tx, ty);
    ctx.restore();
    return;
  }

  for (const child of node.children ?? []) {
    await renderNodeRecursive(
      ctx,
      child,
      frameBox,
      imageFillBuffers,
      bb ?? parentBox,
      nodeShadow
    );
  }
}

export function collectImageRefs(node: FigmaNode, out: Set<string> = new Set()): Set<string> {
  if (node.visible === false) return out;
  for (const paint of node.fills ?? []) {
    if (paint.visible !== false && paint.type === "IMAGE" && paint.imageRef) {
      out.add(paint.imageRef);
    }
  }
  for (const child of node.children ?? []) {
    collectImageRefs(child, out);
  }
  return out;
}

function findNodeWithParent(
  root: FigmaNode,
  targetId: string,
  parent: FigmaNode | null = null
): { node: FigmaNode; parent: FigmaNode | null } | null {
  if (root.id === targetId) return { node: root, parent };
  for (const child of root.children ?? []) {
    const hit = findNodeWithParent(child, targetId, root);
    if (hit) return hit;
  }
  return null;
}

export async function renderStaticNodesLocally(options: {
  frameNodeWithGeometry: FigmaNode;
  staticNodeIds: readonly string[];
  frameBox: FigmaRect;
  imageFillBuffers: ReadonlyMap<string, Buffer>;
  outputScale?: number;
}): Promise<Buffer> {
  const scale = Math.max(1, options.outputScale ?? 2);
  const canvasW = Math.max(1, Math.round(options.frameBox.width * scale));
  const canvasH = Math.max(1, Math.round(options.frameBox.height * scale));

  const canvas = createCanvas(canvasW, canvasH);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvasW, canvasH);
  ctx.scale(scale, scale);

  for (const nodeId of options.staticNodeIds) {
    const hit = findNodeWithParent(options.frameNodeWithGeometry, nodeId);
    if (!hit) continue;
    await renderNodeRecursive(
      ctx,
      hit.node,
      options.frameBox,
      options.imageFillBuffers,
      hit.parent?.absoluteBoundingBox ?? options.frameBox
    );
  }

  return canvas.toBuffer("image/png");
}

export interface UnifiedGradeCanvasSpec {
  /** Ranks container bounds relative to the thumbnail frame (e.g. x=864, y=30, w=386, h=400). */
  ranksBox: FigmaRect;
  /** Exact relative box of each grade key (A..SSH) inside the target frame's Ranks group. */
  gradeRelBoxes?: Record<string, FigmaRect>;
  /** Extra margin around ranksBox to hold the 50px glow without clipping. */
  shadowPad: number;
  /** Frame bounding box of the target thumbnail (used to align each grade node precisely). */
  frameBox: FigmaRect;
}

export function renderGradeTextLocally(
  node: FigmaNode,
  scale = 2,
  unifiedSpec?: UnifiedGradeCanvasSpec,
  gradeKey?: string
): Buffer {
  const text = (node.characters ?? node.name ?? "S").trim();
  const fontSize = Math.max(120, Math.round(node.style?.fontSize ?? 400));
  const color = extractSolidFillColor(node.fills) ?? "#FFF25D";
  const shadow = extractDropShadow(node.effects);
  const weight = String(Math.round(node.style?.fontWeight ?? 700));
  const italic = node.style?.italic !== false ? "italic " : "";
  const ps = node.style?.fontPostScriptName?.trim();
  const fam = node.style?.fontFamily?.trim();
  const family = [ps, fam, "Segoe UI", "Inter", "Arial", "sans-serif"]
    .filter((v): v is string => Boolean(v))
    .join(", ");

  let w: number;
  let h: number;
  let cx: number;
  let cy: number;

  if (unifiedSpec) {
    const { ranksBox, shadowPad, gradeRelBoxes } = unifiedSpec;
    w = Math.round(ranksBox.width + shadowPad * 2);
    h = Math.round(ranksBox.height + shadowPad * 2);
    const exactRel = gradeKey ? gradeRelBoxes?.[gradeKey] : undefined;
    const nodeW = exactRel?.width ?? node.absoluteBoundingBox?.width ?? fontSize * 0.75;
    const nodeH = exactRel?.height ?? node.absoluteBoundingBox?.height ?? fontSize;
    const localX = exactRel ? exactRel.x - ranksBox.x : Math.max(0, ranksBox.width - nodeW);
    cx = shadowPad + localX + nodeW / 2 - fontSize * 0.005;
    cy = shadowPad + nodeH * 0.48;
  } else {
    const pad = Math.round(fontSize * 0.16);
    w = Math.max(Math.round((node.absoluteBoundingBox?.width ?? fontSize * 0.8) + pad * 2), 200);
    h = Math.max(Math.round((node.absoluteBoundingBox?.height ?? fontSize) + pad * 2), 200);
    cx = w / 2;
    cy = h / 2;
  }

  const canvas = createCanvas(Math.round(w * scale), Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);

  ctx.font = `${italic}${weight} ${fontSize}px ${family}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = color;

  if (shadow) {
    ctx.shadowColor = shadow.color;
    ctx.shadowBlur = shadow.blur;
    ctx.shadowOffsetX = shadow.offsetX;
    ctx.shadowOffsetY = shadow.offsetY;
  }

  ctx.fillText(text, cx, cy);
  return canvas.toBuffer("image/png");
}
