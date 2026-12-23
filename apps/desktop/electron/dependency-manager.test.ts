import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AppSettings } from "@osu-render/contracts";
import { getDependenciesStatus } from "./dependency-manager.js";
import { buildDefaultSettings, getAppRoots, loadSettings, saveSettings, type AppRoots } from "./paths.js";

const isWin = process.platform === "win32";
const exe = isWin ? ".exe" : "";
const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (!dir) continue;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

async function createRoots(): Promise<AppRoots> {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "osu-studio-data-"));
  const resourcesPath = await mkdtemp(path.join(os.tmpdir(), "osu-studio-res-"));
  tempDirs.push(dataRoot, resourcesPath);
  return getAppRoots({
    isPackaged: true,
    dataRootOverride: dataRoot,
    resourcesPath,
    execPath: path.join(resourcesPath, "app.exe"),
    platform: process.platform
  });
}

async function writeJson(filePath: string, payload: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(payload, null, 2), "utf8");
}

async function seedFfmpeg(roots: AppRoots, rootDir: string, version?: string): Promise<void> {
  const dir = path.join(rootDir, "ffmpeg");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `ffmpeg${exe}`), "stub");
  await writeFile(path.join(dir, `ffprobe${exe}`), "stub");
  if (version) {
    await writeJson(path.join(dir, ".installed.json"), { version });
  }
}

async function seedDanser(roots: AppRoots, rootDir: string, version?: string): Promise<void> {
  const dir = path.join(rootDir, "danser");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `danser-cli${exe}`), "stub");
  if (version) {
    await writeJson(path.join(dir, ".installed.json"), { version });
  }
}

async function seedPyRenderers(roots: AppRoots, rootDir: string, version?: string): Promise<void> {
  const runtime = path.join(rootDir, "py-runtime");
  await mkdir(isWin ? runtime : path.join(runtime, "bin"), { recursive: true });
  await writeFile(isWin ? path.join(runtime, "python.exe") : path.join(runtime, "bin", "python3"), "stub");
  if (version) {
    await writeJson(path.join(runtime, ".installed.json"), { version });
  }

  const renderers = path.join(rootDir, "py-renderers");
  for (const [pkg, entry] of [
    ["osu-taiko-renderer", "osu_taiko_renderer"],
    ["osu-catch-renderer", "osu_catch_renderer"],
    ["osu-mania-renderer", "osu_mania_renderer_v2"]
  ] as const) {
    await mkdir(path.join(renderers, pkg), { recursive: true });
    await writeFile(path.join(renderers, pkg, entry), "stub");
  }
}

describe("getDependenciesStatus", () => {
  it("reports ready=false and source=missing when no binaries exist", async () => {
    const roots = await createRoots();
    const status = await getDependenciesStatus(roots);

    expect(status.binRoot).toBe(roots.binRoot);
    expect(status.components.length).toBeGreaterThan(0);
    expect(status.ready).toBe(false);
    expect(status.components.every((c) => c.source === "missing" && !c.installed)).toBe(true);
  });

  it("reports ready=true and source=user_bin, reading .installed.json version", async () => {
    const roots = await createRoots();
    await seedFfmpeg(roots, roots.binRoot, "7.1.0-ffmpeg");
    await seedDanser(roots, roots.binRoot, "5.4.0-danser");
    await seedPyRenderers(roots, roots.binRoot, "3.12.0-python");

    const status = await getDependenciesStatus(roots);

    expect(status.ready).toBe(true);
    for (const component of status.components) {
      expect(component.source).toBe("user_bin");
      expect(component.installed).toBe(true);
    }
    expect(status.components.find((c) => c.id === "ffmpeg")?.installedVersion).toBe("7.1.0-ffmpeg");
    expect(status.components.find((c) => c.id === "danser")?.installedVersion).toBe("5.4.0-danser");
  });

  it("falls back to source=bundled when binaries exist only under bundledBinRoot", async () => {
    const roots = await createRoots();
    await seedFfmpeg(roots, roots.bundledBinRoot);
    await seedDanser(roots, roots.bundledBinRoot);
    await seedPyRenderers(roots, roots.bundledBinRoot);

    const status = await getDependenciesStatus(roots);

    expect(status.ready).toBe(true);
    for (const component of status.components) {
      expect(component.source).toBe("bundled");
      expect(component.installed).toBe(true);
    }
  });
});

describe("loadSettings migration (packaged)", () => {
  it("moves legacy bundled paths to persistent dataRoot/bin paths", async () => {
    const roots = await createRoots();
    const legacy = {
      ...buildDefaultSettings(roots, process.platform),
      danserBinPath: path.join(roots.bundledBinRoot, "danser", `danser-cli${exe}`),
      ffmpegBinPath: path.join(roots.bundledBinRoot, "ffmpeg", `ffmpeg${exe}`),
      ffprobeBinPath: path.join(roots.bundledBinRoot, "ffmpeg", `ffprobe${exe}`)
    };
    await saveSettings(roots, legacy as AppSettings);

    const settings = await loadSettings(roots);

    expect(settings.danserBinPath).toBe(path.join(roots.binRoot, "danser", `danser-cli${exe}`));
    expect(settings.ffmpegBinPath).toBe(path.join(roots.binRoot, "ffmpeg", `ffmpeg${exe}`));
    expect(settings.ffprobeBinPath).toBe(path.join(roots.binRoot, "ffmpeg", `ffprobe${exe}`));
  });
});
