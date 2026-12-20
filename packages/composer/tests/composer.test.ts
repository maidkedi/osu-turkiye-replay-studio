import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, mkdir, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import type { RenderContext } from "@osu-render/contracts";
import {
  resolveTemplateString,
  resolveModsList,
  generatePlaceholderAssets,
  composeTemplateFromFile,
  exportImageFormat
} from "../src/index.js";

const workspaceRoot = path.resolve(import.meta.dirname, "../../..");
let tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  tempDirs = [];
});

function makeTempDir(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), "composer-test-")).then((d) => {
    tempDirs.push(d);
    return d;
  });
}

const baseContext: RenderContext = {
  player: {
    userId: 1,
    username: "VeryLongOsuPlayerName99",
    avatarPath: null,
    countryCode: "TR",
    globalRank: 28232,
    countryRank: 243
  },
  beatmap: {
    md5: "abc123",
    beatmapId: 100,
    beatmapSetId: 50,
    artist: "Test Artist",
    title: "Test Song",
    version: "Normal",
    creator: "Mapper",
    backgroundPath: null,
    starRating: 6.63,
    osuFilePath: "/fake/osu"
  },
  score: {
    mods: ["EZ", "HD", "DT"],
    modsBitmask: 65,
    accuracy: 99.1,
    pp: 742.6,
    maxCombo: 534,
    n300: 300,
    n100: 10,
    n50: 2,
    nMiss: 0,
    grade: "SS",
    totalScore: 1234567
  },
  custom: {
    message: "",
    skinPath: null,
    profileOverride: null
  }
};

describe("resolveTemplateString", () => {
  it("formats globalRank with locale separators", () => {
    const r = resolveTemplateString("#{{player.globalRank}}", baseContext);
    expect(r.text).toBe("#28,232");
    expect(r.hasEmptyToken).toBe(false);
  });

  it("formats countryRank as plain integer", () => {
    const r = resolveTemplateString("#{{player.countryRank}}", baseContext);
    expect(r.text).toBe("#243");
  });

  it("formats starRating to two decimals", () => {
    const r = resolveTemplateString("{{beatmap.starRating}}*", baseContext);
    expect(r.text).toBe("6.63*");
  });

  it("formats accuracy to two decimals", () => {
    const r = resolveTemplateString("{{score.accuracy}}%", baseContext);
    expect(r.text).toBe("99.10%");
  });

  it("rounds pp to nearest integer", () => {
    const r = resolveTemplateString("{{score.pp}}pp", baseContext);
    expect(r.text).toBe("743pp");
  });

  it("marks hasEmptyToken when custom.message is empty string", () => {
    const r = resolveTemplateString("{{custom.message}}", baseContext);
    expect(r.hasEmptyToken).toBe(true);
    expect(r.text).toBe("");
  });

  it("marks hasEmptyToken when globalRank is null", () => {
    const ctx = structuredClone(baseContext);
    ctx.player.globalRank = null;
    const r = resolveTemplateString("#{{player.globalRank}}", ctx);
    expect(r.hasEmptyToken).toBe(true);
  });
});

describe("resolveModsList", () => {
  it("parses comma-separated string", () => {
    expect(resolveModsList("EZ,HD,DT", baseContext)).toEqual(["EZ", "HD", "DT"]);
  });

  it("resolves {{score.mods}} template token", () => {
    expect(resolveModsList("{{score.mods}}", baseContext)).toEqual(["EZ", "HD", "DT"]);
  });
});

describe("generatePlaceholderAssets", () => {
  it("generates correct assets in temp directory", async () => {
    const dir = await makeTempDir();
    const result = await generatePlaceholderAssets(dir);

    expect(result.modCount).toBe(16);
    expect(result.gradeCount).toBe(8);
    expect(result.flagCount).toBeGreaterThan(200);

    // Verify HUD frame dimensions and transparent corners
    const { data, info } = await sharp(result.hudFramePath)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    expect(info.width).toBe(680);
    expect(info.height).toBe(240);
    expect(info.channels).toBe(4);

    const corners = [
      [0, 0],
      [679, 0],
      [0, 239],
      [679, 239]
    ];
    for (const [cx, cy] of corners) {
      const idx = (cy * info.width + cx) * info.channels;
      expect(data[idx + 3]).toBe(0);
    }

    // Verify thumbnail frame exists
    const thumbStat = await sharp(result.thumbnailFramePath).metadata();
    expect(thumbStat.width).toBe(1280);
    expect(thumbStat.height).toBe(720);

    // Verify mod PNGs exist
    const modsDir = path.join(dir, "mods");
    const modFiles = await readdir(modsDir);
    expect(modFiles.filter((f) => f.endsWith(".png")).length).toBe(16);

    // Verify grade PNGs exist
    const gradesDir = path.join(dir, "grades");
    const gradeFiles = await readdir(gradesDir);
    expect(gradeFiles.filter((f) => f.endsWith(".png")).length).toBe(8);
  });
});

describe("composeTemplateFromFile – hud_default", () => {
  it("renders at reference resolution with correct properties", async () => {
    const result = await composeTemplateFromFile(
      path.join(workspaceRoot, "assets/templates/hud_default.json"),
      baseContext,
      { workspaceRoot }
    );

    expect(result.width).toBe(680);
    expect(result.height).toBe(240);
    expect(result.hasAlpha).toBe(true);
    expect(result.channels).toBe(4);

    const { data, info } = await sharp(result.pngBuffer)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    // Corner (0,0) alpha === 0
    expect(data[(0 * info.width + 0) * info.channels + 3]).toBe(0);
    // Corner (679,239) alpha === 0
    expect(data[(239 * info.width + 679) * info.channels + 3]).toBe(0);

    // Interior has opaque pixels
    let maxAlpha = 0;
    for (let y = 60; y < 180; y++) {
      for (let x = 200; x < 500; x++) {
        const a = data[(y * info.width + x) * info.channels + 3];
        if (a > maxAlpha) maxAlpha = a;
      }
    }
    expect(maxAlpha).toBeGreaterThan(200);
  });

  it("scales to videoResolution when provided", async () => {
    const result = await composeTemplateFromFile(
      path.join(workspaceRoot, "assets/templates/hud_default.json"),
      baseContext,
      { workspaceRoot, videoResolution: { width: 1920, height: 1080 } }
    );

    expect(result.width).toBe(510);
    expect(result.height).toBe(180);
  });
});

describe("composeTemplateFromFile – thumbnail_default", () => {
  it("renders 1280x720 and hideIfEmpty hides empty message banner", async () => {
    const dir = await makeTempDir();

    // Create dummy background PNG for beatmap_bg
    const bgPath = path.join(dir, "bg.png");
    const bgBuf = await sharp({
      create: { width: 640, height: 360, channels: 4, background: { r: 60, g: 90, b: 180, alpha: 1 } }
    }).png().toBuffer();
    await writeFile(bgPath, bgBuf);

    const ctxWithMsg = structuredClone(baseContext);
    ctxWithMsg.custom.message = "EZHDDT TOPPLAY?";
    ctxWithMsg.beatmap.backgroundPath = bgPath;

    const ctxEmpty = structuredClone(baseContext);
    ctxEmpty.custom.message = "";
    ctxEmpty.beatmap.backgroundPath = bgPath;

    const tplPath = path.join(workspaceRoot, "assets/templates/thumbnail_default.json");

    const withMsg = await composeTemplateFromFile(tplPath, ctxWithMsg, { workspaceRoot });
    const withoutMsg = await composeTemplateFromFile(tplPath, ctxEmpty, { workspaceRoot });

    expect(withMsg.width).toBe(1280);
    expect(withMsg.height).toBe(720);
    expect(withoutMsg.width).toBe(1280);
    expect(withoutMsg.height).toBe(720);

    // Compare the message banner region (y=520..578) – buffers should differ
    const raw1 = await sharp(withMsg.pngBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const raw2 = await sharp(withoutMsg.pngBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

    let regionDiff = false;
    for (let y = 520; y < Math.min(578, raw1.info.height); y++) {
      for (let x = 0; x < raw1.info.width; x++) {
        const idx = (y * raw1.info.width + x) * raw1.info.channels;
        if (raw1.data[idx] !== raw2.data[idx] || raw1.data[idx + 3] !== raw2.data[idx + 3]) {
          regionDiff = true;
          break;
        }
      }
      if (regionDiff) break;
    }
    expect(regionDiff).toBe(true);
  });

  it("scales to targetResolution and uses vector fallback", async () => {
    const dir = await makeTempDir();

    // Empty assetsRoot so no mods/grades PNGs exist → vector fallback
    const emptyAssets = path.join(dir, "empty_assets");
    await mkdir(emptyAssets, { recursive: true });

    const bgPath = path.join(dir, "bg.png");
    const bgBuf = await sharp({
      create: { width: 640, height: 360, channels: 4, background: { r: 50, g: 70, b: 160, alpha: 1 } }
    }).png().toBuffer();
    await writeFile(bgPath, bgBuf);

    const ctx = structuredClone(baseContext);
    ctx.beatmap.backgroundPath = bgPath;

    const result = await composeTemplateFromFile(
      path.join(workspaceRoot, "assets/templates/thumbnail_default.json"),
      ctx,
      { workspaceRoot, assetsRoot: emptyAssets, targetResolution: { width: 1920, height: 1080 } }
    );

    expect(result.width).toBe(1920);
    expect(result.height).toBe(1080);
    expect(result.hasAlpha).toBe(true);
  });

  it("exportImageFormat produces valid webp and jpeg", async () => {
    const dir = await makeTempDir();
    const bgPath = path.join(dir, "bg.png");
    const bgBuf = await sharp({
      create: { width: 640, height: 360, channels: 4, background: { r: 80, g: 100, b: 200, alpha: 1 } }
    }).png().toBuffer();
    await writeFile(bgPath, bgBuf);

    const ctx = structuredClone(baseContext);
    ctx.beatmap.backgroundPath = bgPath;

    const result = await composeTemplateFromFile(
      path.join(workspaceRoot, "assets/templates/thumbnail_default.json"),
      ctx,
      { workspaceRoot }
    );

    const webpBuf = await exportImageFormat(result.pngBuffer, "webp", 85);
    const webpMeta = await sharp(webpBuf).metadata();
    expect(webpMeta.format).toBe("webp");
    expect(webpMeta.width).toBe(1280);

    const jpegBuf = await exportImageFormat(result.pngBuffer, "jpeg", 90);
    const jpegMeta = await sharp(jpegBuf).metadata();
    expect(jpegMeta.format).toBe("jpeg");
    expect(jpegMeta.width).toBe(1280);
  });
});
