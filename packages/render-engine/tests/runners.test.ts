import { describe, it, expect, beforeAll, afterAll } from "vitest";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";

import { buildDanserCliArgs, buildDanserEnv, parseDanserProgressLine } from "../src/danser-runner.js";
import { computeOverlayPosition, buildFfmpegOverlayArgs, parseFfmpegProgressChunk } from "../src/ffmpeg-compositor.js";
import { probeVideoInfo } from "../src/timing.js";

const ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const BIN_DIR = path.join(ROOT, "bin");
const FFMPEG_EXE = path.join(BIN_DIR, "ffmpeg", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
const FFPROBE_EXE = path.join(BIN_DIR, "ffmpeg", process.platform === "win32" ? "ffprobe.exe" : "ffprobe");

describe("buildDanserCliArgs", () => {
  it("includes required flags matching capabilities.json", () => {
    const args = buildDanserCliArgs({
      settingsName: "auto_job1",
      replayPath: "/replays/test.osr",
      outBaseName: "out_video",
      extraArgs: []
    });

    expect(args).toContain("-noupdatecheck");
    expect(args).toContain("-preciseprogress");
    expect(args).toContain("-settings=auto_job1");
    expect(args).toContain("-replay=/replays/test.osr");
    expect(args).toContain("-out=out_video");
    expect(args).not.toContain("-nodbcheck");
  });

  it("includes -nodbcheck when nodbcheck is true", () => {
    const args = buildDanserCliArgs({
      settingsName: "auto_job1",
      replayPath: "/replays/test.osr",
      outBaseName: "out_video",
      nodbcheck: true,
      extraArgs: []
    });

    expect(args).toContain("-nodbcheck");
  });

  it("appends extra args at the end", () => {
    const args = buildDanserCliArgs({
      settingsName: "s",
      replayPath: "r.osr",
      outBaseName: "o",
      extraArgs: ["-custom-flag"]
    });

    expect(args[args.length - 1]).toBe("-custom-flag");
  });
});

describe("buildDanserEnv", () => {
  it("prepends ffmpegDir to PATH and danserDir to LD_LIBRARY_PATH on Linux", () => {
    const env = buildDanserEnv(
      "/opt/ffmpeg",
      "/home/user/.local/share/OsuTurkiyeReplayStudio/workspace/danser-runtime",
      "linux",
      { PATH: "/usr/bin", LD_LIBRARY_PATH: "/usr/lib" }
    );

    expect(env.PATH).toBe("/opt/ffmpeg:/usr/bin");
    expect(env.LD_LIBRARY_PATH).toBe(
      "/home/user/.local/share/OsuTurkiyeReplayStudio/workspace/danser-runtime:/usr/lib"
    );
  });

  it("sets LD_LIBRARY_PATH cleanly when previously unset on Linux", () => {
    const env = buildDanserEnv("/opt/ffmpeg", "/opt/danser", "linux", { PATH: "/usr/bin" });
    expect(env.LD_LIBRARY_PATH).toBe("/opt/danser");
  });
});

describe("parseDanserProgressLine", () => {
  it('extracts 42 from "Progress: 42%"', () => {
    expect(parseDanserProgressLine("Progress: 42%")).toBe(42);
  });

  it('extracts 78.5 from "Rendering: 78.5%, Speed: 2.1x"', () => {
    expect(parseDanserProgressLine("Rendering: 78.5%, Speed: 2.1x")).toBe(78.5);
  });

  it('extracts 100 from "100%"', () => {
    expect(parseDanserProgressLine("100%")).toBe(100);
  });

  it("returns null for non-progress lines", () => {
    expect(parseDanserProgressLine("Loading beatmap...")).toBeNull();
    expect(parseDanserProgressLine("Skin loaded OK")).toBeNull();
    expect(parseDanserProgressLine("")).toBeNull();
  });
});

describe("computeOverlayPosition", () => {
  const video = { width: 2560, height: 1440 };
  const overlay = { width: 680, height: 240 };

  function pos(anchor: string, offsetX = 0, offsetY = 0) {
    return computeOverlayPosition(video, overlay, {
      anchor: anchor as any,
      offsetX,
      offsetY,
      scaleWithVideo: true
    });
  }

  it("top-left", () => {
    expect(pos("top-left")).toEqual({ x: 0, y: 0 });
    expect(pos("top-left", 10, 20)).toEqual({ x: 10, y: 20 });
  });

  it("top-right", () => {
    expect(pos("top-right")).toEqual({ x: 2560 - 680, y: 0 });
    expect(pos("top-right", 10, 20)).toEqual({ x: 2560 - 680 - 10, y: 20 });
  });

  it("bottom-left", () => {
    expect(pos("bottom-left")).toEqual({ x: 0, y: 1440 - 240 });
    expect(pos("bottom-left", 10, 20)).toEqual({ x: 10, y: 1440 - 240 - 20 });
  });

  it("bottom-right", () => {
    expect(pos("bottom-right")).toEqual({ x: 2560 - 680, y: 1440 - 240 });
    expect(pos("bottom-right", 10, 20)).toEqual({ x: 2560 - 680 - 10, y: 1440 - 240 - 20 });
  });

  it("center", () => {
    const expected = {
      x: Math.round((2560 - 680) / 2),
      y: Math.round((1440 - 240) / 2)
    };
    expect(pos("center")).toEqual(expected);
    expect(pos("center", 5, -5)).toEqual({ x: expected.x + 5, y: expected.y - 5 });
  });
});

describe("buildFfmpegOverlayArgs", () => {
  const baseOpts = {
    inputVideoPath: "input.mp4",
    outputVideoPath: "output.mp4",
    videoDurationSec: 120,
    videoWidth: 2560,
    videoHeight: 1440,
    fps: 60,
    overlays: [
      {
        pngPath: "hud.png",
        width: 680,
        height: 240,
        placement: { anchor: "top-left" as const, offsetX: 10, offsetY: 10, scaleWithVideo: true },
        timing: {
          videoDurationSec: 120,
          fadeInStart: 2.0,
          fadeInDuration: 0.45,
          fadeOutStart: 115.0,
          fadeOutDuration: 0.45,
          hudEnd: 115.0,
          resultsOffset: 5.0
        }
      },
      {
        pngPath: "thumb.png",
        width: 320,
        height: 180,
        placement: { anchor: "bottom-right" as const, offsetX: 0, offsetY: 0, scaleWithVideo: true },
        timing: {
          videoDurationSec: 120,
          fadeInStart: 0,
          fadeInDuration: 0.3,
          fadeOutStart: 119.7,
          fadeOutDuration: 0.3,
          hudEnd: 120.0,
          resultsOffset: 0
        }
      }
    ]
  };

  it("includes -loop 1 for each overlay", () => {
    const args = buildFfmpegOverlayArgs(baseOpts);
    const loopCount = args.filter((a) => a === "-loop").length;
    expect(loopCount).toBe(2);
    expect(args).toContain("1");
  });

  it("builds correct filter_complex with fade and overlay chains", () => {
    const args = buildFfmpegOverlayArgs(baseOpts);
    const fcIndex = args.indexOf("-filter_complex");
    expect(fcIndex).toBeGreaterThan(-1);
    const fc = args[fcIndex + 1];

    expect(fc).toContain("format=rgba,fade=t=in:st=2.0000:d=0.4500:alpha=1,fade=t=out:st=115.0000:d=0.4500:alpha=1");
    expect(fc).toContain("overlay=x=10:y=10:eof_action=pass:enable='between(t,2.0000,115.0000)'");
    expect(fc).toContain("format=yuv420p[vout]");
  });

  it("uses h264_nvenc encoder args by default", () => {
    const args = buildFfmpegOverlayArgs({ ...baseOpts, encoder: "h264_nvenc" });
    expect(args).toContain("-c:v");
    expect(args[args.indexOf("-c:v") + 1]).toBe("h264_nvenc");
    expect(args).toContain("-preset");
    expect(args[args.indexOf("-preset") + 1]).toBe("p7");
    expect(args).toContain("-profile:v");
    expect(args).toContain("high");
    expect(args).toContain("-rc");
    expect(args).toContain("vbr");
    expect(args).toContain("-cq");
    expect(args).toContain("22");
    expect(args).toContain("-b:v");
    expect(args).toContain("0");
  });

  it("uses libx264 encoder args", () => {
    const args = buildFfmpegOverlayArgs({ ...baseOpts, encoder: "libx264" });
    expect(args[args.indexOf("-c:v") + 1]).toBe("libx264");
    expect(args[args.indexOf("-preset") + 1]).toBe("faster");
    expect(args).toContain("-crf");
    expect(args).toContain("22");
  });

  it("includes audio copy, faststart, and progress pipe", () => {
    const args = buildFfmpegOverlayArgs(baseOpts);
    expect(args).toContain("-c:a");
    expect(args[args.indexOf("-c:a") + 1]).toBe("copy");
    expect(args).toContain("-movflags");
    expect(args).toContain("+faststart");
    expect(args).toContain("-progress");
    expect(args).toContain("pipe:1");
  });
});

describe("parseFfmpegProgressChunk", () => {
  it('parses out_time_us=7500000 with totalDurationSec=15 -> 50', () => {
    expect(parseFfmpegProgressChunk("out_time_us=7500000\nspeed=1.2x", 15)).toBe(50);
  });

  it('returns 100 for progress=end', () => {
    expect(parseFfmpegProgressChunk("progress=end\nout_time=00:00:15.000000", 15)).toBe(100);
  });

  it("returns null for unrelated lines", () => {
    expect(parseFfmpegProgressChunk("frame=123 fps=60 q=-1.0", 15)).toBeNull();
  });
});

describe("probeVideoInfo (integration)", () => {
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "osu-render-test-"));
    const testVideoPath = path.join(tmpDir, "test_1.5s.mp4");

    // Generate a tiny 1.5s test video using ffmpeg testsrc2
    const { spawn } = await import("node:child_process");
    await new Promise<void>((resolve, reject) => {
      const child = spawn(FFMPEG_EXE, [
        "-hide_banner", "-y",
        "-f", "lavfi",
        "-i", "testsrc2=size=320x180:rate=30:duration=1.5",
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-pix_fmt", "yuv420p",
        testVideoPath
      ], { shell: false, windowsHide: true });

      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited with code ${code}`));
      });
    });
  });

  afterAll(async () => {
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("probes generated test video correctly", async () => {
    const testVideoPath = path.join(tmpDir, "test_1.5s.mp4");
    const info = await probeVideoInfo(FFPROBE_EXE, testVideoPath);

    expect(info.width).toBe(320);
    expect(info.height).toBe(180);
    expect(info.fps).toBe(30);
    expect(info.durationSec).toBeGreaterThan(1.4);
    expect(info.durationSec).toBeLessThan(1.6);
  });
});
