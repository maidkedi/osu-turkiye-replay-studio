import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "vitest";
import { fileURLToPath } from "node:url";
import { getVersusVideoSlots } from "@osu-render/composer";
import type { AppSettings, VersusRenderContext } from "@osu-render/contracts";
import {
  buildFfmpegVersusArgs,
  createPatchedDanserConfig,
  executeVersusRenderJob,
  probeVideoInfo,
  stageSingleBeatmapSongsDir
} from "../src/index.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const FFMPEG_BIN = path.join(REPO_ROOT, "bin", "ffmpeg", "ffmpeg.exe");
const FFPROBE_BIN = path.join(REPO_ROOT, "bin", "ffmpeg", "ffprobe.exe");
const ASSETS_ROOT = path.join(REPO_ROOT, "assets");
const RENDER_CONFIG = path.join(REPO_ROOT, "config", "Render.json");

describe("versus render engine", () => {
  it("builds FFmpeg args for left, right, and stereo_hitsounds audio modes", () => {
    const slots = getVersusVideoSlots({ width: 1920, height: 1080 });
    const base = {
      leftVideoPath: "left.mp4",
      rightVideoPath: "right.mp4",
      overlayPngPath: "overlay.png",
      outputVideoPath: "out.mp4",
      totalDurationSec: 12.5,
      width: 1920,
      height: 1080,
      fps: 60,
      slots,
      hasLeftAudio: true,
      hasRightAudio: true,
      encoder: "libx264" as const
    };

    const leftArgs = buildFfmpegVersusArgs({ ...base, audioMode: "left" });
    assert.ok(leftArgs.includes("1:a?"));
    assert.ok(leftArgs.includes("copy"));

    const rightArgs = buildFfmpegVersusArgs({ ...base, audioMode: "right" });
    assert.ok(rightArgs.includes("2:a?"));

    const stereoArgs = buildFfmpegVersusArgs({ ...base, audioMode: "stereo_hitsounds" });
    const fc = stereoArgs[stereoArgs.indexOf("-filter_complex") + 1] ?? "";
    assert.ok(fc.includes("amix=inputs=2"));
    assert.ok(fc.includes("pan=stereo"));
    assert.ok(fc.includes("eof_action=repeat"));
    assert.ok(fc.includes("repeatlast=1"));
    assert.ok(!stereoArgs.includes("-loop"));
  });

  it("stages single beatmap safely and applies fast danser patch defaults", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "osu-stage-fast-"));
    try {
      const realMapDir = path.join(tmpDir, "real_songs", "2549131 End of an Era");
      await (await import("node:fs/promises")).mkdir(realMapDir, { recursive: true });
      const osuPath = path.join(realMapDir, "map.osu");
      await writeFile(osuPath, "[General]\nMode: 0\n", "utf8");
      const sbPath = path.join(realMapDir, "sb", "bg.png");
      await (await import("node:fs/promises")).mkdir(path.dirname(sbPath), { recursive: true });
      await writeFile(sbPath, "png", "utf8");

      const stageTemp = path.join(tmpDir, "job_tmp");
      const staged = await stageSingleBeatmapSongsDir(osuPath, stageTemp, path.join(tmpDir, "real_songs"));
      assert.equal(staged.staged, true);
      const stagedMapDir = path.join(staged.songsDir, "2549131 End of an Era");
      assert.ok(existsSync(path.join(stagedMapDir, "map.osu")));
      assert.ok(existsSync(path.join(stagedMapDir, "sb", "bg.png")));
      // danser-go dizin kısayollarının (junction/symlink) içine girmez: klasör gerçek olmalı.
      const { lstat } = await import("node:fs/promises");
      assert.equal((await lstat(stagedMapDir)).isSymbolicLink(), false);
      assert.equal((await lstat(stagedMapDir)).isDirectory(), true);

      await staged.cleanup();
      assert.ok(!existsSync(staged.songsDir));
      // Original beatmap files MUST remain untouched after staging cleanup.
      assert.ok(existsSync(osuPath));
      assert.equal(await readFile(osuPath, "utf8"), "[General]\nMode: 0\n");
      assert.ok(existsSync(sbPath));

      // Output folder inside the map folder: the temp folder must not be staged into itself.
      const nestedTemp = path.join(realMapDir, "_tmp_job");
      const nested = await stageSingleBeatmapSongsDir(osuPath, nestedTemp, path.join(tmpDir, "real_songs"));
      const nestedMapDir = path.join(nested.songsDir, "2549131 End of an Era");
      assert.equal(nested.staged, true);
      assert.ok(existsSync(path.join(nestedMapDir, "map.osu")));
      assert.ok(!existsSync(path.join(nestedMapDir, "_tmp_job")));
      await nested.cleanup();

      const patched = await createPatchedDanserConfig({
        jobId: "fast_defaults",
        baseRenderConfigPath: RENDER_CONFIG,
        danserDir: tmpDir,
        osuSongsDir: tmpDir,
        osuSkinsDir: tmpDir,
        osuReplaysDir: tmpDir,
        tempOutputDir: tmpDir,
        platformProfile: "windows_nvenc"
      });
      try {
        const gen = patched.rawConfig.General as Record<string, unknown>;
        const rec = patched.rawConfig.Recording as Record<string, Record<string, unknown>>;
        assert.equal(gen.DiscordPresenceOn, false);
        assert.equal(gen.UnpackOszFiles, false);
        assert.equal(rec.h264_nvenc?.Preset, "p4");
      } finally {
        await patched.cleanup();
      }
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("repositions right-side Danser HUD elements (PPCounter, HitCounter, StrainGraph) for 4:3 unless overridden", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "osu-patch-43-"));
    try {
      const patched = await createPatchedDanserConfig({
        jobId: "align_43",
        baseRenderConfigPath: RENDER_CONFIG,
        danserDir: tmpDir,
        osuSongsDir: tmpDir,
        osuSkinsDir: tmpDir,
        osuReplaysDir: tmpDir,
        tempOutputDir: tmpDir,
        resolutionOverride: { width: 900, height: 676, fps: 60 },
        danserOverrides: {
          Playfield: { Background: { Dim: { Normal: 0.95 } } }
        }
      });
      try {
        const gp = patched.rawConfig.Gameplay as Record<string, Record<string, unknown>>;
        const ppX = Number(gp.PPCounter?.XPosition);
        const hitX = Number(gp.HitCounter?.XPosition);
        const strainX = Number(gp.StrainGraph?.XPosition);
        // 4:3 virtual width for 900x676 is 768 * (900/676) ≈ 1022.5
        assert.ok(ppX >= 1005 && ppX <= 1020, `Expected PPCounter XPosition inside 4:3 right edge, got ${ppX}`);
        assert.ok(hitX >= 1008 && hitX <= 1022, `Expected HitCounter XPosition inside 4:3 right edge, got ${hitX}`);
        assert.ok(strainX >= 1010 && strainX <= 1023, `Expected StrainGraph XPosition inside 4:3 right edge, got ${strainX}`);
        const pf = patched.rawConfig.Playfield as Record<string, Record<string, Record<string, unknown>>>;
        assert.equal(pf.Background?.Dim?.Normal, 0.95);
      } finally {
        await patched.cleanup();
      }

      // Explicit XPosition override must take precedence over automatic 4:3 adjustment
      const custom = await createPatchedDanserConfig({
        jobId: "align_43_override",
        baseRenderConfigPath: RENDER_CONFIG,
        danserDir: tmpDir,
        osuSongsDir: tmpDir,
        osuSkinsDir: tmpDir,
        osuReplaysDir: tmpDir,
        tempOutputDir: tmpDir,
        resolutionOverride: { width: 900, height: 676, fps: 60 },
        danserOverrides: {
          Gameplay: { PPCounter: { XPosition: 888, Show: false } }
        }
      });
      try {
        const gp = custom.rawConfig.Gameplay as Record<string, Record<string, unknown>>;
        assert.equal(gp.PPCounter?.XPosition, 888);
        assert.equal(gp.PPCounter?.Show, false);
      } finally {
        await custom.cleanup();
      }
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("composites two synthetic 4:3 videos of different lengths with stereo hitsounds", async () => {
    if (!existsSync(FFMPEG_BIN) || !existsSync(FFPROBE_BIN)) {
      return;
    }

    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "osu-1v1-e2e-"));
    try {
      const leftMp4 = path.join(tmpDir, "left.mp4");
      const rightMp4 = path.join(tmpDir, "right.mp4");
      const outDir = path.join(tmpDir, "out");
      const dummyOsr = path.join(tmpDir, "dummy.osr");
      await writeFile(dummyOsr, Buffer.alloc(4));

      // Create 1.5s left video (red) and 2.5s right video (blue) at 900x676 30fps with sine audio
      for (const [file, color, dur, freq] of [
        [leftMp4, "red", "1.5", "440"],
        [rightMp4, "blue", "2.5", "660"]
      ] as const) {
        const res = spawnSync(
          FFMPEG_BIN,
          [
            "-hide_banner", "-y",
            "-f", "lavfi", "-i", `color=c=${color}:s=900x676:r=30:d=${dur}`,
            "-f", "lavfi", "-i", `sine=frequency=${freq}:duration=${dur}`,
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-shortest",
            file
          ],
          { stdio: "pipe" }
        );
        assert.equal(res.status, 0, `Synthetic video generation failed: ${res.stderr.toString()}`);
      }

      const mkCtx = (username: string, gr: number, cr: number) => ({
        player: {
          userId: gr,
          username,
          avatarPath: null,
          countryCode: "TR",
          globalRank: gr,
          countryRank: cr,
          playstyle: ["keyboard", "mouse"] as ("keyboard" | "mouse")[]
        },
        beatmap: {
          md5: "abc123",
          beatmapId: 1,
          beatmapSetId: 1,
          artist: "Artist",
          title: "Track",
          version: "Hard",
          creator: "Mapper",
          backgroundPath: null,
          starRating: 6.5,
          osuFilePath: "map.osu",
          bpm: 180,
          cs: 4,
          ar: 9,
          od: 8,
          hp: 5
        },
        score: {
          mods: ["HD"],
          modsBitmask: 8,
          accuracy: 99.1,
          pp: 320,
          maxCombo: 450,
          n300: 100,
          n100: 1,
          n50: 0,
          nMiss: 0,
          grade: "S" as const,
          totalScore: 1000000
        },
        custom: { message: "", skinPath: null, profileOverride: null }
      });

      const vsCtx: VersusRenderContext = {
        left: {
          context: mkCtx("p1", 100, 5),
          replayPath: dummyOsr,
          skinPath: null,
          playstyle: ["keyboard", "mouse"],
          replayDateText: "01/01/2026"
        },
        right: {
          context: mkCtx("p2", 200, 10),
          replayPath: dummyOsr,
          skinPath: null,
          playstyle: ["tablet", "keyboard"],
          replayDateText: "02/01/2026"
        },
        statsSource: "left",
        beatmapStats: { starRating: 6.5, bpm: 180, cs: 4, ar: 9, od: 8, hp: 5, mods: ["HD"] },
        backgroundPreset: "osutr_default",
        customBackgroundPath: null,
        resolution: { width: 1920, height: 1080, fps: 30 }
      };

      const settings: AppSettings = {
        osuSongsDir: tmpDir,
        osuSkinsDir: tmpDir,
        osuReplaysDir: tmpDir,
        danserBinPath: path.join(tmpDir, "danser.exe"),
        ffmpegBinPath: FFMPEG_BIN,
        ffprobeBinPath: FFPROBE_BIN,
        renderConfigPath: RENDER_CONFIG,
        cacheDir: tmpDir,
        outputDir: outDir,
        beatmapMirrors: ["https://catboy.best/d"],
        preferredEncoder: "libx264",
        osuApi: { clientId: null, clientSecret: null }
      };

      const manifest = await executeVersusRenderJob({
        request: {
          jobId: "test_1v1_e2e",
          leftReplayPath: dummyOsr,
          rightReplayPath: dummyOsr,
          leftSkinPath: null,
          rightSkinPath: null,
          osuFilePath: null,
          outputDir: outDir,
          audioMode: "stereo_hitsounds",
          statsSource: "left",
          backgroundPreset: "osutr_default",
          customBackgroundPath: null,
          resolution: { width: 1920, height: 1080, fps: 30 },
          platformProfile: "linux_x264"
        },
        settings,
        assetsRoot: ASSETS_ROOT,
        leftRawVideoOverridePath: leftMp4,
        rightRawVideoOverridePath: rightMp4,
        contextOverride: vsCtx
      });

      assert.ok(existsSync(manifest.outputs.finalVideoPath));
      assert.ok(existsSync(manifest.outputs.hudPngPath));
      assert.ok(existsSync(manifest.outputs.thumbnailPngPath));
      assert.ok(existsSync(manifest.outputs.manifestPath));

      const info = await probeVideoInfo(FFPROBE_BIN, manifest.outputs.finalVideoPath);
      assert.equal(info.width, 1920);
      assert.equal(info.height, 1080);
      assert.equal(info.hasAudio, true);
      assert.ok(info.durationSec >= 2.4, `Expected duration >= 2.4s, got ${info.durationSec}`);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
