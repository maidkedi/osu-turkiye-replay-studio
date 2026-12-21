import { describe, expect, it } from "vitest";
import {
  AppSettingsSchema,
  BootstrapStatusSchema,
  RenderContextSchema,
  RenderJobProgressSchema,
  RenderJobRequestSchema,
  RenderManifestSchema,
  TemplateSchema
} from "../src/index.js";

describe("@osu-render/contracts", () => {
  it("validates RenderContext and uppercases countryCode", () => {
    const ctx = RenderContextSchema.parse({
      player: {
        userId: 123456,
        username: "mostiza",
        avatarPath: null,
        countryCode: "tr",
        globalRank: 28232,
        countryRank: 243
      },
      beatmap: {
        md5: "abc123md5",
        beatmapId: 1001,
        beatmapSetId: 2002,
        artist: "Xi",
        title: "FREEDOM DiVE",
        version: "FOUR DIMENSIONS",
        creator: "Nakagawa-Kanon",
        backgroundPath: null,
        starRating: 6.63,
        osuFilePath: "C:/osu/Songs/map.osu"
      },
      score: {
        mods: ["EZ", "HD", "DT"],
        modsBitmask: 74,
        accuracy: 99.14,
        pp: 742.5,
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
    expect(ctx.player.countryCode).toBe("TR");
    expect(ctx.score.grade).toBe("SH");
  });

  it("validates TemplateSchema with all 7 layer types", () => {
    const tpl = TemplateSchema.parse({
      id: "hud_default",
      purpose: "video_overlay",
      canvas: { width: 680, height: 240 },
      referenceResolution: { width: 2560, height: 1440 },
      placement: { anchor: "top-left", offsetX: 24, offsetY: 24, scaleWithVideo: true },
      timeline: {
        fadeInStart: 2,
        fadeInDuration: 0.45,
        fadeOutMode: "before_results",
        resultsBeforeEndOffset: 1,
        fadeOutDuration: 0.45
      },
      layers: [
        { id: "bg", type: "beatmap_bg", zIndex: 0, x: 0, y: 0, width: 680, height: 240 },
        { id: "frame", type: "static_png", zIndex: 1, x: 0, y: 0, width: 680, height: 240, src: "assets/frames/hud_placeholder.png" },
        { id: "avatar", type: "image", zIndex: 2, x: 16, y: 16, width: 120, height: 120, skewX: -18, src: "{{player.avatarPath}}", mask: "parallelogram" },
        { id: "flag", type: "flag", zIndex: 3, x: 180, y: 80, width: 36, height: 24, skewX: -18 },
        { id: "nick", type: "text", zIndex: 4, x: 180, y: 20, width: 300, height: 40, text: "{{player.username}}", fontSize: 28 },
        { id: "mods", type: "mod_strip", zIndex: 5, x: 180, y: 140, width: 220, height: 40 },
        { id: "grade", type: "grade_icon", zIndex: 6, x: 560, y: 120, width: 96, height: 96 }
      ]
    });
    expect(tpl.layers).toHaveLength(7);
  });

  it("validates job, settings, manifest, and bootstrap schemas", () => {
    const req = RenderJobRequestSchema.parse({
      jobId: "job_01",
      replayPath: "C:/replays/play.osr",
      outputDir: "C:/out"
    });
    expect(req.platformProfile).toBe("auto");

    const prog = RenderJobProgressSchema.parse({
      jobId: "job_01",
      stage: "danser_pass1",
      percent: 45,
      stagePercent: 90,
      message: "Rendering pass 1",
      timestamp: new Date().toISOString()
    });
    expect(prog.percent).toBe(45);

    const settings = AppSettingsSchema.parse({
      osuSongsDir: "C:/osu/Songs",
      osuSkinsDir: "C:/osu/Skins",
      osuReplaysDir: "C:/osu/Replays",
      danserBinPath: "./bin/danser/danser-cli.exe",
      ffmpegBinPath: "./bin/ffmpeg/ffmpeg.exe",
      ffprobeBinPath: "./bin/ffmpeg/ffprobe.exe",
      renderConfigPath: "./config/Render.json",
      cacheDir: "./workspace/cache",
      outputDir: "./workspace/output"
    });
    expect(settings.beatmapMirrors.length).toBeGreaterThan(0);

    const boot = BootstrapStatusSchema.parse({
      ok: true,
      timestamp: new Date().toISOString(),
      platform: "win32",
      ffmpeg: {
        installed: true,
        ffmpegPath: "bin/ffmpeg/ffmpeg.exe",
        ffprobePath: "bin/ffmpeg/ffprobe.exe",
        version: "7.1",
        nvencSupported: true,
        nvencSmokeTestPassed: true,
        libx264Supported: true
      },
      danser: {
        installed: true,
        binaryPath: "bin/danser/danser-cli.exe",
        capabilitiesPath: "bin/danser/capabilities.json",
        supportedFlags: ["-settings", "-replay", "-out", "-record"]
      },
      osuDirs: {
        source: "local_install",
        songsDir: "C:/osu/Songs",
        skinsDir: "C:/osu/Skins",
        replaysDir: "C:/osu/Replays",
        settingsPath: "workspace/app-settings.json"
      },
      placeholderAssets: {
        generated: true,
        hudFramePath: "assets/frames/hud_placeholder.png",
        thumbnailFramePath: "assets/frames/thumbnail_frame_placeholder.png",
        modCount: 14,
        gradeCount: 8,
        flagCount: 250
      }
    });
    expect(boot.ok).toBe(true);

    expect(RenderManifestSchema).toBeDefined();
  });

  it("rejects path traversal and unsafe characters in TemplateSchema.id", () => {
    const base = {
      purpose: "thumbnail" as const,
      canvas: { width: 1280, height: 720 },
      layers: []
    };
    expect(() => TemplateSchema.parse({ ...base, id: "osuturkiye_thumb-v1.0" })).not.toThrow();
    for (const badId of ["../evil", "..", "foo/bar", "foo\\bar", "a b", "a..b"]) {
      expect(() => TemplateSchema.parse({ ...base, id: badId })).toThrow();
    }
  });
});
