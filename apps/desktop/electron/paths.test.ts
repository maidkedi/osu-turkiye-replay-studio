import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { describe, expect, it } from "vitest";
import {
  buildDefaultSettings,
  DEFAULT_BEATMAP_MIRRORS,
  getAppRoots,
  loadSettings,
  readBeatmapDirectoryFromOsuCfg,
  resolveDefaultOsuDirs,
  saveSettings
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
    expect(roots.binRoot).toBe(path.join(expectedBase, "bin"));
    expect(roots.danserRuntimeDir).toBe(path.join(expectedBase, "bin", "danser"));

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
    expect(defaults.preferredEncoder).toBe("auto");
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

describe("installed Windows app data", () => {
  it("keeps data out of the install folder and follows moved folders", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "osu-installed-"));
    try {
      const exeDir = path.join(tmp, "app");
      const userData = path.join(tmp, "appdata");
      const rootsNow = () =>
        getAppRoots({
          isPackaged: true,
          platform: "win32",
          execPath: path.join(exeDir, "OsuReplayStudio.exe"),
          userDataPath: userData
        });
      await mkdir(exeDir, { recursive: true });
      await writeFile(path.join(exeDir, "Uninstall OsuReplayStudio.exe"), "");
      expect(rootsNow().dataRoot).toBe(userData);

      // Not moved yet: keep using the old folder instead of starting empty.
      const oldData = path.join(exeDir, "data");
      await mkdir(path.join(oldData, "workspace"), { recursive: true });
      expect(rootsNow().dataRoot).toBe(oldData);

      await rm(oldData, { recursive: true });
      const roots = rootsNow();
      await saveSettings(roots, {
        ...buildDefaultSettings(roots),
        outputDir: path.join(oldData, "workspace", "output"),
        cacheDir: path.join(oldData, "workspace", "cache"),
        osuApi: { clientId: "123", clientSecret: "test" }
      });
      const loaded = await loadSettings(roots);
      expect(loaded.outputDir).toBe(path.join(userData, "workspace", "output"));
      expect(loaded.cacheDir).toBe(path.join(userData, "workspace", "cache"));
      expect(loaded.osuApi.clientId).toBe("123");
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});

describe("settings file safety", () => {
  it("keeps API details when settings are saved and loaded at the same time", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "osu-settings-race-"));
    try {
      const roots = getAppRoots({
        isPackaged: true,
        platform: "win32",
        execPath: path.join(tmp, "OsuReplayStudio.exe"),
        dataRootOverride: tmp
      });
      const base = await loadSettings(roots);
      const withApi = { ...base, osuApi: { clientId: "123", clientSecret: "test" } };
      await saveSettings(roots, withApi);

      // Save and load in separate loops, so loads keep landing in the middle of a save.
      const end = Date.now() + 1500;
      let lost = 0;
      const saver = async () => {
        while (Date.now() < end) await saveSettings(roots, withApi);
      };
      const loader = async () => {
        while (Date.now() < end) {
          if ((await loadSettings(roots)).osuApi.clientId !== "123") lost++;
        }
      };
      await Promise.all([saver(), loader(), loader()]);
      expect(lost).toBe(0);
      expect(await readdir(path.dirname(roots.settingsPath))).toEqual(["app-settings.json"]);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
