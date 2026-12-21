import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSettings, RenderContext } from "@osu-render/contracts";

const spawnedCalls: string[][] = [];

vi.mock("node:child_process", async () => {
  const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  return {
    ...actual,
    spawn: vi.fn((cmd: string, args: string[] = [], opts?: Record<string, unknown>) => {
      if (cmd === "mock-ffmpeg-fallback") {
        spawnedCalls.push(args);
        const child = new EventEmitter() as EventEmitter & {
          pid: number;
          stdout: EventEmitter;
          stderr: EventEmitter;
          kill: () => boolean;
          exitCode: number | null;
          signalCode: string | null;
        };
        child.pid = 99999;
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.kill = () => true;
        child.exitCode = null;
        child.signalCode = null;
        const isNvenc = args.includes("h264_nvenc");
        queueMicrotask(() => {
          if (isNvenc) {
            child.stderr.emit("data", Buffer.from("Cannot load nvcuda.dll"));
            child.exitCode = 1;
            child.emit("close", 1);
          } else {
            child.stdout.emit("data", Buffer.from("progress=end\n"));
            child.exitCode = 0;
            child.emit("close", 0);
          }
        });
        return child as unknown as ReturnType<typeof actual.spawn>;
      }
      return actual.spawn(cmd, args, opts as Parameters<typeof actual.spawn>[2]);
    })
  };
});

import {
  buildFfmpegVersusArgs,
  executeRenderJob,
  probeNvencSupport,
  runFfmpegOverlayPass
} from "../src/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");

describe("Audit Wave C hardening", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    spawnedCalls.length = 0;
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("RE-1: runFfmpegOverlayPass falls back from h264_nvenc to libx264 when allowEncoderFallback is true", async () => {
    const used = await runFfmpegOverlayPass({
      ffmpegPath: "mock-ffmpeg-fallback",
      inputVideoPath: "in.mp4",
      outputVideoPath: "out.mp4",
      videoDurationSec: 10,
      videoWidth: 1920,
      videoHeight: 1080,
      overlays: [],
      encoder: "h264_nvenc",
      allowEncoderFallback: true
    });

    expect(used).toBe("libx264");
    expect(spawnedCalls).toHaveLength(2);
    expect(spawnedCalls[0]).toContain("h264_nvenc");
    expect(spawnedCalls[1]).toContain("libx264");
  });

  it("RE-1: probeNvencSupport returns false when ffmpeg binary does not exist", async () => {
    const ok = await probeNvencSupport(path.join(REPO_ROOT, "nonexistent-ffmpeg-binary"));
    expect(ok).toBe(false);
  });

  it("RE-2: executeRenderJob cleans up _tmp_<jobId> if preparation throws on missing hudTemplatePath", async () => {
    const workDir = await mkdtemp(path.join(os.tmpdir(), "wavec-re2-"));
    tempDirs.push(workDir);
    const fakeReplay = path.join(workDir, "fake.osr");
    const fakeOsu = path.join(workDir, "map.osu");
    await writeFile(fakeReplay, "dummy");
    await writeFile(fakeOsu, "osu file format v14\n");

    const contextOverride: RenderContext = {
      player: {
        userId: 1,
        username: "testplayer",
        avatarPath: null,
        countryCode: "TR",
        globalRank: 100,
        countryRank: 10
      },
      beatmap: {
        md5: "00000000000000000000000000000000",
        beatmapId: 1,
        beatmapSetId: 1,
        artist: "Artist",
        title: "Title",
        version: "Diff",
        creator: "Mapper",
        backgroundPath: null,
        starRating: 5.5,
        osuFilePath: fakeOsu
      },
      score: {
        mods: [],
        modsBitmask: 0,
        accuracy: 99,
        pp: 300,
        maxCombo: 500,
        n300: 300,
        n100: 1,
        n50: 0,
        nMiss: 0,
        grade: "S",
        totalScore: 1000000
      },
      custom: { message: "", skinPath: null, profileOverride: null }
    };

    const settings: AppSettings = {
      osuSongsDir: workDir,
      osuSkinsDir: workDir,
      osuReplaysDir: workDir,
      danserBinPath: path.join(REPO_ROOT, "bin", "danser", "danser-cli.exe"),
      ffmpegBinPath: path.join(REPO_ROOT, "bin", "ffmpeg", "ffmpeg.exe"),
      ffprobeBinPath: path.join(REPO_ROOT, "bin", "ffmpeg", "ffprobe.exe"),
      renderConfigPath: path.join(REPO_ROOT, "config", "Render.json"),
      cacheDir: path.join(workDir, "cache"),
      outputDir: workDir,
      beatmapMirrors: ["https://osu.direct/api/d"],
      preferredEncoder: "libx264",
      osuApi: { clientId: null, clientSecret: null }
    };

    await expect(
      executeRenderJob({
        request: {
          jobId: "cleanup-fail-1",
          replayPath: fakeReplay,
          skinPath: null,
          osuFilePath: fakeOsu,
          outputDir: workDir,
          hudTemplatePath: path.join(workDir, "does-not-exist-hud.json"),
          extraOverlays: [],
          customMessage: "",
          profileOverride: null,
          platformProfile: "linux_x264"
        },
        settings,
        assetsRoot: path.join(REPO_ROOT, "assets"),
        contextOverride
      })
    ).rejects.toThrow();

    expect(existsSync(path.join(workDir, "_tmp_cleanup-fail-1"))).toBe(false);
  });

  it("RE-3: buildFfmpegVersusArgs mutes right Python audio in stereo_hitsounds mode", () => {
    const args = buildFfmpegVersusArgs({
      leftVideoPath: "left.mp4",
      rightVideoPath: "right.mp4",
      overlayPngPath: "overlay.png",
      outputVideoPath: "out.mp4",
      totalDurationSec: 30,
      width: 1920,
      height: 1080,
      slots: {
        left: { x: 30, y: 202, width: 900, height: 676, cutoutY: 202, cutoutH: 676, radius: 16 },
        right: { x: 990, y: 202, width: 900, height: 676, cutoutY: 202, cutoutH: 676, radius: 16 }
      },
      audioMode: "stereo_hitsounds",
      hasLeftAudio: true,
      hasRightAudio: true,
      muteRightAudio: true
    });

    const fcIdx = args.indexOf("-filter_complex");
    const fc = fcIdx >= 0 ? args[fcIdx + 1] : "";
    expect(fc).not.toContain("amix");
    expect(args).toContain("1:a?");
  });
});
