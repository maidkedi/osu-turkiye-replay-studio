import { describe, expect, it } from "vitest";
import {
  buildPythonModeArgs,
  getEngineNameForMode,
  mapEncoderForPythonRenderer,
  parsePythonProgressPercent
} from "../src/py-renderer-runner.js";

describe("py-renderer-runner", () => {
  it("maps game modes to exact R3dWolfie engine names", () => {
    expect(getEngineNameForMode(1)).toBe("osu-taiko-renderer");
    expect(getEngineNameForMode(2)).toBe("osu-catch-renderer");
    expect(getEngineNameForMode(3)).toBe("osu-mania-renderer");
  });

  it("builds valid CLI arguments for taiko, catch, and mania", () => {
    const base = {
      pythonBinPath: "bin/py-runtime/python.exe",
      renderersDir: "bin/py-renderers",
      ffmpegBinDir: "bin/ffmpeg",
      replayPath: "play.osr",
      osuFilePath: "songs/map/diff.osu",
      outputMp4Path: "out.mp4",
      width: 1280,
      height: 720,
      fps: 60,
      encoder: "libx264" as const,
      pp: 412.5,
      starRating: 6.23,
      showResults: false
    };

    const taikoArgs = buildPythonModeArgs({ ...base, gameMode: 1 });
    expect(taikoArgs.slice(0, 2)).toEqual(["-m", "osu_taiko_renderer"]);
    expect(taikoArgs).toContain("--no-results");
    expect(taikoArgs).toContain("--pp");
    expect(taikoArgs).toContain("--sr");

    const catchArgs = buildPythonModeArgs({ ...base, gameMode: 2 });
    expect(catchArgs.slice(0, 2)).toEqual(["-m", "osu_catch_renderer"]);
    expect(catchArgs).toContain("--no-results");

    const maniaArgs = buildPythonModeArgs({ ...base, gameMode: 3 });
    expect(maniaArgs[0]).toBe("-c");
    expect(maniaArgs).toContain("--show-pp");
    expect(maniaArgs).toContain("--no-result-screen");
  });

  it("parses progress percentages and encoder mappings", () => {
    expect(parsePythonProgressPercent("rendering…  42%")).toBe(42);
    expect(parsePythonProgressPercent("Progress: 87.5%")).toBe(87.5);
    expect(parsePythonProgressPercent("initializing gl")).toBeNull();
    expect(mapEncoderForPythonRenderer("h264_nvenc")).toBe("h264_nvenc");
    expect(mapEncoderForPythonRenderer("libx264")).toBe("libx264");
    expect(mapEncoderForPythonRenderer("auto")).toBe("auto");
  });
});
