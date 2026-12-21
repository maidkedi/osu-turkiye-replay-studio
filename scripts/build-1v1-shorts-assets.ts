import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const CDR_PATH =
  process.argv[2] ?? "C:\\Users\\Egemen\\Desktop\\Overlays and Thumbails\\1v1 overlay shorts.cdr";
const INKSCAPE_COM = "C:\\Program Files\\Inkscape\\bin\\inkscape.com";
const OUT_DIR = path.join(REPO_ROOT, "assets", "versus");
const TMP_DIR = path.join(os.tmpdir(), "osu-shorts-asset-build");

const SVG_WIDTH = 777.6;
const SVG_HEIGHT = 1382.4;
const OUT_W = 1080;
const OUT_H = 1920;
const SCALE = OUT_W / SVG_WIDTH; // 1.3888889

const CRIMSON = "#e41b42";
const CRIMSON_DEEP = "#e30d40";
const CHARCOAL = "#1e2328";
const CHARCOAL_SOFT = "#23292e";
const CREAM = "#e9e4da";

type Rect = { x: number; y: number; w: number; h: number };

const CUTOUT_TOP: Rect = { x: 20, y: 150, w: 1040, h: 780 };
const CUTOUT_BOTTOM: Rect = { x: 20, y: 950, w: 1040, h: 780 };
const RADIUS_TL = 18.6;
const RADIUS_OTHER = 6.6;

function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

/** Rounded rect path with independent corner radii (TL, TR, BR, BL). */
function roundedRectPath(
  x: number,
  y: number,
  w: number,
  h: number,
  rTL: number,
  rTR: number,
  rBR: number,
  rBL: number
): string {
  const x2 = x + w;
  const y2 = y + h;
  return [
    `M${(x + rTL).toFixed(3)},${y.toFixed(3)}`,
    `L${(x2 - rTR).toFixed(3)},${y.toFixed(3)}`,
    `A${rTR.toFixed(3)},${rTR.toFixed(3)} 0 0 1 ${x2.toFixed(3)},${(y + rTR).toFixed(3)}`,
    `L${x2.toFixed(3)},${(y2 - rBR).toFixed(3)}`,
    `A${rBR.toFixed(3)},${rBR.toFixed(3)} 0 0 1 ${(x2 - rBR).toFixed(3)},${y2.toFixed(3)}`,
    `L${(x + rBL).toFixed(3)},${y2.toFixed(3)}`,
    `A${rBL.toFixed(3)},${rBL.toFixed(3)} 0 0 1 ${x.toFixed(3)},${(y2 - rBL).toFixed(3)}`,
    `L${x.toFixed(3)},${(y + rTL).toFixed(3)}`,
    `A${rTL.toFixed(3)},${rTL.toFixed(3)} 0 0 1 ${(x + rTL).toFixed(3)},${y.toFixed(3)}`,
    "Z"
  ].join(" ");
}

function cutoutPath(rect: Rect): string {
  return roundedRectPath(rect.x, rect.y, rect.w, rect.h, RADIUS_TL, RADIUS_OTHER, RADIUS_OTHER, RADIUS_OTHER);
}

function cutoutsDoc(ringColor: string | null, strokeWidth = 1): string {
  const top = cutoutPath(CUTOUT_TOP);
  const bottom = cutoutPath(CUTOUT_BOTTOM);
  const rings =
    ringColor === null
      ? ""
      : `<path d="${top}" fill="none" stroke="${ringColor}" stroke-width="${strokeWidth}"/>
       <path d="${bottom}" fill="none" stroke="${ringColor}" stroke-width="${strokeWidth}"/>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${OUT_W}" height="${OUT_H}" viewBox="0 0 ${OUT_W} ${OUT_H}">
  ${rings}
</svg>`;
}

function renderSvgToPng(svgContent: string, outPath: string, width: number, height: number): void {
  const tmpSvg = path.join(TMP_DIR, `tmp_${path.basename(outPath, ".png")}_${width}x${height}.svg`);
  writeFileSync(tmpSvg, svgContent, "utf8");
  execFileSync(
    INKSCAPE_COM,
    [
      "--export-type=png",
      `--export-width=${width}`,
      `--export-height=${height}`,
      `--export-area-page`,
      `--export-filename=${outPath}`,
      tmpSvg
    ],
    { stdio: "pipe" }
  );
}

function stripPathsById(svg: string, idsToStrip: Set<string>): string {
  return svg.replace(/<path\b[\s\S]*?\/>/g, (full) => {
    const idMatch = full.match(/\bid="([^"]+)"/);
    return idMatch && idsToStrip.has(idMatch[1]!) ? "" : full;
  });
}

function recolorPath(
  svg: string,
  id: string,
  fill: string,
  fillOpacity?: number
): string {
  return svg.replace(/<path\b[\s\S]*?\/>/g, (pathTag) => {
    const idMatch = pathTag.match(/\bid="([^"]+)"/);
    if (!idMatch || idMatch[1] !== id) return pathTag;
    let out = pathTag.replace(/fill:\s*#[0-9a-fA-F]{3,8}/g, `fill: ${fill}`);
    if (fillOpacity !== undefined) {
      if (/fill-opacity:\s*[\d.]+/.test(out)) {
        out = out.replace(/fill-opacity:\s*[\d.]+/g, `fill-opacity: ${fillOpacity.toFixed(4)}`);
      } else {
        out = out.replace(/style="/, `style="fill-opacity: ${fillOpacity.toFixed(4)}; `);
      }
    }
    return out;
  });
}

async function buildBgDefault(): Promise<void> {
  const top = cutoutPath(CUTOUT_TOP);
  const bottom = cutoutPath(CUTOUT_BOTTOM);

  const bgSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${OUT_W}" height="${OUT_H}" viewBox="0 0 ${OUT_W} ${OUT_H}">
  <defs>
    <linearGradient id="shortsBase" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${CHARCOAL}"/>
      <stop offset="45%" stop-color="${CHARCOAL_SOFT}"/>
      <stop offset="100%" stop-color="${CHARCOAL}"/>
    </linearGradient>
    <radialGradient id="shortsGlowTL" cx="0" cy="0" r="820" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${CRIMSON}" stop-opacity="0.72"/>
      <stop offset="45%" stop-color="${CRIMSON}" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="${CRIMSON}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="shortsGlowBR" cx="${OUT_W}" cy="${OUT_H}" r="880" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${CRIMSON}" stop-opacity="0.68"/>
      <stop offset="45%" stop-color="${CRIMSON}" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="${CRIMSON}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <path d="M0,0 L${OUT_W},0 L${OUT_W},${OUT_H} L0,${OUT_H} Z
           ${top}
           ${bottom}"
        fill-rule="evenodd" fill="url(#shortsBase)"/>
  <path d="M0,0 L${OUT_W},0 L${OUT_W},${OUT_H} L0,${OUT_H} Z
           ${top}
           ${bottom}"
        fill-rule="evenodd" fill="url(#shortsGlowTL)"/>
  <path d="M0,0 L${OUT_W},0 L${OUT_W},${OUT_H} L0,${OUT_H} Z
           ${top}
           ${bottom}"
        fill-rule="evenodd" fill="url(#shortsGlowBR)"/>
  <path d="${top}" fill="none" stroke="${CRIMSON}" stroke-opacity="0.55" stroke-width="2"/>
  <path d="${bottom}" fill="none" stroke="${CRIMSON}" stroke-opacity="0.55" stroke-width="2"/>
</svg>`;

  const outPath = path.join(OUT_DIR, "shorts_bg_osutr_default.png");
  renderSvgToPng(bgSvg, outPath, OUT_W, OUT_H);
  console.log(`WROTE ${path.basename(outPath)} (${OUT_W}x${OUT_H})`);
}

async function buildBgDarkMinimal(): Promise<void> {
  const top = cutoutPath(CUTOUT_TOP);
  const bottom = cutoutPath(CUTOUT_BOTTOM);

  const frameSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${OUT_W}" height="${OUT_H}" viewBox="0 0 ${OUT_W} ${OUT_H}">
  <path d="M0,0 L${OUT_W},0 L${OUT_W},${OUT_H} L0,${OUT_H} Z
           ${top}
           ${bottom}" fill-rule="evenodd" fill="#161a1f"/>
</svg>`;
  const framePath = path.join(TMP_DIR, "shorts_bg_dark_minimal_base.png");
  renderSvgToPng(frameSvg, framePath, OUT_W, OUT_H);

  const ringBuf = await sharp(Buffer.from(cutoutsDoc("#262b33", 1))).png().toBuffer();

  const outPath = path.join(OUT_DIR, "shorts_bg_dark_minimal.png");
  await sharp(framePath)
    .ensureAlpha()
    .composite([{ input: ringBuf, blend: "over" }])
    .png()
    .toFile(outPath);
  console.log(`WROTE ${path.basename(outPath)} (${OUT_W}x${OUT_H})`);
}

function buildOverlayForeground(rawSvg: string): void {
  let fg = rawSvg;

  // Background frame + gradient/stroke artifacts are provided by the dedicated bg layers.
  fg = stripPathsById(fg, new Set(["path1", "path2", "path3"]));

  // Drop all sample text (Seiioh, labels, etc.)
  fg = fg.replace(/<text\b[\s\S]*?<\/text>/g, "");

  // PP / hitcounter pills over the gameplay slots (subtle tint so danser PP/HitCounter text stays crisp and bright).
  fg = recolorPath(fg, "path33", CHARCOAL_SOFT, 0.24);
  fg = recolorPath(fg, "path35", CHARCOAL_SOFT, 0.24);

  // Strip solid avatar/flag fills and unused duplicate outlines so avatars & flags show through hollow bezels.
  fg = stripPathsById(
    fg,
    new Set([
      "path12", "path13", "path14", "path15", "path16",
      "path18", "path19", "path20",
      "path23", "path24", "path25", "path26", "path27",
      "path29", "path30", "path31",
      "path34", "path36"
    ])
  );

  // P2 name bar: cream -> dark charcoal so it matches the broadcast reference.
  fg = recolorPath(fg, "path17", CREAM, 1.0);
  fg = recolorPath(fg, "path21", CREAM, 1.0);
  fg = recolorPath(fg, "path28", CRIMSON_DEEP, 1.0);
  fg = recolorPath(fg, "path32", CRIMSON_DEEP, 1.0);

  // Also ensure path11 (P1 name bar) stays cream and path22 (P2 name bar) is dark charcoal.
  fg = recolorPath(fg, "path11", CREAM, 1.0);
  fg = recolorPath(fg, "path22", CHARCOAL_SOFT, 1.0);

  const outPath = path.join(OUT_DIR, "shorts_overlay_fg.png");
  renderSvgToPng(fg, outPath, OUT_W, OUT_H);
  console.log(`WROTE ${path.basename(outPath)} (${OUT_W}x${OUT_H})`);
}

async function verifyOutputs(): Promise<void> {
  const files = [
    "shorts_bg_osutr_default.png",
    "shorts_bg_dark_minimal.png",
    "shorts_overlay_fg.png"
  ];
  for (const name of files) {
    const full = path.join(OUT_DIR, name);
    const meta = await sharp(full).metadata();
    if (meta.width !== OUT_W || meta.height !== OUT_H || !meta.hasAlpha) {
      throw new Error(`Invalid output ${name}: ${meta.width}x${meta.height}, hasAlpha=${meta.hasAlpha}`);
    }
    for (const [px, py] of [
      [540, 540],
      [540, 1340]
    ] as const) {
      const sample = await sharp(full).extract({ left: px, top: py, width: 1, height: 1 }).raw().toBuffer();
      if (sample[3] !== 0) {
        throw new Error(`${name} pixel (${px},${py}) not transparent: alpha=${sample[3]}`);
      }
    }
    console.log(`VERIFIED ${name}: ${meta.width}x${meta.height}, hasAlpha=${meta.hasAlpha}, cutouts alpha=0`);
  }
}

async function main(): Promise<void> {
  if (!existsSync(CDR_PATH)) {
    throw new Error(`CDR file not found: ${CDR_PATH}`);
  }
  ensureDir(OUT_DIR);
  rmSync(TMP_DIR, { recursive: true, force: true });
  ensureDir(TMP_DIR);

  try {
    const svgPath = path.join(TMP_DIR, "shorts.svg");
    console.log(`Exporting ${CDR_PATH} -> SVG...`);
    execFileSync(INKSCAPE_COM, [CDR_PATH, "--export-type=svg", `--export-filename=${svgPath}`], {
      stdio: "pipe"
    });
    const rawSvg = readFileSync(svgPath, "utf8");
    void SCALE;

    await buildBgDefault();
    await buildBgDarkMinimal();
    buildOverlayForeground(rawSvg);
    await verifyOutputs();
    console.log("1v1 Shorts assets built successfully.");
  } finally {
    rmSync(TMP_DIR, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
