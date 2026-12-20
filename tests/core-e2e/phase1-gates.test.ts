import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import {
  AppSettingsSchema,
  BootstrapStatusSchema,
  DanserCapabilitiesSchema,
  RenderContextSchema,
  RenderManifestSchema,
  type RenderContext,
  type RenderJobProgress
} from "@osu-render/contracts";
import { composeTemplateFromFile } from "@osu-render/composer";
import {
  createPatchedDanserConfig,
  executeRenderJob,
  probeVideoInfo,
  unpackOskSkin
} from "@osu-render/render-engine";
import { runBootstrap } from "../../scripts/bootstrap-deps.js";

const ROOT_DIR = path.resolve(import.meta.dirname, "..", "..");
const RENDER_JSON_PATH = path.join(ROOT_DIR, "config", "Render.json");
const ASSETS_DIR = path.join(ROOT_DIR, "assets");
const FFMPEG_PATH = path.join(
  ROOT_DIR,
  "bin",
  "ffmpeg",
  process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"
);
const FFPROBE_PATH = path.join(
  ROOT_DIR,
  "bin",
  "ffmpeg",
  process.platform === "win32" ? "ffprobe.exe" : "ffprobe"
);
const DANSER_PATH = path.join(
  ROOT_DIR,
  "bin",
  "danser",
  process.platform === "win32" ? "danser-cli.exe" : "danser-cli"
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

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG_PATH, args, {
      shell: false,
      windowsHide: true
    });
    let stderr = "";
    child.stderr.on("data", (c: Buffer) => {
      stderr += c.toString("utf8");
      if (stderr.length > 4096) stderr = stderr.slice(-4096);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg failed (${code}): ${stderr}`));
    });
  });
}

async function extractFramePng(
  videoPath: string,
  timeSec: number,
  outPngPath: string
): Promise<void> {
  await runFfmpeg([
    "-hide_banner",
    "-y",
    "-ss",
    timeSec.toFixed(3),
    "-i",
    videoPath,
    "-frames:v",
    "1",
    outPngPath
  ]);
}

async function computeRegionMeanAbsDiff(
  pngA: string,
  pngB: string,
  region: { left: number; top: number; width: number; height: number }
): Promise<{ mad: number; changedRatio: number }> {
  const rawA = await sharp(pngA)
    .extract(region)
    .removeAlpha()
    .raw()
    .toBuffer();
  const rawB = await sharp(pngB)
    .extract(region)
    .removeAlpha()
    .raw()
    .toBuffer();

  expect(rawA.length).toBe(rawB.length);
  let sumDiff = 0;
  let significantlyChangedPixels = 0;
  const pixelCount = region.width * region.height;

  for (let i = 0; i < rawA.length; i += 3) {
    const dr = Math.abs(rawA[i] - rawB[i]);
    const dg = Math.abs(rawA[i + 1] - rawB[i + 1]);
    const db = Math.abs(rawA[i + 2] - rawB[i + 2]);
    sumDiff += dr + dg + db;
    if (dr + dg + db > 45) {
      significantlyChangedPixels++;
    }
  }

  return {
    mad: sumDiff / rawA.length,
    changedRatio: significantlyChangedPixels / pixelCount
  };
}

afterAll(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe("Phase 1 End-to-End Acceptance Gates", () => {
  it("Gate 1: Idempotent bootstrap verifies FFmpeg, danser-go capabilities, and RTX 4060 h264_nvenc", async () => {
    const status = await runBootstrap();
    const parsed = BootstrapStatusSchema.parse(status);

    expect(parsed.ok).toBe(true);
    expect(parsed.ffmpeg.installed).toBe(true);
    expect(parsed.ffmpeg.nvencSupported).toBe(true);
    expect(parsed.ffmpeg.nvencSmokeTestPassed).toBe(true);

    expect(parsed.danser.installed).toBe(true);
    const capsRaw = JSON.parse(
      await readFile(parsed.danser.capabilitiesPath, "utf8")
    );
    const caps = DanserCapabilitiesSchema.parse(capsRaw);
    expect(caps.hasSettings).toBe(true);
    expect(caps.hasReplay).toBe(true);
    expect(caps.hasOut).toBe(true);
    expect(caps.hasRecord).toBe(true);

    const appSettingsRaw = JSON.parse(
      await readFile(parsed.osuDirs.settingsPath, "utf8")
    );
    const appSettings = AppSettingsSchema.parse(appSettingsRaw);
    expect(appSettings.osuSongsDir.length).toBeGreaterThan(0);

    expect(parsed.placeholderAssets.generated).toBe(true);
    expect(parsed.placeholderAssets.modCount).toBeGreaterThanOrEqual(16);
    expect(parsed.placeholderAssets.gradeCount).toBe(8);
    expect(parsed.placeholderAssets.flagCount).toBeGreaterThan(200);
  });

  it("Gate 3: Composer & Alpha verification for hud_default and thumbnail_default", async () => {
    const tmpDir = await makeTempDir("gate3-composer-");
    const bgPath = path.join(tmpDir, "beatmap_bg.png");
    await sharp({
      create: {
        width: 1280,
        height: 720,
        channels: 4,
        background: { r: 42, g: 68, b: 145, alpha: 1 }
      }
    })
      .png()
      .toFile(bgPath);

    const baseCtx: RenderContext = RenderContextSchema.parse({
      player: {
        userId: 999001,
        username: "VeryLongOsuPlayerName99",
        avatarPath: null,
        countryCode: "TR",
        globalRank: 28232,
        countryRank: 243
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
        osuFilePath: path.join(tmpDir, "map.osu")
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

    const hudTplPath = path.join(ASSETS_DIR, "templates", "hud_default.json");
    const thumbTplPath = path.join(
      ASSETS_DIR,
      "templates",
      "thumbnail_default.json"
    );

    const hudRes = await composeTemplateFromFile(hudTplPath, baseCtx, {
      assetsRoot: ASSETS_DIR,
      workspaceRoot: ROOT_DIR,
      videoResolution: { width: 2560, height: 1440 }
    });
    expect(hudRes.width).toBe(680);
    expect(hudRes.height).toBe(240);
    expect(hudRes.hasAlpha).toBe(true);
    expect(hudRes.channels).toBe(4);

    const hudRaw = await sharp(hudRes.pngBuffer)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const alphaAt = (x: number, y: number): number =>
      hudRaw.data[(y * hudRaw.info.width + x) * 4 + 3];

    // All 4 corners of HUD must be completely transparent (alpha === 0)
    expect(alphaAt(0, 0)).toBe(0);
    expect(alphaAt(679, 0)).toBe(0);
    expect(alphaAt(0, 239)).toBe(0);
    expect(alphaAt(679, 239)).toBe(0);

    // Thumbnail with message "EZHDDT TOPPLAY?" vs empty message ""
    const thumbWithMsg = await composeTemplateFromFile(thumbTplPath, baseCtx, {
      assetsRoot: ASSETS_DIR,
      workspaceRoot: ROOT_DIR
    });
    expect(thumbWithMsg.width).toBe(1280);
    expect(thumbWithMsg.height).toBe(720);

    const thumbEmptyMsg = await composeTemplateFromFile(
      thumbTplPath,
      {
        ...baseCtx,
        custom: { ...baseCtx.custom, message: "" }
      },
      {
        assetsRoot: ASSETS_DIR,
        workspaceRoot: ROOT_DIR
      }
    );
    expect(thumbEmptyMsg.width).toBe(1280);
    expect(thumbEmptyMsg.height).toBe(720);

    const msgPathA = path.join(tmpDir, "thumb_msg.png");
    const msgPathB = path.join(tmpDir, "thumb_empty.png");
    await writeFile(msgPathA, thumbWithMsg.pngBuffer);
    await writeFile(msgPathB, thumbEmptyMsg.pngBuffer);

    const bannerDiff = await computeRegionMeanAbsDiff(msgPathA, msgPathB, {
      left: 290,
      top: 520,
      width: 700,
      height: 58
    });
    expect(bannerDiff.mad).toBeGreaterThan(20);
  });

  it("Gate 4: Nested .osk flattening & config/Render.json SHA-256 immutability", async () => {
    const hashBefore = await sha256OfFile(RENDER_JSON_PATH);

    const tmpDir = await makeTempDir("gate4-osk-");
    const oskFile = path.join(tmpDir, "Mostiza Test Nested.osk");
    const skinsOutDir = path.join(tmpDir, "Skins");

    const zip = new AdmZip();
    zip.addFile(
      "Mostiza Wrapped Folder/skin.ini",
      Buffer.from("[General]\nName: Mostiza Test\nVersion: 2.7\n", "utf8")
    );
    zip.addFile(
      "Mostiza Wrapped Folder/hitcircle.png",
      Buffer.from("pngbytes", "utf8")
    );
    await writeFile(oskFile, zip.toBuffer());

    const unpacked = await unpackOskSkin(oskFile, skinsOutDir);
    expect(unpacked.flattenedSingleRoot).toBe(true);
    expect(unpacked.skinName).toMatch(
      /^__auto_Mostiza_Test_Nested_[0-9a-f]{8}$/
    );

    const rootSkinIni = await stat(path.join(unpacked.skinDir, "skin.ini"));
    expect(rootSkinIni.isFile()).toBe(true);

    // Second call hits cache without re-unpacking
    const cached = await unpackOskSkin(oskFile, skinsOutDir);
    expect(cached.fromCache).toBe(true);

    // Patch config in memory -> write temp settings -> cleanup
    const danserTempDir = path.join(tmpDir, "danser");
    const patched = await createPatchedDanserConfig({
      jobId: "gate4_immutability",
      baseRenderConfigPath: RENDER_JSON_PATH,
      danserDir: danserTempDir,
      osuSongsDir: path.join(tmpDir, "Songs"),
      osuSkinsDir: skinsOutDir,
      osuReplaysDir: path.join(tmpDir, "Replays"),
      skinName: unpacked.skinName,
      tempOutputDir: path.join(tmpDir, "videos"),
      platformProfile: "windows_nvenc"
    });

    const patchedJson = JSON.parse(
      await readFile(patched.settingsFilePath, "utf8")
    ) as {
      Skin: { CurrentSkin: string };
      Recording: { h264_nvenc: { CQ: number } };
    };
    expect(patchedJson.Skin.CurrentSkin).toBe(unpacked.skinName);
    expect(patchedJson.Recording.h264_nvenc.CQ).toBe(15);

    await patched.cleanup();

    const hashAfter = await sha256OfFile(RENDER_JSON_PATH);
    expect(hashAfter).toBe(hashBefore);
  });

  it("Gate 5: Real 15s 2560x1440 @ 60fps h264_nvenc Fade-In / Fade-Out mathematical verification", async () => {
    const hashBefore = await sha256OfFile(RENDER_JSON_PATH);
    const tmpDir = await makeTempDir("gate5-nvenc-");
    const rawVideoPath = path.join(tmpDir, "raw_15s_1440p60.mp4");
    const outputDir = path.join(tmpDir, "final_out");

    // 1. Generate real 15s 2560x1440 @ 60fps raw video via testsrc2 + h264_nvenc
    await runFfmpeg([
      "-hide_banner",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=2560x1440:rate=60:duration=15",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=channel_layout=stereo:sample_rate=48000",
      "-t",
      "15",
      "-c:v",
      "h264_nvenc",
      "-preset",
      "p4",
      "-cq",
      "18",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      rawVideoPath
    ]);

    const probedRaw = await probeVideoInfo(FFPROBE_PATH, rawVideoPath);
    expect(probedRaw.width).toBe(2560);
    expect(probedRaw.height).toBe(1440);
    expect(Math.round(probedRaw.fps)).toBe(60);
    expect(probedRaw.durationSec).toBeGreaterThanOrEqual(14.95);
    expect(probedRaw.durationSec).toBeLessThanOrEqual(15.1);

    // 2. Run full executeRenderJob Pass 2 with hud_default (fadeInStart=2.0, resultsOffset=5+1=6.0 -> hudEnd ~ 9.0s)
    const context: RenderContext = RenderContextSchema.parse({
      player: {
        userId: 28232,
        username: "mostiza",
        avatarPath: null,
        countryCode: "TR",
        globalRank: 28232,
        countryRank: 243
      },
      beatmap: {
        md5: "fedcba9876543210fedcba9876543210",
        beatmapId: 129891,
        beatmapSetId: 39804,
        artist: "Xi",
        title: "FREEDOM DiVE",
        version: "FOUR DIMENSIONS",
        creator: "Nakagawa-Kanon",
        backgroundPath: null,
        starRating: 6.63,
        osuFilePath: path.join(tmpDir, "dummy.osu")
      },
      score: {
        mods: ["EZ", "HD", "DT"],
        modsBitmask: 74,
        accuracy: 99.28,
        pp: 812.4,
        maxCombo: 2385,
        n300: 1983,
        n100: 9,
        n50: 0,
        nMiss: 0,
        grade: "SH",
        totalScore: 132000000
      },
      custom: {
        message: "EZHDDT TOPPLAY?",
        skinPath: null,
        profileOverride: null
      }
    });

    const progressEvents: RenderJobProgress[] = [];
    const emitter = new EventEmitter();
    emitter.on("job-progress", (ev: RenderJobProgress) => {
      progressEvents.push(ev);
    });

    const manifest = await executeRenderJob({
      request: {
        jobId: "gate5_1440p60_nvenc",
        replayPath: path.join(tmpDir, "dummy.osr"),
        skinPath: null,
        osuFilePath: null,
        outputDir,
        slug: "gate5_verify",
        extraOverlays: [],
        customMessage: "EZHDDT TOPPLAY?",
        profileOverride: null,
        platformProfile: "windows_nvenc"
      },
      settings: {
        osuSongsDir: path.join(tmpDir, "Songs"),
        osuSkinsDir: path.join(tmpDir, "Skins"),
        osuReplaysDir: path.join(tmpDir, "Replays"),
        danserBinPath: DANSER_PATH,
        ffmpegBinPath: FFMPEG_PATH,
        ffprobeBinPath: FFPROBE_PATH,
        renderConfigPath: RENDER_JSON_PATH,
        cacheDir: path.join(tmpDir, "cache"),
        outputDir,
        beatmapMirrors: ["https://catboy.best/d"],
        preferredEncoder: "h264_nvenc",
        osuApi: { clientId: null, clientSecret: null }
      },
      assetsRoot: ASSETS_DIR,
      rawVideoOverridePath: rawVideoPath,
      contextOverride: context,
      emitter
    });

    const validManifest = RenderManifestSchema.parse(manifest);
    expect(validManifest.encoder).toBe("h264_nvenc");
    expect(validManifest.resolution.width).toBe(2560);
    expect(validManifest.resolution.height).toBe(1440);
    expect(Math.round(validManifest.resolution.fps)).toBe(60);
    expect(validManifest.timing.fadeInStart).toBeCloseTo(2.0, 2);
    expect(validManifest.timing.resultsOffset).toBeCloseTo(6.0, 2);
    expect(validManifest.timing.hudEnd).toBeCloseTo(
      probedRaw.durationSec - 6.0,
      1
    );

    // Verify all 4 required artifacts exist
    expect((await stat(validManifest.outputs.finalVideoPath)).isFile()).toBe(true);
    expect((await stat(validManifest.outputs.hudPngPath)).isFile()).toBe(true);
    expect((await stat(validManifest.outputs.thumbnailPngPath)).isFile()).toBe(true);
    expect((await stat(validManifest.outputs.manifestPath)).isFile()).toBe(true);
    expect(progressEvents.some((e) => e.stage === "ffmpeg_pass2")).toBe(true);
    expect(progressEvents.at(-1)?.stage).toBe("completed");

    // 3. Extract frames at t=0.5s (no HUD), t=5.0s (full HUD), and t=11.0s (HUD faded out at t=9.0s)
    const raw05 = path.join(tmpDir, "raw_0_5.png");
    const fin05 = path.join(tmpDir, "fin_0_5.png");
    const raw50 = path.join(tmpDir, "raw_5_0.png");
    const fin50 = path.join(tmpDir, "fin_5_0.png");
    const raw110 = path.join(tmpDir, "raw_11_0.png");
    const fin110 = path.join(tmpDir, "fin_11_0.png");

    await Promise.all([
      extractFramePng(rawVideoPath, 0.5, raw05),
      extractFramePng(validManifest.outputs.finalVideoPath, 0.5, fin05),
      extractFramePng(rawVideoPath, 5.0, raw50),
      extractFramePng(validManifest.outputs.finalVideoPath, 5.0, fin50),
      extractFramePng(rawVideoPath, 11.0, raw110),
      extractFramePng(validManifest.outputs.finalVideoPath, 11.0, fin110)
    ]);

    const hudRegion = { left: 28, top: 24, width: 680, height: 240 };
    const diff05 = await computeRegionMeanAbsDiff(raw05, fin05, hudRegion);
    const diff50 = await computeRegionMeanAbsDiff(raw50, fin50, hudRegion);
    const diff110 = await computeRegionMeanAbsDiff(raw110, fin110, hudRegion);

    // Mathematical proof:
    // t=0.5s: HUD absent (only minimal codec re-encode delta < 4.0)
    expect(diff05.mad).toBeLessThan(4.0);
    expect(diff05.changedRatio).toBeLessThan(0.02);

    // t=5.0s: HUD fully visible (strong pixel delta > 25.0 and > 25% of region significantly altered)
    expect(diff50.mad).toBeGreaterThan(25.0);
    expect(diff50.changedRatio).toBeGreaterThan(0.25);

    // t=11.0s: HUD completely gone after t=9.0s fade-out (only minimal codec delta < 4.0)
    expect(diff110.mad).toBeLessThan(4.0);
    expect(diff110.changedRatio).toBeLessThan(0.02);

    // Verify Render.json is still 100% untouched
    const hashAfter = await sha256OfFile(RENDER_JSON_PATH);
    expect(hashAfter).toBe(hashBefore);
  });
});
