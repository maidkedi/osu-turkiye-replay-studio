import crypto from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import {
  RenderContextSchema,
  TemplateSchema,
  type RenderContext,
  type StaticPngLayer,
  type Template
} from "@osu-render/contracts";
import { composeTemplateFromFile } from "@osu-render/composer";

const ROOT_DIR = path.resolve(import.meta.dirname, "..", "..");
const ASSETS_DIR = path.join(ROOT_DIR, "assets");
const RENDER_JSON_PATH = path.join(ROOT_DIR, "config", "Render.json");
const HUD_TEMPLATE_PATH = path.join(ASSETS_DIR, "templates", "hud_default.json");
const THUMBNAIL_TEMPLATE_PATH = path.join(
  ASSETS_DIR,
  "templates",
  "thumbnail_default.json"
);

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function sha256OfFile(filePath: string): Promise<string> {
  const buf = await readFile(filePath);
  return crypto.createHash("sha256").update(buf).digest("hex").toUpperCase();
}

async function createTransparentCyanBadgePng(
  outPath: string,
  width: number,
  height: number,
  badge: { x: number; y: number; w: number; h: number }
): Promise<void> {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <rect x="16" y="16" width="${width - 32}" height="${height - 32}" rx="12" ry="12"
            fill="none" stroke="#00F5FF" stroke-width="6" />
      <rect x="${badge.x}" y="${badge.y}" width="${badge.w}" height="${badge.h}" rx="8" ry="8"
            fill="#00F5FF" fill-opacity="1" />
    </svg>
  `;
  await sharp(Buffer.from(svg, "utf8")).png().toFile(outPath);
}

async function createSolidPatchPng(
  outPath: string,
  width: number,
  height: number,
  color: { r: number; g: number; b: number; alpha: number }
): Promise<void> {
  await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: color
    }
  })
    .png()
    .toFile(outPath);
}

async function computeRegionDiff(
  bufA: Buffer,
  bufB: Buffer,
  region: { left: number; top: number; width: number; height: number }
): Promise<{ mad: number; changedRatio: number }> {
  const rawA = await sharp(bufA)
    .extract(region)
    .ensureAlpha()
    .raw()
    .toBuffer();
  const rawB = await sharp(bufB)
    .extract(region)
    .ensureAlpha()
    .raw()
    .toBuffer();

  expect(rawA.length).toBe(rawB.length);
  let sumDiff = 0;
  let changedPixels = 0;
  const pixelCount = region.width * region.height;

  for (let i = 0; i < rawA.length; i += 4) {
    const dr = Math.abs(rawA[i] - rawB[i]);
    const dg = Math.abs(rawA[i + 1] - rawB[i + 1]);
    const db = Math.abs(rawA[i + 2] - rawB[i + 2]);
    const da = Math.abs(rawA[i + 3] - rawB[i + 3]);
    const delta = dr + dg + db + da;
    sumDiff += delta;
    if (delta > 60) {
      changedPixels++;
    }
  }

  return {
    mad: sumDiff / rawA.length,
    changedRatio: changedPixels / pixelCount
  };
}

function buildTestContext(bgPath: string, osuPath: string): RenderContext {
  return RenderContextSchema.parse({
    player: {
      userId: 999001,
      username: "StudioRoundTripPlayer",
      avatarPath: null,
      countryCode: "TR",
      globalRank: 1234,
      countryRank: 42
    },
    beatmap: {
      md5: "0123456789abcdef0123456789abcdef",
      beatmapId: 129891,
      beatmapSetId: 39804,
      artist: "Xi",
      title: "FREEDOM DiVE",
      version: "FOUR DIMENSIONS",
      creator: "Nakagawa-Kanon",
      backgroundPath: bgPath,
      starRating: 6.63,
      osuFilePath: osuPath
    },
    score: {
      mods: ["EZ", "HD", "DT"],
      modsBitmask: 74,
      accuracy: 99.14,
      pp: 742.6,
      maxCombo: 2385,
      n300: 1980,
      n100: 12,
      n50: 0,
      nMiss: 0,
      grade: "SH",
      totalScore: 123456789
    },
    custom: {
      message: "EZHDDT TOPPLAY?",
      skinPath: null,
      profileOverride: null
    }
  });
}

afterAll(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe("Template Studio Round-Trip E2E", () => {
  it("clones HUD and Thumbnail templates with custom transparent static_png layers, verifies zIndex ordering, alpha corners, pixel diffs, and immutability", async () => {
    const renderHashBefore = await sha256OfFile(RENDER_JSON_PATH);
    const hudHashBefore = await sha256OfFile(HUD_TEMPLATE_PATH);
    const thumbHashBefore = await sha256OfFile(THUMBNAIL_TEMPLATE_PATH);

    const tmpDir = await makeTempDir("e2e-template-studio-");
    const bgPath = path.join(tmpDir, "beatmap_bg.png");
    await createSolidPatchPng(bgPath, 1280, 720, { r: 30, g: 45, b: 95, alpha: 1 });

    const ctx = buildTestContext(bgPath, path.join(tmpDir, "map.osu"));

    // 1. Generate real transparent custom PNG assets with alpha=0 corners
    const hudBadgePng = path.join(tmpDir, "custom_hud_badge.png");
    const hudBadgeRect = { x: 450, y: 155, w: 170, h: 55 };
    await createTransparentCyanBadgePng(hudBadgePng, 680, 240, hudBadgeRect);

    const thumbBadgePng = path.join(tmpDir, "custom_thumb_badge.png");
    const thumbBadgeRect = { x: 880, y: 36, w: 320, h: 72 };
    await createTransparentCyanBadgePng(thumbBadgePng, 1280, 720, thumbBadgeRect);

    const zIndexPatchPng = path.join(tmpDir, "zindex_magenta_patch.png");
    await createSolidPatchPng(zIndexPatchPng, 120, 36, {
      r: 255,
      g: 0,
      b: 255,
      alpha: 1
    });

    // Verify generated custom HUD badge PNG itself has alpha=0 corners
    const badgeRaw = await sharp(hudBadgePng)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(badgeRaw.info.width).toBe(680);
    expect(badgeRaw.info.height).toBe(240);
    expect(badgeRaw.data[3]).toBe(0);
    expect(badgeRaw.data[(679 * 4) + 3]).toBe(0);

    // 2. Load built-in templates and render baselines
    const baseHudTemplate: Template = TemplateSchema.parse(
      JSON.parse(await readFile(HUD_TEMPLATE_PATH, "utf8"))
    );
    const baseThumbTemplate: Template = TemplateSchema.parse(
      JSON.parse(await readFile(THUMBNAIL_TEMPLATE_PATH, "utf8"))
    );

    const baselineHud = await composeTemplateFromFile(HUD_TEMPLATE_PATH, ctx, {
      assetsRoot: ASSETS_DIR,
      workspaceRoot: ROOT_DIR,
      videoResolution: { width: 2560, height: 1440 }
    });
    const baselineThumb = await composeTemplateFromFile(
      THUMBNAIL_TEMPLATE_PATH,
      ctx,
      {
        assetsRoot: ASSETS_DIR,
        workspaceRoot: ROOT_DIR
      }
    );

    // 3. Clone HUD template with custom static_png above + zIndex test layer above vs below username_bar (zIndex: 3)
    const hudStaticBadgeLayer: StaticPngLayer = {
      id: "custom_cyan_frame",
      type: "static_png",
      zIndex: 10,
      visible: true,
      opacity: 1,
      x: 0,
      y: 0,
      width: 680,
      height: 240,
      skewX: 0,
      rotation: 0,
      src: hudBadgePng,
      fit: "fill",
      optional: false
    };

    const hudZAboveLayer: StaticPngLayer = {
      id: "z_test_patch",
      type: "static_png",
      zIndex: 20,
      visible: true,
      opacity: 1,
      x: 310,
      y: 34,
      width: 120,
      height: 36,
      skewX: 0,
      rotation: 0,
      src: zIndexPatchPng,
      fit: "fill",
      optional: false
    };

    const hudCloneAbove = TemplateSchema.parse({
      ...baseHudTemplate,
      id: "hud_studio_clone_above",
      name: "Studio Clone HUD Above",
      layers: [...baseHudTemplate.layers, hudStaticBadgeLayer, hudZAboveLayer]
    });

    const hudCloneBelow = TemplateSchema.parse({
      ...baseHudTemplate,
      id: "hud_studio_clone_below",
      name: "Studio Clone HUD Below",
      layers: [
        ...baseHudTemplate.layers,
        hudStaticBadgeLayer,
        { ...hudZAboveLayer, zIndex: 2 } // Below username_bar (zIndex: 3)
      ]
    });

    const hudAboveJsonPath = path.join(tmpDir, "hud_clone_above.json");
    const hudBelowJsonPath = path.join(tmpDir, "hud_clone_below.json");
    await writeFile(hudAboveJsonPath, JSON.stringify(hudCloneAbove, null, 2), "utf8");
    await writeFile(hudBelowJsonPath, JSON.stringify(hudCloneBelow, null, 2), "utf8");

    // Re-read cloned JSONs and validate round-trip persistence
    const rereadHudAbove = TemplateSchema.parse(
      JSON.parse(await readFile(hudAboveJsonPath, "utf8"))
    );
    expect(rereadHudAbove.id).toBe("hud_studio_clone_above");
    expect(rereadHudAbove.layers.some((l) => l.id === "custom_cyan_frame")).toBe(true);
    expect(rereadHudAbove.layers.some((l) => l.id === "z_test_patch")).toBe(true);

    // 4. Clone Thumbnail template with custom static_png above (zIndex: 12) and below bg (zIndex: -1)
    const thumbStaticLayer: StaticPngLayer = {
      id: "custom_thumb_cyan_badge",
      type: "static_png",
      zIndex: 12,
      visible: true,
      opacity: 1,
      x: 0,
      y: 0,
      width: 1280,
      height: 720,
      skewX: 0,
      rotation: 0,
      src: thumbBadgePng,
      fit: "fill",
      optional: false
    };

    const thumbCloneAbove = TemplateSchema.parse({
      ...baseThumbTemplate,
      id: "thumbnail_studio_clone_above",
      name: "Studio Clone Thumbnail Above",
      layers: [...baseThumbTemplate.layers, thumbStaticLayer]
    });

    const thumbCloneBelow = TemplateSchema.parse({
      ...baseThumbTemplate,
      id: "thumbnail_studio_clone_below",
      name: "Studio Clone Thumbnail Below",
      layers: [
        ...baseThumbTemplate.layers,
        { ...thumbStaticLayer, zIndex: -1 } // Behind opaque beatmap_bg (zIndex: 0)
      ]
    });

    const thumbAboveJsonPath = path.join(tmpDir, "thumb_clone_above.json");
    const thumbBelowJsonPath = path.join(tmpDir, "thumb_clone_below.json");
    await writeFile(thumbAboveJsonPath, JSON.stringify(thumbCloneAbove, null, 2), "utf8");
    await writeFile(thumbBelowJsonPath, JSON.stringify(thumbCloneBelow, null, 2), "utf8");

    const rereadThumbAbove = TemplateSchema.parse(
      JSON.parse(await readFile(thumbAboveJsonPath, "utf8"))
    );
    expect(rereadThumbAbove.id).toBe("thumbnail_studio_clone_above");
    expect(
      rereadThumbAbove.layers.some((l) => l.id === "custom_thumb_cyan_badge")
    ).toBe(true);

    // 5. Render all cloned templates via composeTemplateFromFile
    const [hudAboveRes, hudBelowRes, thumbAboveRes, thumbBelowRes] =
      await Promise.all([
        composeTemplateFromFile(hudAboveJsonPath, ctx, {
          assetsRoot: ASSETS_DIR,
          workspaceRoot: ROOT_DIR,
          videoResolution: { width: 2560, height: 1440 }
        }),
        composeTemplateFromFile(hudBelowJsonPath, ctx, {
          assetsRoot: ASSETS_DIR,
          workspaceRoot: ROOT_DIR,
          videoResolution: { width: 2560, height: 1440 }
        }),
        composeTemplateFromFile(thumbAboveJsonPath, ctx, {
          assetsRoot: ASSETS_DIR,
          workspaceRoot: ROOT_DIR
        }),
        composeTemplateFromFile(thumbBelowJsonPath, ctx, {
          assetsRoot: ASSETS_DIR,
          workspaceRoot: ROOT_DIR
        })
      ]);

    // 6. Verify HUD metadata: 680x240 RGBA with alpha=0 corners
    expect(hudAboveRes.width).toBe(680);
    expect(hudAboveRes.height).toBe(240);
    expect(hudAboveRes.hasAlpha).toBe(true);
    expect(hudAboveRes.channels).toBe(4);

    const hudMeta = await sharp(hudAboveRes.pngBuffer).metadata();
    expect(hudMeta.width).toBe(680);
    expect(hudMeta.height).toBe(240);
    expect(hudMeta.hasAlpha).toBe(true);
    expect(hudMeta.channels).toBe(4);

    const hudRaw = await sharp(hudAboveRes.pngBuffer)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const alphaAt = (x: number, y: number): number =>
      hudRaw.data[(y * hudRaw.info.width + x) * 4 + 3];

    expect(alphaAt(0, 0)).toBe(0);
    expect(alphaAt(679, 0)).toBe(0);
    expect(alphaAt(0, 239)).toBe(0);
    expect(alphaAt(679, 239)).toBe(0);

    // 7. Pixel diff proves custom static_png badge visibly rendered on HUD
    const hudBadgeDiff = await computeRegionDiff(
      baselineHud.pngBuffer,
      hudAboveRes.pngBuffer,
      {
        left: hudBadgeRect.x,
        top: hudBadgeRect.y,
        width: hudBadgeRect.w,
        height: hudBadgeRect.h
      }
    );
    expect(hudBadgeDiff.mad).toBeGreaterThan(80);
    expect(hudBadgeDiff.changedRatio).toBeGreaterThan(0.8);

    // 8. Verify zIndex ordering on HUD: zIndex=20 renders bright magenta above username_bar, zIndex=2 is occluded underneath
    const zRegion = { left: 325, top: 42, width: 80, height: 20 };
    const hudZDiff = await computeRegionDiff(
      hudAboveRes.pngBuffer,
      hudBelowRes.pngBuffer,
      zRegion
    );
    expect(hudZDiff.mad).toBeGreaterThan(50);
    expect(hudZDiff.changedRatio).toBeGreaterThan(0.8);

    const aboveZPixel = await sharp(hudAboveRes.pngBuffer)
      .extract({ left: 360, top: 50, width: 1, height: 1 })
      .ensureAlpha()
      .raw()
      .toBuffer();
    // Solid magenta #FF00FF when above username_bar
    expect(aboveZPixel[0]).toBeGreaterThan(240);
    expect(aboveZPixel[1]).toBeLessThan(15);
    expect(aboveZPixel[2]).toBeGreaterThan(240);

    // 9. Verify Thumbnail output dimensions + pixel diff + zIndex ordering behind opaque bg
    expect(thumbAboveRes.width).toBe(1280);
    expect(thumbAboveRes.height).toBe(720);

    const thumbBadgeDiffAbove = await computeRegionDiff(
      baselineThumb.pngBuffer,
      thumbAboveRes.pngBuffer,
      {
        left: thumbBadgeRect.x,
        top: thumbBadgeRect.y,
        width: thumbBadgeRect.w,
        height: thumbBadgeRect.h
      }
    );
    expect(thumbBadgeDiffAbove.mad).toBeGreaterThan(50);
    expect(thumbBadgeDiffAbove.changedRatio).toBeGreaterThan(0.8);

    const thumbBadgeDiffBelow = await computeRegionDiff(
      baselineThumb.pngBuffer,
      thumbBelowRes.pngBuffer,
      {
        left: thumbBadgeRect.x,
        top: thumbBadgeRect.y,
        width: thumbBadgeRect.w,
        height: thumbBadgeRect.h
      }
    );
    expect(thumbBadgeDiffBelow.mad).toBeLessThan(1);
    expect(thumbBadgeDiffBelow.changedRatio).toBe(0);

    // 10. Verify config/Render.json and built-in template JSON files are 100% untouched
    expect(await sha256OfFile(RENDER_JSON_PATH)).toBe(renderHashBefore);
    expect(await sha256OfFile(HUD_TEMPLATE_PATH)).toBe(hudHashBefore);
    expect(await sha256OfFile(THUMBNAIL_TEMPLATE_PATH)).toBe(thumbHashBefore);
  });
});
