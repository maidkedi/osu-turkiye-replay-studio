import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { describe, expect, it } from "vitest";
import {
  buildDefaultSettings,
  DEFAULT_BEATMAP_MIRRORS,
  getAppRoots,
  loadSettings,
  readBeatmapDirectoryFromOsuCfg,
  resolveDefaultOsuDirs
} from "./paths.js";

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
    expect(defaults.beatmapMirrors).toEqual(DEFAULT_BEATMAP_MIRRORS);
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

  it("parses BeatmapDirectory from osu!.<user>.cfg and auto-upgrades fallback settings", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "osu-paths-cfg-"));
    try {
      const fakeOsuDir = path.join(tmp, "osu!");
      const customSongsDir = path.join(tmp, "CustomSongs");
      await mkdir(fakeOsuDir, { recursive: true });
      await mkdir(customSongsDir, { recursive: true });
      await writeFile(
        path.join(fakeOsuDir, "osu!.TestPlayer.cfg"),
        `VolumeUniversal = 100\nBeatmapDirectory = ${customSongsDir}\n`,
        "utf8"
      );

      expect(readBeatmapDirectoryFromOsuCfg(fakeOsuDir)).toBe(customSongsDir);

      // Works even without Replays/ folder existing.
      const workspaceRoot = path.join(tmp, "workspace");
      const fallbackSongs = path.join(workspaceRoot, "osu", "Songs");
      await mkdir(fallbackSongs, { recursive: true });

      const detected = resolveDefaultOsuDirs(workspaceRoot, "win32", [fakeOsuDir]);
      expect(detected.source).toBe("local_install");
      expect(detected.songsDir).toBe(customSongsDir);

      // loadSettings auto-upgrades empty workspace fallback + legacy mirrors.
      const roots = getAppRoots({
        isPackaged: true,
        platform: "win32",
        execPath: path.join(tmp, "OsuReplayStudio.exe"),
        dataRootOverride: tmp
      });
      await mkdir(path.dirname(roots.settingsPath), { recursive: true });
      await writeFile(
        roots.settingsPath,
        JSON.stringify({
          osuSongsDir: fallbackSongs,
          osuSkinsDir: path.join(workspaceRoot, "osu", "Skins"),
          osuReplaysDir: path.join(workspaceRoot, "osu", "Replays"),
          danserBinPath: "danser-cli.exe",
          ffmpegBinPath: "ffmpeg.exe",
          ffprobeBinPath: "ffprobe.exe",
          renderConfigPath: "Render.json",
          cacheDir: roots.cacheRoot,
          outputDir: roots.outputRoot,
          beatmapMirrors: ["https://catboy.best/d", "https://api.nerinyan.moe/d"],
          preferredEncoder: "auto",
          osuApi: { clientId: null, clientSecret: null }
        }),
        "utf8"
      );

      const loaded = await loadSettings(roots, { extraOsuCandidates: [fakeOsuDir] });
      expect(loaded.osuSongsDir).toBe(customSongsDir);
      expect(loaded.beatmapMirrors).toContain("https://osu.direct/api/d");
      expect(loaded.beatmapMirrors).toContain("https://beatconnect.io/b");
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
