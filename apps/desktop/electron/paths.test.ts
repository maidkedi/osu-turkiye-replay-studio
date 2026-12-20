import path from "node:path";
import os from "node:os";
import { describe, expect, it } from "vitest";
import { buildDefaultSettings, getAppRoots } from "./paths.js";

describe("paths Linux portability", () => {
  it("routes packaged Linux dataRoot to XDG data dir and writable danser-runtime", () => {
    const roots = getAppRoots({
      isPackaged: true,
      platform: "linux",
      execPath: "/tmp/.mount_Osu/OsuReplayStudio",
      resourcesPath: "/tmp/.mount_Osu/resources"
    });

    const expectedBase = path.join(
      process.env.XDG_DATA_HOME?.trim() || path.join(os.homedir(), ".local", "share"),
      "OsuTurkiyeReplayStudio"
    );

    expect(roots.dataRoot).toBe(expectedBase);
    expect(roots.dataRoot).not.toContain(".mount_Osu");
    expect(roots.danserRuntimeDir).toBe(path.join(expectedBase, "workspace", "danser-runtime"));

    const defaults = buildDefaultSettings(roots, "linux");
    expect(defaults.danserBinPath).toBe(path.join(roots.danserRuntimeDir, "danser-cli"));
    expect(defaults.ffmpegBinPath).toBe(path.join(roots.binRoot, "ffmpeg", "ffmpeg"));
    expect(defaults.ffprobeBinPath).toBe(path.join(roots.binRoot, "ffmpeg", "ffprobe"));
    expect(defaults.preferredEncoder).toBe("libx264");
  });

  it("preserves Windows packaged dataRoot beside executable", () => {
    const roots = getAppRoots({
      isPackaged: true,
      platform: "win32",
      execPath: "C:\\App\\OsuReplayStudio.exe",
      resourcesPath: "C:\\App\\resources"
    });

    expect(roots.dataRoot).toBe(path.join(path.dirname("C:\\App\\OsuReplayStudio.exe"), "data"));
    expect(roots.danserRuntimeDir).toBe(path.join(roots.binRoot, "danser"));

    const defaults = buildDefaultSettings(roots, "win32");
    expect(defaults.danserBinPath.endsWith("danser-cli.exe")).toBe(true);
    expect(defaults.ffmpegBinPath.endsWith("ffmpeg.exe")).toBe(true);
    expect(defaults.preferredEncoder).toBe("h264_nvenc");
  });
});
