import { createCanvas, type Canvas } from "@napi-rs/canvas";
import { cp, mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

export type Canvas2DContext = ReturnType<Canvas["getContext"]>;

export const STANDARD_MODS = [
  "EZ",
  "NF",
  "HT",
  "HD",
  "DT",
  "NC",
  "HR",
  "FL",
  "SD",
  "PF",
  "SO",
  "RX",
  "AP",
  "AT",
  "TD",
  "V2"
] as const;

export const STANDARD_GRADES = [
  "SSH",
  "SS",
  "SH",
  "S",
  "A",
  "B",
  "C",
  "D"
] as const;

type ModCategory =
  | "ez"
  | "hd"
  | "dt"
  | "hr"
  | "ht"
  | "fl"
  | "nf"
  | "special";

function getModCategory(mod: string): ModCategory {
  switch (mod) {
    case "EZ":
      return "ez";
    case "HD":
    case "SD":
    case "PF":
      return "hd";
    case "DT":
    case "NC":
      return "dt";
    case "HR":
      return "hr";
    case "HT":
    case "RX":
    case "AP":
      return "ht";
    case "FL":
      return "fl";
    case "NF":
    case "SO":
    case "AT":
    case "TD":
    case "V2":
      return "nf";
    default:
      return "special";
  }
}

function getModGradientColors(mod: string): [string, string] {
  switch (getModCategory(mod)) {
    case "ez":
      return ["#58e36b", "#147a3d"];
    case "hd":
      return ["#ffd86c", "#a86b12"];
    case "dt":
      return ["#9d7cff", "#4f2aa8"];
    case "hr":
      return ["#ff5b73", "#8e1027"];
    case "ht":
      return ["#56e7ff", "#087c9a"];
    case "fl":
      return ["#9aa4b8", "#3f4757"];
    case "nf":
      return ["#617cff", "#243d9a"];
    default:
      return ["#d7deea", "#5c6474"];
  }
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

function drawCenteredText(
  ctx: Canvas2DContext,
  text: string,
  centerX: number,
  centerY: number,
  maxWidth: number,
  fontSize: number,
  italic = false
): void {
  const fontItalic = italic ? "italic " : "";
  ctx.font = `${fontItalic}800 ${Math.max(8, Math.round(fontSize))}px Segoe UI, Inter, Arial, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const measured = ctx.measureText(text);
  const safeMaxWidth = Math.max(8, maxWidth);
  if (measured.width > safeMaxWidth) {
    const shrink = safeMaxWidth / measured.width;
    const shrunkSize = Math.max(8, fontSize * shrink);
    ctx.font = `${fontItalic}800 ${Math.round(shrunkSize)}px Segoe UI, Inter, Arial, sans-serif`;
  }

  ctx.fillStyle = "#FFFFFF";
  ctx.fillText(text, centerX, centerY + 1);
}

export function drawVectorModBadge(
  ctx: Canvas2DContext,
  mod: string,
  x: number,
  y: number,
  width: number,
  height: number
): void {
  const [topColor, bottomColor] = getModGradientColors(mod);
  const radius = Math.min(14, height * 0.28);
  const skew = Math.min(12, width * 0.16);

  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
  ctx.shadowBlur = Math.max(3, height * 0.12);
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = Math.max(1, height * 0.05);

  drawParallelogramPath(ctx, x + 1, y + 1, width - 2, height - 2, skew);
  const gradient = ctx.createLinearGradient(x, y, x + width, y + height);
  gradient.addColorStop(0, topColor);
  gradient.addColorStop(0.55, bottomColor);
  gradient.addColorStop(1, "rgba(8, 10, 18, 0.92)");
  ctx.fillStyle = gradient;
  ctx.fill();

  ctx.shadowColor = "transparent";
  ctx.lineWidth = Math.max(1, height * 0.035);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.70)";
  drawParallelogramPath(ctx, x + 1, y + 1, width - 2, height - 2, skew);
  ctx.stroke();

  ctx.save();
  drawParallelogramPath(ctx, x + 3, y + 3, width - 6, height * 0.42, Math.max(4, skew * 0.7));
  ctx.clip();
  const gloss = ctx.createLinearGradient(x, y, x + width, y);
  gloss.addColorStop(0, "rgba(255, 255, 255, 0.36)");
  gloss.addColorStop(0.45, "rgba(255, 255, 255, 0.10)");
  gloss.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = gloss;
  ctx.fillRect(x, y, width, height);
  ctx.restore();

  ctx.lineWidth = Math.max(1.5, height * 0.045);
  ctx.strokeStyle = "rgba(0, 0, 0, 0.32)";
  drawParallelogramPath(ctx, x + 4, y + 4, width - 8, height - 8, Math.max(5, skew * 0.65));
  ctx.stroke();

  ctx.shadowColor = "rgba(0, 0, 0, 0.75)";
  ctx.shadowBlur = Math.max(2, height * 0.08);
  ctx.shadowOffsetY = 1;
  drawCenteredText(
    ctx,
    mod.toUpperCase(),
    x + width / 2,
    y + height / 2,
    width - 14,
    height * 0.42
  );

  ctx.restore();
}

export function drawVectorGradeEmblem(
  ctx: Canvas2DContext,
  grade: string,
  x: number,
  y: number,
  width: number,
  height: number
): void {
  const normalized = grade.toUpperCase();
  let label = normalized;
  let topColor = "#ffffff";
  let midColor = "#c8d2e0";
  let bottomColor = "#657184";
  let glowColor = "rgba(255, 255, 255, 0.45)";

  if (normalized === "SSH" || normalized === "SH") {
    label = normalized === "SSH" ? "SS" : "S";
    topColor = "#ffffff";
    midColor = "#d8e3f2";
    bottomColor = "#7a879b";
    glowColor = "rgba(226, 238, 255, 0.55)";
  } else if (normalized === "SS" || normalized === "S") {
    label = normalized;
    topColor = "#fff7bd";
    midColor = "#ffc84b";
    bottomColor = "#a85f0d";
    glowColor = "rgba(255, 198, 66, 0.58)";
  } else if (normalized === "A") {
    label = "A";
    topColor = "#7df0b4";
    midColor = "#16a968";
    bottomColor = "#075b39";
    glowColor = "rgba(44, 220, 139, 0.50)";
  } else if (normalized === "B") {
    label = "B";
    topColor = "#8edcff";
    midColor = "#2b93d8";
    bottomColor = "#124f86";
    glowColor = "rgba(70, 184, 255, 0.48)";
  } else if (normalized === "C") {
    label = "C";
    topColor = "#c9a0ff";
    midColor = "#7d4bd8";
    bottomColor = "#3b1f82";
    glowColor = "rgba(169, 105, 255, 0.48)";
  } else if (normalized === "D") {
    label = "D";
    topColor = "#ff8a97";
    midColor = "#c52f45";
    bottomColor = "#6b1020";
    glowColor = "rgba(255, 73, 96, 0.48)";
  }

  const cx = x + width / 2;
  const cy = y + height / 2;
  const outerRadius = Math.min(width, height) * 0.42;
  const innerRadius = outerRadius * 0.76;

  ctx.save();

  ctx.shadowColor = glowColor;
  ctx.shadowBlur = Math.max(10, width * 0.08);
  ctx.beginPath();
  ctx.arc(cx, cy, outerRadius, 0, Math.PI * 2);
  const outerGradient = ctx.createLinearGradient(x, y, x + width, y + height);
  outerGradient.addColorStop(0, topColor);
  outerGradient.addColorStop(0.45, midColor);
  outerGradient.addColorStop(1, bottomColor);
  ctx.fillStyle = outerGradient;
  ctx.fill();

  ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
  ctx.shadowBlur = Math.max(6, width * 0.045);
  ctx.shadowOffsetY = Math.max(2, height * 0.018);
  ctx.lineWidth = Math.max(3, width * 0.018);
  ctx.strokeStyle = "rgba(8, 10, 16, 0.78)";
  ctx.stroke();

  ctx.shadowColor = "transparent";
  ctx.beginPath();
  ctx.arc(cx, cy, innerRadius, 0, Math.PI * 2);
  const innerGradient = ctx.createRadialGradient(
    cx - outerRadius * 0.35,
    cy - outerRadius * 0.45,
    outerRadius * 0.08,
    cx,
    cy,
    innerRadius
  );
  innerGradient.addColorStop(0, "rgba(255, 255, 255, 0.72)");
  innerGradient.addColorStop(0.24, topColor);
  innerGradient.addColorStop(0.68, midColor);
  innerGradient.addColorStop(1, bottomColor);
  ctx.fillStyle = innerGradient;
  ctx.fill();

  ctx.lineWidth = Math.max(1.5, width * 0.010);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.46)";
  ctx.stroke();

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, innerRadius * 0.86, Math.PI * 1.05, Math.PI * 1.75);
  ctx.lineTo(cx, cy);
  ctx.closePath();
  ctx.clip();
  const shine = ctx.createLinearGradient(x, y, x + width, y + height);
  shine.addColorStop(0, "rgba(255, 255, 255, 0.46)");
  shine.addColorStop(0.55, "rgba(255, 255, 255, 0.10)");
  shine.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = shine;
  ctx.fillRect(x, y, width, height);
  ctx.restore();

  ctx.shadowColor = "rgba(0, 0, 0, 0.78)";
  ctx.shadowBlur = Math.max(4, width * 0.035);
  ctx.shadowOffsetY = Math.max(2, height * 0.016);
  ctx.lineWidth = Math.max(3, width * 0.022);
  ctx.strokeStyle = "rgba(13, 15, 24, 0.82)";
  drawCenteredText(
    ctx,
    label,
    cx,
    cy + height * 0.015,
    width * 0.62,
    height * (label === "SS" ? 0.34 : 0.44),
    true
  );

  ctx.restore();
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function shouldWritePng(
  filePath: string,
  overwrite: boolean
): Promise<boolean> {
  if (overwrite) return true;
  return !(await exists(filePath));
}

function drawHudPlaceholder(ctx: Canvas2DContext, width: number, height: number): void {
  ctx.clearRect(0, 0, width, height);

  const left = 30;
  const top = 22;
  const right = width - 28;
  const bottom = height - 24;
  const centerX = (left + right) / 2;
  const centerY = (top + bottom) / 2;

  ctx.save();
  ctx.translate(centerX, centerY);
  ctx.transform(1, 0, Math.tan((-18 * Math.PI) / 180), 1, 0, 0);

  const panelWidth = right - left;
  const panelHeight = bottom - top;
  const panelX = -panelWidth / 2;
  const panelY = -panelHeight / 2;

  ctx.shadowColor = "rgba(0, 0, 0, 0.38)";
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 7;
  drawRoundedRectPath(ctx, panelX, panelY, panelWidth, panelHeight, 22);
  ctx.fillStyle = "rgba(14, 17, 28, 0.55)";
  ctx.fill();

  ctx.shadowColor = "transparent";
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  drawRoundedRectPath(ctx, panelX + 3, panelY + 3, panelWidth - 6, panelHeight - 6, 18);
  ctx.stroke();

  const accentGradient = ctx.createLinearGradient(panelX, panelY, panelX + panelWidth, panelY + panelHeight);
  accentGradient.addColorStop(0, "rgba(255, 73, 169, 0.92)");
  accentGradient.addColorStop(0.48, "rgba(120, 231, 255, 0.82)");
  accentGradient.addColorStop(1, "rgba(255, 73, 169, 0.0)");

  ctx.lineWidth = 3;
  ctx.strokeStyle = accentGradient;
  ctx.beginPath();
  ctx.moveTo(panelX + 34, panelY + panelHeight - 28);
  ctx.lineTo(panelX + panelWidth - 42, panelY + panelHeight - 28);
  ctx.stroke();

  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(70, 232, 255, 0.34)";
  ctx.beginPath();
  ctx.moveTo(panelX + 42, panelY + 26);
  ctx.lineTo(panelX + panelWidth - 90, panelY + 26);
  ctx.stroke();

  ctx.restore();
}

function drawThumbnailPlaceholder(
  ctx: Canvas2DContext,
  width: number,
  height: number
): void {
  ctx.clearRect(0, 0, width, height);

  const inset = 20;
  const x = inset;
  const y = inset;
  const w = width - inset * 2;
  const h = height - inset * 2;
  const radius = 20;

  ctx.save();
  ctx.shadowColor = "rgba(255, 102, 170, 0.34)";
  ctx.shadowBlur = 14;
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = "rgba(255, 102, 170, 0.42)";
  drawRoundedRectPath(ctx, x, y, w, h, radius);
  ctx.stroke();

  ctx.shadowColor = "transparent";
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(95, 231, 255, 0.46)";
  const tick = 34;

  ctx.beginPath();
  ctx.moveTo(x + radius + 8, y);
  ctx.lineTo(x + radius + 8 + tick, y);
  ctx.moveTo(x, y + radius + 8);
  ctx.lineTo(x, y + radius + 8 + tick);

  ctx.moveTo(x + w - radius - 8 - tick, y);
  ctx.lineTo(x + w - radius - 8, y);
  ctx.moveTo(x + w, y + radius + 8);
  ctx.lineTo(x + w, y + radius + 8 + tick);

  ctx.moveTo(x + radius + 8, y + h);
  ctx.lineTo(x + radius + 8 + tick, y + h);
  ctx.moveTo(x, y + h - radius - 8 - tick);
  ctx.lineTo(x, y + h - radius - 8);

  ctx.moveTo(x + w - radius - 8 - tick, y + h);
  ctx.lineTo(x + w - radius - 8, y + h);
  ctx.moveTo(x + w, y + h - radius - 8 - tick);
  ctx.lineTo(x + w, y + h - radius - 8);
  ctx.stroke();

  ctx.restore();
}

async function copyFlagIcons(assetsRoot: string): Promise<void> {
  const require = createRequire(import.meta.url);
  const flagPackageJson = require.resolve("flag-icons/package.json");
  const sourceDir = path.join(path.dirname(flagPackageJson), "flags", "4x3");
  const targetDir = path.join(assetsRoot, "flags");

  if (!(await exists(sourceDir))) return;

  const entries = await readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".svg")) continue;

    const sourcePath = path.join(sourceDir, entry.name);
    const targetPath = path.join(targetDir, entry.name);
    if (!(await exists(targetPath))) {
      await cp(sourcePath, targetPath);
    }
  }
}

export async function generatePlaceholderAssets(
  assetsRoot: string,
  options?: { overwrite?: boolean }
): Promise<{
  hudFramePath: string;
  thumbnailFramePath: string;
  modCount: number;
  gradeCount: number;
  flagCount: number;
}> {
  const framesDir = path.join(assetsRoot, "frames");
  const modsDir = path.join(assetsRoot, "mods");
  const gradesDir = path.join(assetsRoot, "grades");
  const flagsDir = path.join(assetsRoot, "flags");
  const fontsDir = path.join(assetsRoot, "fonts");

  await mkdir(framesDir, { recursive: true });
  await mkdir(modsDir, { recursive: true });
  await mkdir(gradesDir, { recursive: true });
  await mkdir(flagsDir, { recursive: true });
  await mkdir(fontsDir, { recursive: true });

  const hudFramePath = path.join(framesDir, "hud_placeholder.png");
  if (await shouldWritePng(hudFramePath, options?.overwrite === true)) {
    const canvas = createCanvas(680, 240);
    const ctx = canvas.getContext("2d");
    drawHudPlaceholder(ctx, 680, 240);
    await writeFile(hudFramePath, canvas.toBuffer("image/png"));
  }

  const thumbnailFramePath = path.join(
    framesDir,
    "thumbnail_frame_placeholder.png"
  );
  if (await shouldWritePng(thumbnailFramePath, options?.overwrite === true)) {
    const canvas = createCanvas(1280, 720);
    const ctx = canvas.getContext("2d");
    drawThumbnailPlaceholder(ctx, 1280, 720);
    await writeFile(thumbnailFramePath, canvas.toBuffer("image/png"));
  }

  for (const mod of STANDARD_MODS) {
    const modPath = path.join(modsDir, `${mod}.png`);
    if (!(await shouldWritePng(modPath, options?.overwrite === true))) continue;

    const canvas = createCanvas(88, 62);
    const ctx = canvas.getContext("2d");
    drawVectorModBadge(ctx, mod, 0, 0, 88, 62);
    await writeFile(modPath, canvas.toBuffer("image/png"));
  }

  for (const grade of STANDARD_GRADES) {
    const gradePath = path.join(gradesDir, `${grade}.png`);
    if (!(await shouldWritePng(gradePath, options?.overwrite === true))) continue;

    const canvas = createCanvas(256, 256);
    const ctx = canvas.getContext("2d");
    drawVectorGradeEmblem(ctx, grade, 0, 0, 256, 256);
    await writeFile(gradePath, canvas.toBuffer("image/png"));
  }

  await copyFlagIcons(assetsRoot);

  const flagEntries = await readdir(flagsDir, { withFileTypes: true });
  const flagCount = flagEntries.filter(
    (entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".svg")
  ).length;

  return {
    hudFramePath,
    thumbnailFramePath,
    modCount: STANDARD_MODS.length,
    gradeCount: STANDARD_GRADES.length,
    flagCount
  };
}
