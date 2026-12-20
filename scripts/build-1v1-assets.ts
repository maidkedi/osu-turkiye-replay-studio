import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const CDR_PATH = process.argv[2] ?? "C:\\Users\\Egemen\\Downloads\\1v1 overlay.cdr";
const INKSCAPE_COM = "C:\\Program Files\\Inkscape\\bin\\inkscape.com";
const OUT_DIR = path.join(REPO_ROOT, "assets", "versus");
const TMP_DIR = path.join(os.tmpdir(), "osu-1v1-asset-build");

const SVG_WIDTH = 1382.4;
const SVG_HEIGHT = 777.6;
const OUT_W = 2560;
const OUT_H = 1440;
const SCALE = OUT_W / SVG_WIDTH; // 1.85185185

function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

function stripGroupsById(svg: string, idsToStrip: Set<string>): string {
  // Tokenize <g ...> and </g> to remove entire subtrees accurately regardless of nesting.
  const tokenRe = /<(\/?)g\b([^>]*?)(\/?)>/g;
  const spans: Array<[number, number]> = [];
  let skipDepth = 0;
  let skipStart = -1;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(svg)) !== null) {
    const [full, closing, attrs, selfClose] = m;
    const isSelf = selfClose === "/";
    const isClose = closing === "/";
    const id = (attrs.match(/\bid="([^"]+)"/) || [])[1] ?? "";

    if (skipDepth > 0) {
      if (isClose) {
        skipDepth -= 1;
        if (skipDepth === 0) {
          spans.push([skipStart, m.index + full.length]);
          skipStart = -1;
        }
      } else if (!isSelf) {
        skipDepth += 1;
      }
      continue;
    }

    if (!isClose && idsToStrip.has(id)) {
      if (isSelf) {
        spans.push([m.index, m.index + full.length]);
      } else {
        skipStart = m.index;
        skipDepth = 1;
      }
    }
  }

  let out = "";
  let cursor = 0;
  for (const [start, end] of spans) {
    out += svg.slice(cursor, start);
    cursor = end;
  }
  out += svg.slice(cursor);
  return out;
}

function stripPathsById(svg: string, idsToStrip: Set<string>): string {
  return svg.replace(/<path\b[^>]*\bid="([^"]+)"[^>]*\/>/g, (full, id: string) =>
    idsToStrip.has(id) ? "" : full
  );
}

function extractPathD(svg: string, id: string): string {
  const re = new RegExp(`<path\\b[^>]*\\bid="${id}"[^>]*/>`);
  const m = svg.match(re);
  if (!m) {
    throw new Error(`Path ${id} not found in 1v1.svg`);
  }
  const d = (m[0].match(/\bd="([^"]+)"/) || [])[1];
  if (!d) {
    throw new Error(`Path ${id} has no d attribute`);
  }
  return d.trim();
}

function extractSubtreeById(svg: string, targetId: string): string {
  const tokenRe = /<(\/?)g\b([^>]*?)(\/?)>/g;
  let m: RegExpExecArray | null;
  let depth = 0;
  let start = -1;

  while ((m = tokenRe.exec(svg)) !== null) {
    const [full, closing, attrs, selfClose] = m;
    const isClose = closing === "/";
    const isSelf = selfClose === "/";
    const id = (attrs.match(/\bid="([^"]+)"/) || [])[1] ?? "";

    if (depth > 0) {
      if (isClose) {
        depth -= 1;
        if (depth === 0) {
          return svg.slice(start, m.index + full.length);
        }
      } else if (!isSelf) {
        depth += 1;
      }
      continue;
    }

    if (!isClose && id === targetId) {
      if (isSelf) return full;
      start = m.index;
      depth = 1;
    }
  }
  throw new Error(`Group ${targetId} not found in 1v1.svg`);
}

function cleanInvisiblePaths(svg: string): string {
  return svg.replace(/<path\b([^>]*)\/>/g, (full, attrs: string) => {
    if (/fill-opacity:\s*0\.0+/.test(attrs)) {
      return "";
    }
    return full;
  });
}

function computeSvgPathBounds(d: string): { minX: number; minY: number; maxX: number; maxY: number } {
  const nums = (d.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const x = nums[i];
    const y = nums[i + 1];
    if (Number.isFinite(x) && Number.isFinite(y)) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  return { minX, minY, maxX, maxY };
}

function renderSvgToPng(svgContent: string, outPath: string, width: number, height: number): void {
  const tmpSvg = path.join(TMP_DIR, `tmp_${path.basename(outPath, ".png")}.svg`);
  writeFileSync(tmpSvg, svgContent, "utf8");
  execFileSync(
    INKSCAPE_COM,
    [
      "--export-type=png",
      `--export-width=${width}`,
      `--export-height=${height}`,
      `--export-filename=${outPath}`,
      tmpSvg
    ],
    { stdio: "pipe" }
  );
}

function computeShiftX(rawSvg: string, leftId: string, rightId: string): number {
  const lb = computeSvgPathBounds(extractPathD(rawSvg, leftId));
  const rb = computeSvgPathBounds(extractPathD(rawSvg, rightId));
  const leftMid = (lb.minX + lb.maxX) / 2;
  const rightMid = (rb.minX + rb.maxX) / 2;
  const targetRightMid = SVG_WIDTH - leftMid;
  return targetRightMid - rightMid;
}

function addTranslateXToPath(svg: string, id: string, dxSvg: number): string {
  if (Math.abs(dxSvg) < 0.001) return svg;
  const re = new RegExp(`<path\\b([^>]*\\bid="${id}"[^>]*)\\/>`);
  return svg.replace(re, (_full, attrs: string) => {
    const clean = attrs.replace(/\s+transform="[^"]*"/, "");
    return `<path${clean} transform="translate(${dxSvg.toFixed(4)}, 0)"/>`;
  });
}

function exportModeIconGroup(
  rawSvg: string,
  groupId: string,
  outName: string,
  dxSvg = 0
): void {
  const rawGroup = extractSubtreeById(rawSvg, groupId);
  const cleaned = cleanInvisiblePaths(rawGroup);
  const svgDoc = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${OUT_W}" height="${OUT_H}" viewBox="0 0 ${SVG_WIDTH} ${SVG_HEIGHT}">
  <g transform="translate(${dxSvg.toFixed(4)}, 0)">
    ${cleaned}
  </g>
</svg>`;
  const outPath = path.join(OUT_DIR, `${outName}.png`);
  renderSvgToPng(svgDoc, outPath, OUT_W, OUT_H);
  console.log(`WROTE ${outName}.png (${OUT_W}x${OUT_H})`);
}

async function buildOverlayForeground(rawSvg: string): Promise<{
  dxRightAvatar: number;
  dxRightFlag: number;
  dxRightName: number;
  dxRightCountry: number;
  dxRightGlobal: number;
  dxRightDate: number;
  dxRightMode: number;
}> {
  // Capture exact vector paths for sleek outer bezels before stripping interior fills.
  const dLeftAvatar = extractPathD(rawSvg, "path16");
  const dRightAvatar = extractPathD(rawSvg, "path67");
  const dLeftFlag = extractPathD(rawSvg, "path9");
  const dRightFlag = extractPathD(rawSvg, "path60");
  const dBeatmapCard = extractPathD(rawSvg, "path36");
  const dLeftVideoOuter = extractPathD(rawSvg, "path123");
  const dRightVideoOuter = extractPathD(rawSvg, "path124");
  const dLogoCard = extractPathD(rawSvg, "path39");

  // Compute exact horizontal shifts (in SVG units) so every right-side header element
  // mirrors its left-side counterpart perfectly about SVG_WIDTH / 2 (960.0px at 1080p)
  // while keeping the consistent '/' osu!TR slant direction intact.
  const dxRightAvatar = computeShiftX(rawSvg, "path16", "path67");
  const dxRightFlag = computeShiftX(rawSvg, "path9", "path60");
  const dxRightName = computeShiftX(rawSvg, "path3", "path54");
  const dxRightCountry = computeShiftX(rawSvg, "path5", "path56");
  const dxRightGlobal = computeShiftX(rawSvg, "path12", "path63");
  const dxRightDate = computeShiftX(rawSvg, "path189", "path184");
  const dxRightMode = computeShiftX(rawSvg, "path19", "path70");

  // Export mode-specific icons separately before stripping all 12 groups from foreground
  exportModeIconGroup(rawSvg, "Layer1013", "mode_left_osu", 0);
  exportModeIconGroup(rawSvg, "Layer1015", "mode_left_taiko", 0);
  exportModeIconGroup(rawSvg, "Layer1017", "mode_left_mania", 0);
  exportModeIconGroup(rawSvg, "Layer1018", "mode_left_catch", 0);

  exportModeIconGroup(rawSvg, "Layer1044", "mode_right_osu", dxRightMode);
  exportModeIconGroup(rawSvg, "Layer1046", "mode_right_taiko", dxRightMode);
  exportModeIconGroup(rawSvg, "Layer1048", "mode_right_mania", dxRightMode);
  exportModeIconGroup(rawSvg, "Layer1049", "mode_right_catch", dxRightMode);

  exportModeIconGroup(rawSvg, "Layer1056", "mode_map_osu", 0);
  exportModeIconGroup(rawSvg, "Layer1058", "mode_map_taiko", 0);
  exportModeIconGroup(rawSvg, "Layer1060", "mode_map_mania", 0);
  exportModeIconGroup(rawSvg, "Layer1061", "mode_map_catch", 0);

  let fgSvg = rawSvg;
  // Remove all <text>...</text> elements
  fgSvg = fgSvg.replace(/<text\b[\s\S]*?<\/text>/g, "");

  // Remove hidden 7K/mania pills, peripheral badges, and ALL gamemode icons (exported separately above)
  fgSvg = stripGroupsById(
    fgSvg,
    new Set([
      "Layer1114",
      "Layer1115",
      "Layer1116",
      "Layer1117",
      "Layer1118",
      "Layer1119",
      "Layer1120",
      "Layer1078",
      "Layer1080",
      "Layer1082",
      "Layer1084",
      "Layer1086",
      "Layer1088",
      // All Player 1 mode icons
      "Layer1013",
      "Layer1015",
      "Layer1017",
      "Layer1018",
      // All Player 2 mode icons
      "Layer1044",
      "Layer1046",
      "Layer1048",
      "Layer1049",
      // All Beatmap card mode icons
      "Layer1056",
      "Layer1058",
      "Layer1060",
      "Layer1061",
      // Redraw clean osu!TR logo separately inside tilted card
      "Layer1024"
    ])
  );

  // Strip full-frame BG, duplicate backing shapes, hidden 7K pills, and solid interior fills where dynamic media sits
  fgSvg = stripPathsById(
    fgSvg,
    new Set([
      "path1",
      "path2",
      "path193",
      "path194",
      "path195",
      "path196",
      "path197",
      "path198",
      "path199",
      "path200",
      // Left avatar backing/solid fills
      "path13",
      "path14",
      "path15",
      "path16",
      "path17",
      // Right avatar backing/solid fills
      "path64",
      "path65",
      "path66",
      "path67",
      "path68",
      // Left flag backing/solid fills
      "path7",
      "path8",
      "path9",
      "path10",
      // Right flag backing/solid fills
      "path58",
      "path59",
      "path60",
      "path61",
      // Bottom-left beatmap card backing/solid fills
      "path33",
      "path34",
      "path35",
      "path36",
      "path37",
      // Bottom-right card shadow/logo path (redrawn cleanly)
      "path38",
      "path39",
      // Outer invisible video boxes
      "path123",
      "path124",
      "path165"
    ])
  );

  // Clean libcdr fill-opacity:0.0000 shadow artifacts
  fgSvg = cleanInvisiblePaths(fgSvg);

  // Apply exact horizontal mirror shifts to right-side player header bars & pills
  fgSvg = addTranslateXToPath(fgSvg, "path54", dxRightName);
  fgSvg = addTranslateXToPath(fgSvg, "path56", dxRightCountry);
  fgSvg = addTranslateXToPath(fgSvg, "path63", dxRightGlobal);
  fgSvg = addTranslateXToPath(fgSvg, "path184", dxRightDate);

  // Inject crisp bezels, subtle vector offset shadows, and matching outer video frame rims
  // (avoid feDropShadow filters because Inkscape 1.4.4 drops groups using feDropShadow).
  const bezelUnderlay = `
  <defs>
    <linearGradient id="avatarLeftBevel" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#e9e4da"/>
      <stop offset="45%" stop-color="#e41b42"/>
      <stop offset="100%" stop-color="#c40c36"/>
    </linearGradient>
    <linearGradient id="avatarRightBevel" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#e41b42"/>
      <stop offset="45%" stop-color="#3c444d"/>
      <stop offset="100%" stop-color="#1d2227"/>
    </linearGradient>
    <linearGradient id="beatmapCardBevel" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#e9e4da"/>
      <stop offset="50%" stop-color="#e9e4da"/>
      <stop offset="100%" stop-color="#e41b42"/>
    </linearGradient>
  </defs>
  <g id="customVideoFrames">
    <path d="${dLeftVideoOuter}" transform="translate(0, 3)" fill="#000000" fill-opacity="0.32" fill-rule="evenodd"/>
    <path d="${dRightVideoOuter}" transform="translate(0, 3)" fill="#000000" fill-opacity="0.32" fill-rule="evenodd"/>
    <path d="${dLeftVideoOuter}" fill="#23292e" stroke="#3c444c" stroke-width="1.2" fill-rule="evenodd"/>
    <path d="${dRightVideoOuter}" fill="#23292e" stroke="#3c444c" stroke-width="1.2" fill-rule="evenodd"/>
  </g>
  <g id="customLogoCard">
    <path d="${dLogoCard}" transform="translate(0, 3)" fill="#000000" fill-opacity="0.32" fill-rule="evenodd"/>
    <path d="${dLogoCard}" fill="#23292e" fill-rule="evenodd"/>
  </g>
  <g id="customBeatmapBezel">
    <path d="${dBeatmapCard}" fill="none" stroke="url(#beatmapCardBevel)" stroke-width="3.4" stroke-linejoin="round"/>
  </g>`;

  // Insert video frame rims & dark logo card right after the opening <svg ...> tag (before all layers)
  // so every pill, bar, and icon sits cleanly on top.
  const openTagMatch = fgSvg.match(/<sodipodi:namedview[^>]*\/>/);
  if (openTagMatch && openTagMatch.index !== undefined) {
    const insertPos = openTagMatch.index + openTagMatch[0].length;
    fgSvg = fgSvg.slice(0, insertPos) + "\n" + bezelUnderlay + "\n" + fgSvg.slice(insertPos);
  } else {
    const svgClose = fgSvg.indexOf(">", fgSvg.indexOf("<svg"));
    fgSvg = fgSvg.slice(0, svgClose + 1) + "\n" + bezelUnderlay + "\n" + fgSvg.slice(svgClose + 1);
  }

  // Render pills/bars/video frames/logo card WITHOUT avatar/flag bezels so dest-out cleanly trims
  // bars (path3, path5, path54, path56) where they extend underneath avatars and flags.
  const basePngPath = path.join(TMP_DIR, "overlay_base.png");
  renderSvgToPng(fgSvg, basePngPath, OUT_W, OUT_H);

  // Render avatar/flag outer bezels separately so they sit cleanly on top of trimmed edges.
  // Keep beatmap card bezel in bezelUnderlay so title/star/BPM/HP/OD/AR/CS pills sit on top of it.
  const bezelsSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${OUT_W}" height="${OUT_H}" viewBox="0 0 ${SVG_WIDTH} ${SVG_HEIGHT}">
  <defs>
    <linearGradient id="avatarLeftBevel" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#e9e4da"/>
      <stop offset="45%" stop-color="#e41b42"/>
      <stop offset="100%" stop-color="#c40c36"/>
    </linearGradient>
    <linearGradient id="avatarRightBevel" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#e41b42"/>
      <stop offset="45%" stop-color="#3c444d"/>
      <stop offset="100%" stop-color="#1d2227"/>
    </linearGradient>
  </defs>
  <g id="customCutoutBezels">
    <path d="${dLeftAvatar}" fill="none" stroke="url(#avatarLeftBevel)" stroke-width="4.0" stroke-linejoin="round"/>
    <path d="${dRightAvatar}" transform="translate(${dxRightAvatar.toFixed(4)}, 0)" fill="none" stroke="url(#avatarRightBevel)" stroke-width="4.0" stroke-linejoin="round"/>
    <path d="${dLeftFlag}" fill="none" stroke="#e41b42" stroke-width="2.4" stroke-linejoin="round"/>
    <path d="${dRightFlag}" transform="translate(${dxRightFlag.toFixed(4)}, 0)" fill="none" stroke="#23292e" stroke-width="2.4" stroke-linejoin="round"/>
  </g>
</svg>`;
  const bezelsPngPath = path.join(TMP_DIR, "overlay_bezels.png");
  renderSvgToPng(bezelsSvg, bezelsPngPath, OUT_W, OUT_H);
  const bezelsBuf = await sharp(bezelsPngPath).ensureAlpha().png().toBuffer();

  // Punch exact 4:3 rounded transparent holes for both gameplay slots (from path1)
  // AND the 4 avatar/flag media interiors so username/rank bars never stab into avatars or flags.
  // (Do NOT punch out dBeatmapCard since title/star/BPM/HP/OD/AR/CS pills sit on top of it.)
  const holeSvg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${OUT_W}" height="${OUT_H}" viewBox="0 0 ${SVG_WIDTH} ${SVG_HEIGHT}">
      <rect x="21.6" y="145.8" width="648" height="486" rx="11.55" ry="11.55" fill="#ffffff"/>
      <rect x="712.8" y="145.8" width="648" height="486" rx="11.55" ry="11.55" fill="#ffffff"/>
      <path d="${dLeftAvatar}" fill="#ffffff"/>
      <path d="${dRightAvatar}" transform="translate(${dxRightAvatar.toFixed(4)}, 0)" fill="#ffffff"/>
      <path d="${dLeftFlag}" fill="#ffffff"/>
      <path d="${dRightFlag}" transform="translate(${dxRightFlag.toFixed(4)}, 0)" fill="#ffffff"/>
    </svg>`;
  const holeMask = await sharp(Buffer.from(holeSvg)).png().toBuffer();

  // Render osu!Türkiye crimson logo cleanly inside bottom-right dark badge (1080p center ~1764,976 -> 2x)
  const logoSvgPath = path.join(REPO_ROOT, "assets", "design_kit", "osutr_logo", "logo.svg");
  const logoSize = Math.round(138 * (OUT_W / 1920));
  const logoTmpPng = path.join(TMP_DIR, "osutr_logo.png");
  execFileSync(
    INKSCAPE_COM,
    ["--export-type=png", `--export-width=${logoSize}`, `--export-filename=${logoTmpPng}`, logoSvgPath],
    { stdio: "pipe" }
  );
  const logoBuf = await sharp(logoTmpPng)
    .resize(logoSize, logoSize, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();

  const logoLeft = Math.round(1764 * (OUT_W / 1920) - logoSize / 2);
  const logoTop = Math.round(976 * (OUT_H / 1080) - logoSize / 2);

  const punchedBuf = await sharp(basePngPath)
    .ensureAlpha()
    .composite([{ input: holeMask, blend: "dest-out" }])
    .png()
    .toBuffer();

  await sharp(punchedBuf)
    .ensureAlpha()
    .composite([
      { input: bezelsBuf, blend: "over" },
      { input: logoBuf, left: logoLeft, top: logoTop, blend: "over" }
    ])
    .png()
    .toFile(path.join(OUT_DIR, "versus_overlay_fg.png"));

  console.log("WROTE versus_overlay_fg.png (2560x1440)");
  const px = 1920 / SVG_WIDTH;
  console.log("Right-side symmetry shifts (1080p px):", {
    avatar: +(dxRightAvatar * px).toFixed(2),
    flag: +(dxRightFlag * px).toFixed(2),
    nameBar: +(dxRightName * px).toFixed(2),
    countryPill: +(dxRightCountry * px).toFixed(2),
    globalPill: +(dxRightGlobal * px).toFixed(2),
    datePill: +(dxRightDate * px).toFixed(2),
    modePill: +(dxRightMode * px).toFixed(2)
  });
  return {
    dxRightAvatar,
    dxRightFlag,
    dxRightName,
    dxRightCountry,
    dxRightGlobal,
    dxRightDate,
    dxRightMode
  };
}

function buildPeripheralBadges(rawSvg: string): void {
  const badgeSpecs: Array<{
    name: string;
    groupId: string;
    bgPathId: string;
  }> = [
    { name: "badge_left_tablet", groupId: "Layer1078", bgPathId: "path126" },
    { name: "badge_left_mouse", groupId: "Layer1080", bgPathId: "path131" },
    { name: "badge_left_keyboard", groupId: "Layer1082", bgPathId: "path136" },
    { name: "badge_right_tablet", groupId: "Layer1084", bgPathId: "path146" },
    { name: "badge_right_mouse", groupId: "Layer1086", bgPathId: "path151" },
    { name: "badge_right_keyboard", groupId: "Layer1088", bgPathId: "path156" }
  ];

  for (const spec of badgeSpecs) {
    const rawGroup = extractSubtreeById(rawSvg, spec.groupId);
    const cleaned = cleanInvisiblePaths(rawGroup);
    const bounds = computeSvgPathBounds(extractPathD(rawSvg, spec.bgPathId));
    const pad = 2.0;
    const vx = bounds.minX - pad;
    const vy = bounds.minY - pad;
    const vw = bounds.maxX - bounds.minX + pad * 2;
    const vh = bounds.maxY - bounds.minY + pad * 2;

    const svgDoc = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx.toFixed(3)} ${vy.toFixed(3)} ${vw.toFixed(3)} ${vh.toFixed(3)}" width="${Math.round(vw * SCALE)}" height="${Math.round(vh * SCALE)}">
  ${cleaned}
</svg>`;
    const outPath = path.join(OUT_DIR, `${spec.name}.png`);
    renderSvgToPng(svgDoc, outPath, Math.round(vw * SCALE), Math.round(vh * SCALE));
    console.log(`WROTE ${spec.name}.png (${Math.round(vw * SCALE)}x${Math.round(vh * SCALE)})`);
  }

  // Synthesize matching Touch/Hand badges using the exact tablet pill geometry
  const touchSpecs = [
    { name: "badge_left_touch", bgPathId: "path126", bgColor: "#e41b42", fgColor: "#e9e4da" },
    { name: "badge_right_touch", bgPathId: "path146", bgColor: "#e9e4da", fgColor: "#23292e" }
  ];
  for (const spec of touchSpecs) {
    const bgD = extractPathD(rawSvg, spec.bgPathId);
    const bounds = computeSvgPathBounds(bgD);
    const pad = 2.0;
    const vx = bounds.minX - pad;
    const vy = bounds.minY - pad;
    const vw = bounds.maxX - bounds.minX + pad * 2;
    const vh = bounds.maxY - bounds.minY + pad * 2;
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;

    // Clean touch/tap icon centered inside the slanted pill
    const svgDoc = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx.toFixed(3)} ${vy.toFixed(3)} ${vw.toFixed(3)} ${vh.toFixed(3)}" width="${Math.round(vw * SCALE)}" height="${Math.round(vh * SCALE)}">
  <path d="${bgD}" style="fill-rule:evenodd; fill:${spec.bgColor};"/>
  <g transform="translate(${cx.toFixed(2)}, ${cy.toFixed(2)}) scale(0.95)" fill="none" stroke="${spec.fgColor}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
    <path d="M-7.5,-2.5 A7.5,7.5 0 0,1 7.5,-2.5"/>
    <path d="M-4,-2.5 A4,4 0 0,1 4,-2.5"/>
    <path d="M0,-2.5 L0,6.5"/>
    <circle cx="0" cy="-2.5" r="1.4" fill="${spec.fgColor}" stroke="none"/>
    <path d="M-3,6.5 L3,6.5" stroke-width="2.1"/>
  </g>
</svg>`;
    const outPath = path.join(OUT_DIR, `${spec.name}.png`);
    renderSvgToPng(svgDoc, outPath, Math.round(vw * SCALE), Math.round(vh * SCALE));
    console.log(`WROTE ${spec.name}.png (${Math.round(vw * SCALE)}x${Math.round(vh * SCALE)})`);
  }
}

async function buildVersusThumbnailFrame(): Promise<void> {
  // Exact 1280x720 Figma 1865:6325 "Multi Template" static frame:
  // - Outer crimson rounded border (matching thumbnail_figma_frame.png)
  // - Top-left osu! standard icon (30,30,60,60) + "osu!" text
  // - Top-right single slanted star capsule (1060,30,190,60)
  const w = 1280;
  const h = 720;

  const soloFramePath = path.join(REPO_ROOT, "assets", "frames", "thumbnail_figma_frame.png");
  let baseBuf: Buffer;
  if (existsSync(soloFramePath)) {
    // Punch out the bottom 4 stat pills area (y=585..704, x=120..1160) from solo frame
    const clearSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
      <rect x="120" y="585" width="1040" height="119" fill="#ffffff"/>
    </svg>`;
    baseBuf = await sharp(soloFramePath)
      .resize(w, h, { fit: "fill" })
      .ensureAlpha()
      .composite([{ input: Buffer.from(clearSvg), blend: "dest-out" }])
      .png()
      .toBuffer();
  } else {
    const borderSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
      <defs>
        <mask id="cut">
          <rect x="0" y="0" width="${w}" height="${h}" fill="#fff"/>
          <rect x="12" y="12" width="${w - 24}" height="${h - 24}" rx="34" ry="34" fill="#000"/>
        </mask>
      </defs>
      <rect x="0" y="0" width="${w}" height="${h}" fill="#E41B42" mask="url(#cut)"/>
    </svg>`;
    baseBuf = await sharp(Buffer.from(borderSvg)).png().toBuffer();
  }

  // Top-right single slanted star capsule (Figma 1865:6357 at x=1060, y=30, w=190, h=60)
  const pillSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs>
      <filter id="pillShadow" x="-20%" y="-40%" width="140%" height="180%">
        <feDropShadow dx="0" dy="0" stdDeviation="10" flood-color="#000000" flood-opacity="0.38"/>
      </filter>
    </defs>
    <path filter="url(#pillShadow)" fill="#E41B42" d="
      M 1092,30 L 1240,30 Q 1250,30 1247,40 L 1231,80 Q 1228,90 1218,90
      L 1070,90 Q 1060,90 1063,80 L 1079,40 Q 1082,30 1092,30 Z"/>
  </svg>`;
  const pillBuf = await sharp(Buffer.from(pillSvg)).png().toBuffer();

  const outPath = path.join(OUT_DIR, "versus_thumb_frame.png");
  await sharp(baseBuf)
    .ensureAlpha()
    .composite([{ input: pillBuf, blend: "over" }])
    .png()
    .toFile(outPath);
  console.log("WROTE versus_thumb_frame.png (1280x720)");
}

async function main(): Promise<void> {
  if (!existsSync(CDR_PATH)) {
    throw new Error(`CDR file not found: ${CDR_PATH}`);
  }
  if (!existsSync(INKSCAPE_COM)) {
    throw new Error(`Inkscape CLI not found: ${INKSCAPE_COM}`);
  }

  ensureDir(OUT_DIR);
  ensureDir(TMP_DIR);

  const svgPath = path.join(TMP_DIR, "1v1.svg");
  execFileSync(
    INKSCAPE_COM,
    ["--pages=1", "--export-type=svg", `--export-filename=${svgPath}`, CDR_PATH],
    { stdio: "pipe" }
  );

  const rawSvg = readFileSync(svgPath, "utf8");
  await buildOverlayForeground(rawSvg);
  buildPeripheralBadges(rawSvg);
  await buildVersusThumbnailFrame();

  rmSync(TMP_DIR, { recursive: true, force: true });
  console.log("DONE building 1v1 assets.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
