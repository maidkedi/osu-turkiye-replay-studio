import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

interface MinimalCanvasCtx {
  fillStyle: string | object;
  strokeStyle: string | object;
  lineWidth: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  rect(x: number, y: number, w: number, h: number): void;
  arc(x: number, y: number, r: number, s: number, e: number): void;
  fill(rule?: string): void;
  stroke(): void;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(a: number): void;
  fillText(t: string, x: number, y: number): void;
  strokeText(t: string, x: number, y: number): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): {
    addColorStop(offset: number, color: string): void;
  };
}

interface MinimalCanvas {
  getContext(id: "2d"): MinimalCanvasCtx;
  toBuffer(mime: "image/png"): Buffer;
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const composerRequire = createRequire(path.join(repoRoot, "packages", "composer", "package.json"));
const { createCanvas, GlobalFonts } = composerRequire("@napi-rs/canvas") as {
  createCanvas(w: number, h: number): MinimalCanvas;
  GlobalFonts: {
    loadFontsFromDir(dir: string): void;
    registerFromPath(p: string, alias: string): void;
  };
};
const assetsRoot = path.join(repoRoot, "assets");
const akademiRoot = path.join(assetsRoot, "akademi");
const akademiGradesDir = path.join(akademiRoot, "grades");
const akademiModsDir = path.join(akademiRoot, "mods");
const akademiModesDir = path.join(akademiRoot, "modes");
const framesDir = path.join(assetsRoot, "frames");
const fontsDir = path.join(assetsRoot, "fonts");

const CDR_DIR = path.join(process.env.USERPROFILE || os.homedir(), "Desktop", "Overlays and Thumbails");
const THUMB_CDR = path.join(CDR_DIR, "akademi thumbnail.cdr");
const OVERLAY_CDR = path.join(CDR_DIR, "akademi overlay (1).cdr");

const INKSCAPE_CANDIDATES = [
  "C:\\Program Files\\Inkscape\\bin\\inkscape.com",
  "C:\\Program Files\\Inkscape\\bin\\inkscape.exe",
  "inkscape"
];

function findInkscape(): string {
  for (const c of INKSCAPE_CANDIDATES) {
    if (c === "inkscape" || existsSync(c)) return c;
  }
  throw new Error("Inkscape binary not found");
}

function registerFonts(): void {
  if (!existsSync(fontsDir)) return;
  GlobalFonts.loadFontsFromDir(fontsDir);
  for (const stem of [
    "ArchivoExpanded-Medium",
    "ArchivoExpanded-SemiBold",
    "ArchivoExpanded-Bold",
    "ArchivoExpanded-ExtraBold",
    "ArchivoExpanded-Black"
  ]) {
    const fp = path.join(fontsDir, `${stem}.ttf`);
    if (existsSync(fp)) {
      try {
        GlobalFonts.registerFromPath(fp, stem);
      } catch {
        // ignore alias errors
      }
    }
  }
}

function extractSvgImages(svgText: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const tagRe = /<image\b([^>]*?)\/?>/gs;
  let tm: RegExpExecArray | null;
  while ((tm = tagRe.exec(svgText)) !== null) {
    const attrs = tm[1]!;
    const idMatch = attrs.match(/\bid="([^"]+)"/);
    const hrefMatch = attrs.match(/(?:xlink:href|href)="data:image\/[^;]+;base64,([^"]+)"/s);
    if (idMatch?.[1] && hrefMatch?.[1]) {
      out.set(idMatch[1], Buffer.from(hrefMatch[1].replace(/\s+/g, ""), "base64"));
    }
  }
  return out;
}

function decodeImageToPngViaPillow(rawBuf: Buffer, tmpDir: string, name: string): Buffer {
  const pyBin = path.join(repoRoot, "bin", "py-runtime", process.platform === "win32" ? "python.exe" : "bin/python3");
  const inFile = path.join(tmpDir, `${name}.bmp`);
  const outFile = path.join(tmpDir, `${name}.png`);
  // Write synchronously inside helper? Use execFileSync with files written via node:fs
  writeFileSync(inFile, rawBuf);
  execFileSync(pyBin, ["-c", `from PIL import Image; Image.open(${JSON.stringify(inFile)}).convert("RGBA").save(${JSON.stringify(outFile)})`], {
    stdio: "ignore"
  });
  return readFileSync(outFile);
}

function extractPathD(svgText: string, pathId: string): string {
  const re = new RegExp(`<path\\b[^>]*\\bd="([^"]+)"[^>]*\\bid="${pathId}"`, "s");
  const m = svgText.match(re);
  if (m?.[1]) return m[1].trim();
  const re2 = new RegExp(`<path\\b[^>]*\\bid="${pathId}"[^>]*\\bd="([^"]+)"`, "s");
  const m2 = svgText.match(re2);
  if (m2?.[1]) return m2[1].trim();
  throw new Error(`Could not find SVG path id="${pathId}"`);
}

function extractLayerPaths(svgText: string, groupId: string): string[] {
  const openIdx = svgText.indexOf(`id="${groupId}"`);
  if (openIdx === -1) return [];
  const start = svgText.lastIndexOf("<g", openIdx);
  let depth = 0;
  let i = start;
  while (i < svgText.length) {
    const nextOpen = svgText.indexOf("<g", i + 1);
    const nextClose = svgText.indexOf("</g>", i + 1);
    if (nextClose === -1) break;
    if (nextOpen !== -1 && nextOpen < nextClose) {
      depth++;
      i = nextOpen;
    } else {
      if (depth === 0) {
        const block = svgText.slice(start, nextClose + 4);
        const paths: string[] = [];
        const pre = /<path\b[^>]*\bd="([^"]+)"[^>]*\/?>/gs;
        let pm: RegExpExecArray | null;
        while ((pm = pre.exec(block)) !== null) {
          paths.push(pm[1]!.trim());
        }
        return paths;
      }
      depth--;
      i = nextClose;
    }
  }
  return [];
}

/**
 * Flood-fill strictly from outer edges to remove exterior white background
 * while keeping interior white letters (D, C, S, SH, SS, SSH) 100% opaque.
 */
async function removeExteriorWhite(bmpBuf: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(bmpBuf)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  const ch = info.channels; // 4
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  const isBgWhite = (idx: number): boolean => {
    const o = idx * ch;
    const r = data[o]!;
    const g = data[o + 1]!;
    const b = data[o + 2]!;
    return r >= 238 && g >= 238 && b >= 238;
  };

  const push = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const idx = y * w + x;
    if (visited[idx]) return;
    if (!isBgWhite(idx)) return;
    visited[idx] = 1;
    queue[tail++] = idx;
  };

  for (let x = 0; x < w; x++) {
    push(x, 0);
    push(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    push(0, y);
    push(w - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++]!;
    const x = idx % w;
    const y = (idx - x) / w;
    data[idx * ch + 3] = 0;
    push(x + 1, y);
    push(x - 1, y);
    push(x, y + 1);
    push(x, y - 1);
  }

  // Soft 1px edge feathering on pixels adjacent to removed exterior white to eliminate jagged halos.
  const toFeather: Array<[number, number]> = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (visited[idx]) continue;
      const o = idx * ch;
      const r = data[o]!;
      const g = data[o + 1]!;
      const b = data[o + 2]!;
      if (r >= 200 && g >= 200 && b >= 200) {
        const adj =
          (x > 0 && visited[idx - 1]) ||
          (x + 1 < w && visited[idx + 1]) ||
          (y > 0 && visited[idx - w]) ||
          (y + 1 < h && visited[idx + w]);
        if (adj) {
          const lum = (r + g + b) / 3;
          const alpha = Math.max(0, Math.min(255, Math.round(((255 - lum) / 55) * 255)));
          toFeather.push([o + 3, alpha]);
        }
      }
    }
  }
  for (const [offset, alpha] of toFeather) {
    data[offset] = Math.min(data[offset]!, alpha);
  }

  return sharp(data, { raw: { width: w, height: h, channels: ch } }).png().toBuffer();
}

function drawPixelPlus(
  ctx: MinimalCanvasCtx,
  cx: number,
  cy: number,
  arm: number,
  thick: number,
  color: string
): void {
  ctx.fillStyle = color;
  ctx.fillRect(cx - thick / 2, cy - arm, thick, arm * 2);
  ctx.fillRect(cx - arm, cy - thick / 2, arm * 2, thick);
}

function drawPixelCross(
  ctx: MinimalCanvasCtx,
  cx: number,
  cy: number,
  arm: number,
  thick: number,
  color: string
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.PI / 4);
  drawPixelPlus(ctx, 0, 0, arm, thick, color);
  ctx.restore();
}

const MOD_LIST = [
  "EZ", "NF", "HT", "DC",
  "HD", "DT", "NC", "HR", "FL", "SD", "PF", "FI", "BL",
  "SO", "RX", "AP", "AT", "CN",
  "MR", "RD", "CO", "DA", "TP",
  "1K", "2K", "3K", "4K", "5K", "6K", "7K", "8K", "9K", "10K",
  "CL", "TD", "V2"
] as const;

const DIFF_INCREASE_MODS = new Set(["HD", "DT", "NC", "HR", "FL", "SD", "PF", "FI", "BL"]);
const DIFF_REDUCE_MODS = new Set(["EZ", "NF", "HT", "DC"]);

function buildAkademiModPng(mod: string): Buffer {
  const W = 348;
  const H = 204;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");

  const cardX = 22;
  const cardY = 22;
  const cardW = 304;
  const cardH = 160;

  let ringColor: string;
  let dotColor: string;
  let textColor: string;
  let plusColor: string;
  let crossColor: string;

  // Fill card background gradient matching Photo 1 & CDR palette
  const grad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH * 0.4);
  if (DIFF_INCREASE_MODS.has(mod)) {
    grad.addColorStop(0, "#1c2126");
    grad.addColorStop(0.32, "#2a2c2b");
    grad.addColorStop(0.75, "#d8c474");
    grad.addColorStop(1, "#ffe68a");
    dotColor = "#11161b";
    ringColor = "#03131c";
    textColor = "#03131c";
    plusColor = "#ffe68a";
    crossColor = "#ffe68a";
  } else if (DIFF_REDUCE_MODS.has(mod)) {
    grad.addColorStop(0, "#00b887");
    grad.addColorStop(0.55, "#00c993");
    grad.addColorStop(1, "#2ad8a7");
    dotColor = "#ffffff";
    ringColor = "#ffffff";
    textColor = "#03131c";
    plusColor = "#00c993";
    crossColor = "#ffe68a";
  } else {
    grad.addColorStop(0, "#00c993");
    grad.addColorStop(0.52, "#7bdba0");
    grad.addColorStop(1, "#ffe68a");
    dotColor = "#ffffff";
    ringColor = "#03131c";
    textColor = "#03131c";
    plusColor = "#00c993";
    crossColor = "#ffe68a";
  }

  // Slight dark shadow behind card
  ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
  ctx.fillRect(cardX + 4, cardY + 6, cardW, cardH);

  // Card fill
  ctx.fillStyle = grad;
  ctx.fillRect(cardX, cardY, cardW, cardH);

  // Subtle top/bottom highlight edge like Photo 1
  ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
  ctx.lineWidth = 2;
  ctx.strokeRect(cardX + 1, cardY + 1, cardW - 2, cardH - 2);

  // Left solid circle (covered by adjacent left mod when reverse-stacked)
  ctx.beginPath();
  ctx.arc(cardX + 76, cardY + cardH / 2, 42, 0, Math.PI * 2);
  ctx.fillStyle = dotColor;
  ctx.fill();

  // Right outlined ring holding the mod code
  const ringCx = cardX + 216;
  const ringCy = cardY + cardH / 2;
  const ringR = 54;
  ctx.beginPath();
  ctx.arc(ringCx, ringCy, ringR, 0, Math.PI * 2);
  ctx.strokeStyle = ringColor;
  ctx.lineWidth = 6;
  ctx.stroke();

  // Centered expanded mod label inside ring
  const fontSize = mod.length >= 3 ? 34 : 42;
  ctx.font = `700 ${fontSize}px ArchivoExpanded-Bold, "Archivo Expanded", Arial, sans-serif`;
  ctx.fillStyle = textColor;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(mod, ringCx, ringCy + 2);

  // Decorative corner crosses (matching CDR Layer1014 / Photo 1)
  drawPixelPlus(ctx, cardX + 2, cardY + 2, 16, 9, plusColor);
  drawPixelCross(ctx, cardX + cardW - 2, cardY + cardH - 2, 16, 9, crossColor);

  return canvas.toBuffer("image/png");
}

function buildModeGlyphSvg(mode: "osu" | "taiko" | "catch" | "mania", color: string, size: number): string {
  // Normalized clean geometric osu! mode glyphs derived from akademi overlay (1).cdr
  if (mode === "osu") {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
      <circle cx="50" cy="50" r="41" fill="none" stroke="${color}" stroke-width="8"/>
      <circle cx="50" cy="50" r="24" fill="${color}"/>
    </svg>`;
  }
  if (mode === "taiko") {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
      <circle cx="50" cy="50" r="41" fill="none" stroke="${color}" stroke-width="8"/>
      <circle cx="50" cy="50" r="28" fill="none" stroke="${color}" stroke-width="6"/>
      <rect x="47" y="21" width="6" height="58" fill="${color}"/>
    </svg>`;
  }
  if (mode === "catch") {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
      <circle cx="50" cy="50" r="41" fill="none" stroke="${color}" stroke-width="8"/>
      <circle cx="62" cy="50" r="8" fill="${color}"/>
      <circle cx="43" cy="34" r="8" fill="${color}"/>
      <circle cx="43" cy="66" r="8" fill="${color}"/>
    </svg>`;
  }
  // mania
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
    <circle cx="50" cy="50" r="41" fill="none" stroke="${color}" stroke-width="8"/>
    <rect x="29" y="34" width="9" height="32" rx="4.5" fill="${color}"/>
    <rect x="45.5" y="20" width="9" height="60" rx="4.5" fill="${color}"/>
    <rect x="62" y="34" width="9" height="32" rx="4.5" fill="${color}"/>
  </svg>`;
}

async function buildModeBadges(): Promise<void> {
  const modes: Array<"osu" | "taiko" | "catch" | "mania"> = ["osu", "taiko", "catch", "mania"];
  for (const mode of modes) {
    // 1. Thumbnail mode box (122x102, 2x for 61x51) — Photo 1 left box under star rating
    {
      const W = 122;
      const H = 102;
      const canvas = createCanvas(W, H);
      const ctx = canvas.getContext("2d");

      // Outer black shadow/border
      ctx.fillStyle = "#000000";
      ctx.fillRect(10, 10, W - 10, H - 10);
      ctx.fillRect(0, 0, W - 10, H - 10);

      // Warm yellow inner box
      ctx.fillStyle = "#ffeda7";
      ctx.fillRect(5, 5, W - 20, H - 20);

      const glyphBuf = await sharp(Buffer.from(buildModeGlyphSvg(mode, "#03131c", 60)))
        .png()
        .toBuffer();
      const bgPng = canvas.toBuffer("image/png");
      const out = await sharp(bgPng)
        .composite([{ input: glyphBuf, left: Math.round((W - 10 - 60) / 2), top: Math.round((H - 10 - 60) / 2) }])
        .png()
        .toBuffer();
      await writeFile(path.join(akademiModesDir, `thumb_${mode}.png`), out);
    }

    // 2. HUD mode box (96x96, 2x for 48x48) — Photo 2 top-right of player name bar
    {
      const W = 96;
      const H = 96;
      const canvas = createCanvas(W, H);
      const ctx = canvas.getContext("2d");

      // Shadow square
      ctx.fillStyle = "#000000";
      ctx.fillRect(14, 24, 68, 68);
      // Yellow square
      ctx.fillStyle = "#ffe68a";
      ctx.fillRect(8, 18, 68, 68);
      // Top-right pixel + accents matching Layer1006 / Photo 2
      drawPixelPlus(ctx, 74, 16, 13, 7, "#ffe68a");
      drawPixelPlus(ctx, 70, 20, 13, 7, "#ffffff");

      const glyphBuf = await sharp(Buffer.from(buildModeGlyphSvg(mode, "#ffffff", 48)))
        .png()
        .toBuffer();
      const glyphShadowBuf = await sharp(Buffer.from(buildModeGlyphSvg(mode, "rgba(0,0,0,0.32)", 48)))
        .png()
        .toBuffer();
      const bgPng = canvas.toBuffer("image/png");
      const out = await sharp(bgPng)
        .composite([
          { input: glyphShadowBuf, left: 20, top: 30 },
          { input: glyphBuf, left: 18, top: 28 }
        ])
        .png()
        .toBuffer();
      await writeFile(path.join(akademiModesDir, `hud_${mode}.png`), out);
    }
  }
}

async function buildFcAndMissBadges(): Promise<void> {
  // 270x104 (2x for 135x52) matching Layer1032 / Layer1033
  const W = 270;
  const H = 104;

  // FC badge
  {
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext("2d");
    // Shadow
    ctx.fillStyle = "#000000";
    ctx.fillRect(10, 10, W - 10, H - 10);
    ctx.fillRect(0, 0, W - 10, H - 10);
    // Yellow inner gradient
    const g = ctx.createLinearGradient(5, 5, W - 15, H - 15);
    g.addColorStop(0, "#ffe68a");
    g.addColorStop(1, "#ffeda7");
    ctx.fillStyle = g;
    ctx.fillRect(5, 5, W - 20, H - 20);
    // Subtle left mint triangle/notch accent
    ctx.fillStyle = "#00c993";
    ctx.fillRect(5, 5, 16, H - 20);
    // Crisp bold FC text
    ctx.font = '800 58px ArchivoExpanded-ExtraBold, "Archivo Expanded", Arial, sans-serif';
    ctx.fillStyle = "#03131c";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("FC", (W - 10) / 2 + 8, (H - 10) / 2 + 4);
    await writeFile(path.join(akademiRoot, "fc_badge.png"), canvas.toBuffer("image/png"));
  }

  // Miss badge (crimson inner + bold notched X cutout on left, open right side for miss count)
  {
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext("2d");
    // Shadow + black frame
    ctx.fillStyle = "#000000";
    ctx.fillRect(10, 10, W - 10, H - 10);
    ctx.fillRect(0, 0, W - 10, H - 10);
    // Crimson fill
    ctx.fillStyle = "#e51f4e";
    ctx.fillRect(5, 5, W - 20, H - 20);
    // Left dark X cutout matching Photo 1
    ctx.save();
    ctx.translate(46, (H - 10) / 2);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = "#03131c";
    ctx.fillRect(-13, -38, 26, 76);
    ctx.fillRect(-38, -13, 76, 26);
    ctx.restore();
    // Subtle inner crimson X to echo notched graphic from Layer1033
    ctx.save();
    ctx.translate(46, (H - 10) / 2);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = "#e51f4e";
    ctx.fillRect(-5, -24, 10, 48);
    ctx.fillRect(-24, -5, 48, 10);
    ctx.restore();

    await writeFile(path.join(akademiRoot, "miss_badge.png"), canvas.toBuffer("image/png"));
  }
}

async function buildThumbnailFrames(thumbSvg: string, inkscape: string, tmpDir: string): Promise<void> {
  const W = 1280;
  const H = 720;
  const S = W / 1382.3997;

  // --- akademi_thumbnail_bg.png ---
  {
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext("2d");

    // 1. Subtle architectural grid matching Layer1002
    ctx.strokeStyle = "rgba(35, 41, 46, 0.34)";
    ctx.lineWidth = 1;
    const step = 98;
    for (let x = 64; x < W - 40; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 12);
      ctx.lineTo(x, H - 12);
      ctx.stroke();
    }
    for (let y = 76; y < H - 20; y += step) {
      ctx.beginPath();
      ctx.moveTo(12, y);
      ctx.lineTo(W - 12, y);
      ctx.stroke();
    }

    // 2. Outer mint -> yellow gradient border (transparent interior)
    const borderT = 13;
    const bGrad = ctx.createLinearGradient(0, 0, W, H);
    bGrad.addColorStop(0, "#00c993");
    bGrad.addColorStop(0.55, "#87e29a");
    bGrad.addColorStop(1, "#ffe68a");
    ctx.fillStyle = bGrad;
    ctx.fillRect(0, 0, W, borderT); // top
    ctx.fillRect(0, H - borderT, W, borderT); // bottom
    ctx.fillRect(0, 0, borderT, H); // left
    ctx.fillRect(W - borderT, 0, borderT, H); // right

    // 3. Player name dark bar (Layer1003)
    const nx = 266;
    const ny = 80;
    const nw = 475;
    const nh = 47;
    ctx.fillStyle = "rgba(0, 0, 0, 0.5)";
    ctx.fillRect(nx + 6, ny + 6, nw, nh);
    ctx.fillStyle = "#24292e";
    ctx.fillRect(nx, ny, nw, nh);
    // Subtle gold hairline under name bar left
    const ng = ctx.createLinearGradient(nx, 0, nx + nw, 0);
    ng.addColorStop(0, "rgba(255, 230, 138, 0.7)");
    ng.addColorStop(1, "rgba(255, 230, 138, 0)");
    ctx.fillStyle = ng;
    ctx.fillRect(nx, ny + nh, nw, 3);

    // 4. Star rating pill bg (Layer1008)
    const sx = 49;
    const sy = 289;
    const sw = 135;
    const sh = 52;
    ctx.fillStyle = "#000000";
    ctx.fillRect(sx + 5, sy + 5, sw, sh);
    ctx.fillRect(sx, sy, sw, sh);
    ctx.fillStyle = "#ffe68a";
    ctx.fillRect(sx + 3, sy + 3, sw - 6, sh - 6);
    // Crisp star burst on left of pill
    const starCx = sx + 22;
    const starCy = sy + sh / 2;
    ctx.save();
    ctx.translate(starCx, starCy);
    ctx.fillStyle = "#03131c";
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const a = (i * Math.PI) / 8 - Math.PI / 2;
      const r = i % 2 === 0 ? 17 : 7;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#ffe68a";
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const a = (i * Math.PI) / 8 - Math.PI / 2;
      const r = i % 2 === 0 ? 11 : 4;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // 5. Accuracy pill bg (Layer1030)
    const ax = 522;
    const ay = 289;
    const aw = 227;
    const ah = 52;
    ctx.fillStyle = "#000000";
    ctx.fillRect(ax + 5, ay + 5, aw, ah);
    ctx.fillRect(ax, ay, aw, ah);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(ax + 3, ay + 3, aw - 6, ah - 6);
    // Bold outlined % on left matching Photo 1
    ctx.font = '800 38px ArchivoExpanded-ExtraBold, "Archivo Expanded", Arial, sans-serif';
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#03131c";
    ctx.strokeText("%", ax + 6, ay + ah / 2 + 2);
    ctx.fillStyle = "#ffffff";
    ctx.fillText("%", ax + 6, ay + ah / 2 + 2);

    // 6. Artist / Title / Difficulty horizontal fading dark bars + gold bottom lines
    const drawMetadataBar = (bx: number, by: number, bw: number, bh: number, lineW: number): void => {
      const barGrad = ctx.createLinearGradient(bx, 0, bx + bw, 0);
      barGrad.addColorStop(0, "rgba(30, 35, 40, 0.88)");
      barGrad.addColorStop(0.55, "rgba(30, 35, 40, 0.52)");
      barGrad.addColorStop(1, "rgba(30, 35, 40, 0)");
      ctx.fillStyle = barGrad;
      ctx.fillRect(bx, by, bw, bh);

      const lineGrad = ctx.createLinearGradient(bx, 0, bx + lineW, 0);
      lineGrad.addColorStop(0, "rgba(255, 230, 138, 0.96)");
      lineGrad.addColorStop(0.65, "rgba(255, 230, 138, 0.48)");
      lineGrad.addColorStop(1, "rgba(255, 230, 138, 0)");
      ctx.fillStyle = lineGrad;
      ctx.fillRect(bx, by + bh, lineW, 6);
    };

    drawMetadataBar(49, 458, 560, 47, 500); // Artist (Layer1029)
    drawMetadataBar(49, 533, 1180, 47, 1140); // Title (Layer1028)
    drawMetadataBar(49, 609, 680, 47, 580); // Difficulty (Layer1031)

    await writeFile(path.join(framesDir, "akademi_thumbnail_bg.png"), canvas.toBuffer("image/png"));
  }

  // --- akademi_thumbnail_fg.png (Avatar frame + top-left double X emblem) ---
  {
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext("2d");

    // Outer avatar border (mint -> yellow gradient, transparent inner hole)
    const fx = 50;
    const fy = 55;
    const fw = 226;
    const fh = 217;
    const ix = 61;
    const iy = 66;
    const iw = 204;
    const ih = 195;

    ctx.save();
    // Draw outer frame minus inner hole using evenodd fill
    const fGrad = ctx.createLinearGradient(fx, fy, fx + fw, fy + fh);
    fGrad.addColorStop(0, "#00c993");
    fGrad.addColorStop(0.55, "#67dfa0");
    fGrad.addColorStop(1, "#ffe68a");
    ctx.beginPath();
    ctx.rect(fx, fy, fw, fh);
    ctx.rect(ix, iy, iw, ih);
    ctx.fillStyle = fGrad;
    ctx.fill("evenodd");

    // Crisp dark inner rim around avatar hole
    ctx.beginPath();
    ctx.rect(ix - 3, iy - 3, iw + 6, ih + 6);
    ctx.rect(ix, iy, iw, ih);
    ctx.fillStyle = "#24292e";
    ctx.fill("evenodd");
    ctx.restore();

    // Render exact top-left X paths from CDR SVG (Layer1004 path37 & path38)
    const xPath37 = extractPathD(thumbSvg, "path37");
    const xPath38 = extractPathD(thumbSvg, "path38");
    const xSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 1382.3997 777.5997">
      <path d="${xPath37}" fill="#00c993" fill-rule="evenodd"/>
      <path d="${xPath38}" fill="#24292e" fill-rule="evenodd"/>
    </svg>`;
    const xSvgPath = path.join(tmpDir, "thumb_x.svg");
    await writeFile(xSvgPath, xSvg, "utf8");
    const xPngPath = path.join(tmpDir, "thumb_x.png");
    execFileSync(inkscape, [xSvgPath, "--export-type=png", `--export-width=${W}`, `--export-filename=${xPngPath}`], {
      stdio: "ignore"
    });

    const out = await sharp(canvas.toBuffer("image/png"))
      .composite([{ input: await readFile(xPngPath), left: 0, top: 0 }])
      .png()
      .toBuffer();
    await writeFile(path.join(framesDir, "akademi_thumbnail_fg.png"), out);
  }
  void S;
}

async function buildHudFrames(overlaySvg: string, inkscape: string, tmpDir: string): Promise<void> {
  const W = 520;
  const H = 360;
  const S = 1920 / 1382.4; // 1.3888889

  // --- akademi_hud_bg.png ---
  {
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext("2d");

    // 1. Name bar (path13)
    const nx = 106.0825 * S;
    const ny = 21.9119 * S;
    const nw = 239.15 * S;
    const nh = 23.7136 * S;
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    ctx.fillRect(nx + 4, ny + 4, nw, nh);
    ctx.fillStyle = "#24292e";
    ctx.fillRect(nx, ny, nw, nh);
    // Yellow-to-transparent accent bar along bottom (path32)
    const ng = ctx.createLinearGradient(nx, 0, nx + nw, 0);
    ng.addColorStop(0, "#ffe68a");
    ng.addColorStop(0.6, "#88dd9b");
    ng.addColorStop(1, "rgba(0,201,147,0)");
    ctx.fillStyle = ng;
    ctx.fillRect(nx, ny + nh, nw, 4);

    // 2. Rank container outer black box (path16) + subtle mint border (matching Photo 2)
    const rx = 106.0825 * S;
    const ry = 58.5796 * S;
    const rw = 117.932 * S;
    const rh = 36.8365 * S;
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(rx + 2, ry + 2, rw, rh);
    ctx.fillStyle = "#000000";
    ctx.fillRect(rx, ry, rw, rh);

    // Global rank inner box (path21)
    const gx = 109.3208 * S;
    const gy = 61.818 * S;
    const gw = 111.4554 * S;
    const gh = 13.5606 * S;
    ctx.fillStyle = "#24292e";
    ctx.fillRect(gx, gy, gw, gh);
    // Mint accent line right under global rank box (matching Photo 2)
    ctx.strokeStyle = "#00c993";
    ctx.lineWidth = 2;
    ctx.strokeRect(gx, gy, gw, gh);

    // Country flag box bg (path22) + Country rank box (path19)
    const fx = 109.3208 * S;
    const fy = 78.6169 * S;
    const fw = 33.4123 * S;
    const fh = 13.5605 * S;
    ctx.fillStyle = "#24292e";
    ctx.fillRect(fx, fy, fw, fh);

    const cx = 145.9713 * S;
    const cy = 78.6169 * S;
    const cw = 74.8049 * S;
    const ch = 13.5606 * S;
    ctx.fillStyle = "#24292e";
    ctx.fillRect(cx, cy, cw, ch);
    // Mint right/bottom frame border around country rank matching Photo 2
    ctx.strokeStyle = "#00c993";
    ctx.lineWidth = 2;
    ctx.strokeRect(fx - 1, fy - 1, cx + cw - fx + 2, ch + 2);

    // 3. Star rating pill (path40)
    const sx = 236.9688 * S;
    const sy = 58.5796 * S;
    const sw = 47.6915 * S;
    const sh = 18.2759 * S;
    ctx.fillStyle = "rgba(0,0,0,0.65)";
    ctx.fillRect(sx + 2, sy + 2, sw, sh);
    ctx.fillStyle = "#24292e";
    ctx.fillRect(sx - 1, sy - 1, sw + 2, sh + 2);
    ctx.fillStyle = "#ffe68a";
    ctx.fillRect(sx + 1, sy + 1, sw - 2, sh - 2);
    // Star burst left of pill
    ctx.save();
    ctx.translate(sx + 10, sy + sh / 2);
    ctx.fillStyle = "#03131c";
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const a = (i * Math.PI) / 8 - Math.PI / 2;
      const r = i % 2 === 0 ? 10 : 4;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#ffe68a";
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const a = (i * Math.PI) / 8 - Math.PI / 2;
      const r = i % 2 === 0 ? 6 : 2.5;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // 4. Hit-counter frame at bottom (path47 scaled from SVG, crisp white outline + notched X)
    const p47 = extractPathD(overlaySvg, "path47");
    const hitSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W / S} ${H / S}">
      <path d="${p47}" fill="#000000" fill-opacity="0.22" fill-rule="evenodd" stroke="none"/>
      <path d="${p47}" fill="none" stroke="#ffffff" stroke-width="1.35" stroke-linejoin="miter"/>
    </svg>`;
    const hitSvgPath = path.join(tmpDir, "hud_hit.svg");
    await writeFile(hitSvgPath, hitSvg, "utf8");
    const hitPngPath = path.join(tmpDir, "hud_hit.png");
    execFileSync(inkscape, [hitSvgPath, "--export-type=png", `--export-width=${W}`, `--export-filename=${hitPngPath}`], {
      stdio: "ignore"
    });

    const out = await sharp(canvas.toBuffer("image/png"))
      .composite([{ input: await readFile(hitPngPath), left: 0, top: 0 }])
      .png()
      .toBuffer();
    await writeFile(path.join(framesDir, "akademi_hud_bg.png"), out);
  }

  // --- akademi_hud_fg.png (Avatar gradient border + top-left double X) ---
  {
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext("2d");

    const fx = 10;
    const fy = 10;
    const fw = 148;
    const fh = 142;
    const ix = 18;
    const iy = 18;
    const iw = 132;
    const ih = 127;

    // Mint -> yellow gradient outer frame with transparent inner hole
    const fGrad = ctx.createLinearGradient(fx, fy, fx + fw, fy + fh);
    fGrad.addColorStop(0, "#00c993");
    fGrad.addColorStop(0.55, "#67dfa0");
    fGrad.addColorStop(1, "#ffe68a");
    ctx.beginPath();
    ctx.rect(fx, fy, fw, fh);
    ctx.rect(ix, iy, iw, ih);
    ctx.fillStyle = fGrad;
    ctx.fill("evenodd");

    // Dark inner rim
    ctx.beginPath();
    ctx.rect(ix - 2, iy - 2, iw + 4, ih + 4);
    ctx.rect(ix, iy, iw, ih);
    ctx.fillStyle = "#24292e";
    ctx.fill("evenodd");

    // Exact double X from Layer1011
    const p37 = extractPathD(overlaySvg, "path37");
    const p38 = extractPathD(overlaySvg, "path38");
    const xSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W / S} ${H / S}">
      <path d="${p37}" fill="#00c993" fill-rule="evenodd"/>
      <path d="${p38}" fill="#24292e" fill-rule="evenodd"/>
    </svg>`;
    const xSvgPath = path.join(tmpDir, "hud_x.svg");
    await writeFile(xSvgPath, xSvg, "utf8");
    const xPngPath = path.join(tmpDir, "hud_x.png");
    execFileSync(inkscape, [xSvgPath, "--export-type=png", `--export-width=${W}`, `--export-filename=${xPngPath}`], {
      stdio: "ignore"
    });

    const out = await sharp(canvas.toBuffer("image/png"))
      .composite([{ input: await readFile(xPngPath), left: 0, top: 0 }])
      .png()
      .toBuffer();
    await writeFile(path.join(framesDir, "akademi_hud_fg.png"), out);
  }
}

async function main(): Promise<void> {
  if (!existsSync(THUMB_CDR)) throw new Error(`Missing CDR: ${THUMB_CDR}`);
  if (!existsSync(OVERLAY_CDR)) throw new Error(`Missing CDR: ${OVERLAY_CDR}`);
  const inkscape = findInkscape();
  registerFonts();

  await mkdir(akademiGradesDir, { recursive: true });
  await mkdir(akademiModsDir, { recursive: true });
  await mkdir(akademiModesDir, { recursive: true });
  await mkdir(framesDir, { recursive: true });

  const tmpDir = path.join(os.tmpdir(), "osu-akademi-build");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(tmpDir, { recursive: true });

  try {
    console.log("[1/5] Exporting CDR files to SVG via Inkscape...");
    const thumbSvgPath = path.join(tmpDir, "akademi_thumbnail.svg");
    const overlaySvgPath = path.join(tmpDir, "akademi_overlay.svg");
    execFileSync(inkscape, [THUMB_CDR, "--export-type=svg", `--export-filename=${thumbSvgPath}`], {
      stdio: "ignore"
    });
    execFileSync(inkscape, [OVERLAY_CDR, "--export-type=svg", `--export-filename=${overlaySvgPath}`], {
      stdio: "ignore"
    });
    const thumbSvg = await readFile(thumbSvgPath, "utf8");
    const overlaySvg = await readFile(overlaySvgPath, "utf8");

    console.log("[2/5] Extracting & floodfill-cleaning 8 Akademi grade emblems...");
    const images = extractSvgImages(thumbSvg);
    const gradeMap: Record<string, string> = {
      image44: "D",
      image46: "C",
      image47: "B",
      image48: "A",
      image49: "S",
      image50: "SS",
      image51: "SH",
      image52: "SSH"
    };
    for (const [imgId, grade] of Object.entries(gradeMap)) {
      const rawBuf = images.get(imgId);
      if (!rawBuf) throw new Error(`Missing embedded image ${imgId} for grade ${grade}`);
      const isBmp = rawBuf.length > 2 && rawBuf[0] === 0x42 && rawBuf[1] === 0x4d;
      const decodedBuf = isBmp ? decodeImageToPngViaPillow(rawBuf, tmpDir, imgId) : rawBuf;
      const cleanPng = await removeExteriorWhite(decodedBuf);
      const outPath = path.join(akademiGradesDir, `${grade}.png`);
      await writeFile(outPath, cleanPng);
      const meta = await sharp(cleanPng).metadata();
      const corner = await sharp(cleanPng)
        .extract({ left: 0, top: 0, width: 1, height: 1 })
        .raw()
        .toBuffer();
      if (!meta.hasAlpha || corner[3] !== 0) {
        throw new Error(`Grade ${grade} transparency check failed: hasAlpha=${meta.hasAlpha}, alpha(0,0)=${corner[3]}`);
      }
      console.log(`  grade ${grade}: ${meta.width}x${meta.height}, alpha(0,0)=${corner[3]}`);
    }

    console.log("[3/5] Generating 36 Akademi mod badges...");
    for (const mod of MOD_LIST) {
      await writeFile(path.join(akademiModsDir, `${mod}.png`), buildAkademiModPng(mod));
    }

    console.log("[4/5] Generating Akademi mode icons & FC/Miss badges...");
    await buildModeBadges();
    await buildFcAndMissBadges();

    console.log("[5/5] Building Akademi thumbnail & HUD frames...");
    await buildThumbnailFrames(thumbSvg, inkscape, tmpDir);
    await buildHudFrames(overlaySvg, inkscape, tmpDir);

    void extractLayerPaths;
    console.log("Akademi assets built successfully.");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
