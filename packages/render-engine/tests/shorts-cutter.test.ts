import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createInitialShortsSegments,
  getShortsTotalDuration,
  reorderShortsSegments,
  rippleDeleteShortsSegment,
  splitShortsSegmentAt,
  timelineToSourcePosition,
  trimShortsSegmentEdge,
  trimShortsToPlayhead
} from "../src/shorts-timeline.js";
import { exportShortsCut } from "../src/shorts-exporter.js";
import { probeVideoInfo } from "../src/timing.js";

describe("shorts-timeline pure operations", () => {
  it("creates initial segment covering source duration", () => {
    expect(createInitialShortsSegments(45.6789)).toEqual([
      { id: "seg_1", sourceIn: 0, sourceOut: 45.679 }
    ]);
  });

  it("splits a segment at a valid timestamp and rejects too-short halves", () => {
    const init = createInitialShortsSegments(10);
    const split = splitShortsSegmentAt(init, 4, 0.25);
    expect(split).toHaveLength(2);
    expect(split[0]!.sourceOut).toBeCloseTo(4, 3);
    expect(split[1]!.sourceIn).toBeCloseTo(4, 3);
    expect(getShortsTotalDuration(split)).toBeCloseTo(10, 3);

    const unchanged = splitShortsSegmentAt(init, 0.1, 0.25);
    expect(unchanged).toHaveLength(1);
  });

  it("ripple deletes middle segment and refuses deleting the last one", () => {
    let segs = createInitialShortsSegments(12);
    segs = splitShortsSegmentAt(segs, 4);
    segs = splitShortsSegmentAt(segs, 8);
    expect(segs).toHaveLength(3);

    const afterDelete = rippleDeleteShortsSegment(segs, segs[1]!.id);
    expect(afterDelete).toHaveLength(2);
    expect(getShortsTotalDuration(afterDelete)).toBeCloseTo(8, 3);

    const single = [{ id: "seg_1", sourceIn: 0, sourceOut: 5 }];
    expect(rippleDeleteShortsSegment(single, "seg_1")).toHaveLength(1);
  });

  it("trims segment edges with clamping and minLen", () => {
    const segs = [{ id: "seg_1", sourceIn: 2, sourceOut: 10 }];
    expect(trimShortsSegmentEdge(segs, "seg_1", "in", -5, 12)[0]!.sourceIn).toBe(0);
    expect(trimShortsSegmentEdge(segs, "seg_1", "in", 9.95, 12, 0.25)[0]!.sourceIn).toBe(9.75);
    expect(trimShortsSegmentEdge(segs, "seg_1", "out", 50, 12)[0]!.sourceOut).toBe(12);
    expect(trimShortsSegmentEdge(segs, "seg_1", "out", 1, 12, 0.25)[0]!.sourceOut).toBe(2.25);
  });

  it("maps timeline positions and trims to playhead across segments", () => {
    const segs = [
      { id: "seg_1", sourceIn: 2, sourceOut: 5 },
      { id: "seg_2", sourceIn: 10, sourceOut: 15 }
    ];
    const hit = timelineToSourcePosition(segs, 5);
    expect(hit?.segmentIndex).toBe(1);
    expect(hit?.sourceSec).toBeCloseTo(12, 3);

    const headTrimmed = trimShortsToPlayhead(segs, 5, "in");
    expect(headTrimmed[1]!.sourceIn).toBeCloseTo(12, 3);
    const tailTrimmed = trimShortsToPlayhead(segs, 1.5, "out");
    expect(tailTrimmed[0]!.sourceOut).toBeCloseTo(3.5, 3);
  });

  it("reorders segments safely and ignores invalid indices", () => {
    const segs = [
      { id: "seg_1", sourceIn: 0, sourceOut: 2 },
      { id: "seg_2", sourceIn: 5, sourceOut: 8 }
    ];
    expect(reorderShortsSegments(segs, 0, 1).map((s) => s.id)).toEqual(["seg_2", "seg_1"]);
    expect(reorderShortsSegments(segs, 0, 9).map((s) => s.id)).toEqual(["seg_1", "seg_2"]);
  });
});

describe("exportShortsCut FFmpeg E2E", () => {
  it("cuts two segments and appends blurred outro transition", async () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../..");
    const ffmpegBin = path.join(repoRoot, "bin", "ffmpeg", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
    const ffprobeBin = path.join(repoRoot, "bin", "ffmpeg", process.platform === "win32" ? "ffprobe.exe" : "ffprobe");
    if (!existsSync(ffmpegBin) || !existsSync(ffprobeBin)) {
      return;
    }

    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "osu-shorts-test-"));
    try {
      const srcPath = path.join(tmpDir, "source.mp4");
      const outPath = path.join(tmpDir, "short_out.mp4");
      const f1Path = path.join(tmpDir, "f_gameplay.png");
      const f2Path = path.join(tmpDir, "f_outro.png");

      execFileSync(
        ffmpegBin,
        [
          "-y",
          "-f", "lavfi", "-i", "testsrc=size=540x960:rate=30:duration=8",
          "-f", "lavfi", "-i", "sine=frequency=440:duration=8",
          "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
          "-c:a", "aac", "-shortest",
          srcPath
        ],
        { stdio: "ignore" }
      );

      const res = await exportShortsCut({
        inputVideoPath: srcPath,
        outputVideoPath: outPath,
        ffmpegBinPath: ffmpegBin,
        ffprobeBinPath: ffprobeBin,
        assetsRoot: path.join(repoRoot, "assets"),
        segments: [
          { id: "seg_1", sourceIn: 1.0, sourceOut: 3.5 },
          { id: "seg_2", sourceIn: 5.0, sourceOut: 8.0 }
        ],
        outro: {
          enabled: true,
          durationSec: 2.0,
          blurSigma: 20,
          fadeAudioSec: 0.7,
          line1: "Kapışmanın devamı",
          accentText: "YouTube",
          line2Suffix: "kanalımızda!"
        },
        preferredEncoder: "libx264"
      });

      expect(existsSync(res.outputVideoPath)).toBe(true);
      expect(res.width).toBe(540);
      expect(res.height).toBe(960);
      expect(Math.abs(res.durationSec - 5.5)).toBeLessThan(0.4);

      const probed = await probeVideoInfo(ffprobeBin, outPath);
      expect(probed.hasAudio).toBe(true);

      execFileSync(ffmpegBin, ["-y", "-ss", "1.0", "-i", outPath, "-frames:v", "1", f1Path], { stdio: "ignore" });
      execFileSync(ffmpegBin, ["-y", "-ss", "4.9", "-i", outPath, "-frames:v", "1", f2Path], { stdio: "ignore" });
      const b1 = await readFile(f1Path);
      const b2 = await readFile(f2Path);
      expect(Buffer.compare(b1, b2)).not.toBe(0);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  }, 30_000);
});
