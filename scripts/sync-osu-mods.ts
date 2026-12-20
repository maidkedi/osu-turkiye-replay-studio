import dns from "node:dns";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp, { type OverlayOptions } from "sharp";

try {
  dns.setDefaultResultOrder("ipv4first");
} catch {
  // ignore
}

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const MODS_DIR = path.join(REPO_ROOT, "assets", "mods");
const RAW_BASE = "https://raw.githubusercontent.com/ppy/osu-web/master/public/images/badges/mods";

// Colors matched to the existing approved osu! hexagon set in assets/mods (EZ=#a5cc00, DT/HD/HR/NC/FL=#ffcc22, glyph=#555555)
const CAT_REDUCTION = "#a5cc00";
const CAT_INCREASE = "#ffcc22";
const CAT_AUTOMATION = "#66ccff";
const CAT_CONVERSION = "#aa88ff";
const CAT_SYSTEM = "#cccccc";
const GLYPH_COLOR = "#555555";

interface ModSpec {
  svg: string;
  bg: string;
}

const MOD_MAP: Record<string, ModSpec> = {
  // Difficulty Reduction
  EZ: { svg: "mod-easy.svg", bg: CAT_REDUCTION },
  NF: { svg: "mod-no-fail.svg", bg: CAT_REDUCTION },
  HT: { svg: "mod-half-time.svg", bg: CAT_REDUCTION },
  DC: { svg: "mod-daycore.svg", bg: CAT_REDUCTION },
  // Difficulty Increase
  HD: { svg: "mod-hidden.svg", bg: CAT_INCREASE },
  DT: { svg: "mod-double-time.svg", bg: CAT_INCREASE },
  NC: { svg: "mod-nightcore.svg", bg: CAT_INCREASE },
  HR: { svg: "mod-hard-rock.svg", bg: CAT_INCREASE },
  FL: { svg: "mod-flashlight.svg", bg: CAT_INCREASE },
  SD: { svg: "mod-sudden-death.svg", bg: CAT_INCREASE },
  PF: { svg: "mod-perfect.svg", bg: CAT_INCREASE },
  FI: { svg: "mod-fade-in.svg", bg: CAT_INCREASE },
  BL: { svg: "mod-blinds.svg", bg: CAT_INCREASE },
  // Automation
  SO: { svg: "mod-spun-out.svg", bg: CAT_AUTOMATION },
  RX: { svg: "mod-relax.svg", bg: CAT_AUTOMATION },
  AP: { svg: "mod-autopilot.svg", bg: CAT_AUTOMATION },
  AT: { svg: "mod-autoplay.svg", bg: CAT_AUTOMATION },
  CN: { svg: "mod-cinema.svg", bg: CAT_AUTOMATION },
  // Conversion / Fun / Keys
  MR: { svg: "mod-mirror.svg", bg: CAT_CONVERSION },
  RD: { svg: "mod-random.svg", bg: CAT_CONVERSION },
  CO: { svg: "mod-dual-stages.svg", bg: CAT_CONVERSION },
  DA: { svg: "mod-difficulty-adjust.svg", bg: CAT_CONVERSION },
  TP: { svg: "mod-target-practice.svg", bg: CAT_CONVERSION },
  "1K": { svg: "mod-one-key.svg", bg: CAT_CONVERSION },
  "2K": { svg: "mod-two-keys.svg", bg: CAT_CONVERSION },
  "3K": { svg: "mod-three-keys.svg", bg: CAT_CONVERSION },
  "4K": { svg: "mod-four-keys.svg", bg: CAT_CONVERSION },
  "5K": { svg: "mod-five-keys.svg", bg: CAT_CONVERSION },
  "6K": { svg: "mod-six-keys.svg", bg: CAT_CONVERSION },
  "7K": { svg: "mod-seven-keys.svg", bg: CAT_CONVERSION },
  "8K": { svg: "mod-eight-keys.svg", bg: CAT_CONVERSION },
  "9K": { svg: "mod-nine-keys.svg", bg: CAT_CONVERSION },
  "10K": { svg: "mod-ten-keys.svg", bg: CAT_CONVERSION },
  // System / Special
  CL: { svg: "mod-classic.svg", bg: CAT_SYSTEM },
  TD: { svg: "mod-touch-device.svg", bg: CAT_SYSTEM },
  V2: { svg: "mod-score-v2.svg", bg: CAT_SYSTEM }
};

async function fetchText(relPath: string): Promise<string> {
  const url = `${RAW_BASE}/${relPath}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "osu-turkiye-replay-studio" },
    signal: AbortSignal.timeout(20_000)
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  return await res.text();
}

function recolorSvg(svgText: string, color: string): string {
  // Replace fill="white" / fill="#fff" / fill="#FFFFFF" / stroke="white" while preserving clipPath rects cleanly.
  return svgText
    .replace(/fill="white"/gi, `fill="${color}"`)
    .replace(/fill="#(?:fff|ffffff)"/gi, `fill="${color}"`)
    .replace(/stroke="white"/gi, `stroke="${color}"`)
    .replace(/stroke="#(?:fff|ffffff)"/gi, `stroke="${color}"`);
}

async function main(): Promise<void> {
  await mkdir(MODS_DIR, { recursive: true });
  const contactSheetOut = process.argv[2]?.trim() || null;

  const blankHexRaw = await fetchText("blanks/mod-icon.svg");
  const renderedBuffers: Array<{ code: string; png: Buffer }> = [];

  for (const [code, spec] of Object.entries(MOD_MAP)) {
    const rawGlyph = await fetchText(spec.svg);
    const hexSvg = Buffer.from(recolorSvg(blankHexRaw, spec.bg), "utf8");
    const glyphSvg = Buffer.from(recolorSvg(rawGlyph, GLYPH_COLOR), "utf8");

    const hexPng = await sharp(hexSvg, { density: 600 })
      .resize(200, 200, {
        fit: "contain",
        background: { r: 0, g: 0, b: 0, alpha: 0 }
      })
      .png()
      .toBuffer();

    const glyphPng = await sharp(glyphSvg, { density: 600 })
      .resize(200, 200, {
        fit: "contain",
        background: { r: 0, g: 0, b: 0, alpha: 0 }
      })
      .png()
      .toBuffer();

    const combined = await sharp(hexPng)
      .composite([{ input: glyphPng, top: 0, left: 0 }])
      .png({ compressionLevel: 9 })
      .toBuffer();

    const outPath = path.join(MODS_DIR, `${code}.png`);
    await writeFile(outPath, combined);
    renderedBuffers.push({ code, png: combined });
    console.log(`[sync-osu-mods] ${code}.png <- ${spec.svg} (${spec.bg}, ${combined.length} bytes)`);
  }

  if (contactSheetOut) {
    const cols = 6;
    const rows = Math.ceil(renderedBuffers.length / cols);
    const cellW = 140;
    const cellH = 148;
    const pad = 20;
    const sheetW = cols * cellW + pad * 2;
    const sheetH = rows * cellH + pad * 2;

    const composites: OverlayOptions[] = [];
    for (let i = 0; i < renderedBuffers.length; i++) {
      const { code, png } = renderedBuffers[i]!;
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = pad + col * cellW;
      const y = pad + row * cellH;
      const thumb = await sharp(png).resize(104, 104, { fit: "contain" }).png().toBuffer();
      const labelSvg = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${cellW}" height="28">
          <text x="${cellW / 2}" y="20" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="16" font-weight="700" fill="#E9E4DA">${code}</text>
        </svg>`
      );
      composites.push({ input: thumb, left: x + 18, top: y + 6 });
      composites.push({ input: labelSvg, left: x, top: y + 112 });
    }

    await sharp({
      create: {
        width: sheetW,
        height: sheetH,
        channels: 4,
        background: { r: 20, g: 22, b: 25, alpha: 1 }
      }
    })
      .composite(composites)
      .png()
      .toFile(contactSheetOut);
    console.log(`[sync-osu-mods] Wrote contact sheet -> ${contactSheetOut}`);
  }
}

main().catch((err) => {
  console.error("[sync-osu-mods] ERROR:", err);
  process.exit(1);
});
