import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveChromeBinPath } from "@osu-render/render-engine";
import { CHROME_HEADLESS_SHELL_VERSION } from "@osu-render/player-card";
import {
  AppSettingsSchema,
  BootstrapStatusSchema,
  type AppSettings,
  type BootstrapStatus
} from "@osu-render/contracts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface AppRootsOptions {
  isPackaged?: boolean;
  appPath?: string;
  execPath?: string;
  resourcesPath?: string;
}

export interface AppRoots {
  isPackaged: boolean;
  projectRoot: string;
  desktopRoot: string;
  runtimeRoot: string;
  dataRoot: string;
  bundledAssetsRoot: string;
  assetsRoot: string;
  workspaceRoot: string;
  cacheRoot: string;
  outputRoot: string;
  binRoot: string;
  configRoot: string;
  wasmPath: string;
  settingsPath: string;
  bootstrapStatusPath: string;
}

export function findProjectRoot(startDir = __dirname): string {
  let current = path.resolve(startDir);
  for (let i = 0; i < 8; i++) {
    if (
      existsSync(path.join(current, "pnpm-workspace.yaml")) &&
      existsSync(path.join(current, "assets"))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(__dirname, "..", "..", "..");
}

function resolveDefaultOsuDirs(workspaceRoot: string): {
  source: "local_install" | "workspace_fallback";
  songsDir: string;
  skinsDir: string;
  replaysDir: string;
} {
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    const localOsu = path.join(process.env.LOCALAPPDATA, "osu!");
    const songs = path.join(localOsu, "Songs");
    const skins = path.join(localOsu, "Skins");
    const replays = path.join(localOsu, "Replays");
    if (existsSync(songs)) {
      return {
        source: "local_install",
        songsDir: songs,
        skinsDir: existsSync(skins) ? skins : path.join(workspaceRoot, "osu", "Skins"),
        replaysDir: existsSync(replays) ? replays : path.join(workspaceRoot, "osu", "Replays")
      };
    }
  }
  return {
    source: "workspace_fallback",
    songsDir: path.join(workspaceRoot, "osu", "Songs"),
    skinsDir: path.join(workspaceRoot, "osu", "Skins"),
    replaysDir: path.join(workspaceRoot, "osu", "Replays")
  };
}

export function getAppRoots(options: AppRootsOptions = {}): AppRoots {
  const isPackaged = Boolean(options.isPackaged);

  if (isPackaged) {
    const exeDir = path.dirname(options.execPath ?? process.execPath);
    const resourcesPath =
      options.resourcesPath ??
      (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ??
      path.join(exeDir, "resources");
    const runtimeRoot = path.join(resourcesPath, "runtime");
    const dataRoot = path.join(exeDir, "data");
    const assetsRoot = path.join(dataRoot, "assets");
    const workspaceRoot = path.join(dataRoot, "workspace");
    const desktopRoot = options.appPath ?? path.join(resourcesPath, "app.asar");
    const wasmPath = path.join(runtimeRoot, "rosu-pp-202607", "rosu_pp_202607.wasm");

    return {
      isPackaged: true,
      projectRoot: exeDir,
      desktopRoot,
      runtimeRoot,
      dataRoot,
      bundledAssetsRoot: path.join(runtimeRoot, "assets"),
      assetsRoot,
      workspaceRoot,
      cacheRoot: path.join(workspaceRoot, "cache"),
      outputRoot: path.join(workspaceRoot, "output"),
      binRoot: path.join(runtimeRoot, "bin"),
      configRoot: path.join(runtimeRoot, "config"),
      wasmPath,
      settingsPath: path.join(workspaceRoot, "app-settings.json"),
      bootstrapStatusPath: path.join(workspaceRoot, "bootstrap-status.json")
    };
  }

  const projectRoot = findProjectRoot();
  const desktopRoot = options.appPath ?? path.join(projectRoot, "apps", "desktop");
  const assetsRoot = path.join(projectRoot, "assets");
  const workspaceRoot = path.join(projectRoot, "workspace");
  const wasmPath = path.join(
    projectRoot,
    "packages",
    "osu-data",
    "vendor",
    "rosu-pp-202607",
    "rosu_pp_202607.wasm"
  );

  return {
    isPackaged: false,
    projectRoot,
    desktopRoot,
    runtimeRoot: projectRoot,
    dataRoot: projectRoot,
    bundledAssetsRoot: assetsRoot,
    assetsRoot,
    workspaceRoot,
    cacheRoot: path.join(workspaceRoot, "cache"),
    outputRoot: path.join(workspaceRoot, "output"),
    binRoot: path.join(projectRoot, "bin"),
    configRoot: path.join(projectRoot, "config"),
    wasmPath,
    settingsPath: path.join(workspaceRoot, "app-settings.json"),
    bootstrapStatusPath: path.join(workspaceRoot, "bootstrap-status.json")
  };
}

async function copyMissingFilesRecursive(sourceDir: string, targetDir: string): Promise<void> {
  if (!existsSync(sourceDir)) return;
  await mkdir(targetDir, { recursive: true });
  const entries = await readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(sourceDir, entry.name);
    const dstPath = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      await copyMissingFilesRecursive(srcPath, dstPath);
    } else if (entry.isFile() && !existsSync(dstPath)) {
      await copyFile(srcPath, dstPath);
    }
  }
}

export async function ensureAppRuntimeLayout(roots: AppRoots): Promise<void> {
  if (!process.env.OSU_PP_WASM_PATH && existsSync(roots.wasmPath)) {
    process.env.OSU_PP_WASM_PATH = roots.wasmPath;
  }

  await mkdir(roots.workspaceRoot, { recursive: true });
  await mkdir(roots.cacheRoot, { recursive: true });
  await mkdir(roots.outputRoot, { recursive: true });

  if (roots.isPackaged) {
    await copyMissingFilesRecursive(roots.bundledAssetsRoot, roots.assetsRoot);
    await mkdir(path.join(roots.workspaceRoot, "osu", "Songs"), { recursive: true });
    await mkdir(path.join(roots.workspaceRoot, "osu", "Skins"), { recursive: true });
    await mkdir(path.join(roots.workspaceRoot, "osu", "Replays"), { recursive: true });
  }
}

export async function buildLiveBootstrapStatus(roots: AppRoots): Promise<BootstrapStatus> {
  const settings = await loadSettings(roots);
  const danserOk = await fileExists(settings.danserBinPath);
  const ffmpegOk = await fileExists(settings.ffmpegBinPath);
  const ffprobeOk = await fileExists(settings.ffprobeBinPath);
  const renderConfigOk = await fileExists(settings.renderConfigPath);
  const chromePath = resolveChromeBinPath(settings);
  const chromeOk = await fileExists(chromePath);

  const countFiles = async (dir: string): Promise<number> => {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      return entries.filter((e) => e.isFile()).length;
    } catch {
      return 0;
    }
  };

  const [modCount, gradeCount, flagCount] = await Promise.all([
    countFiles(path.join(roots.assetsRoot, "mods")),
    countFiles(path.join(roots.assetsRoot, "grades")),
    countFiles(path.join(roots.assetsRoot, "flags"))
  ]);

  const osuDirs = resolveDefaultOsuDirs(roots.workspaceRoot);
  const danserCapabilitiesPath = path.join(path.dirname(settings.danserBinPath), "capabilities.json");
  let supportedFlags: string[] = [];
  try {
    const capRaw = JSON.parse(await readFile(danserCapabilitiesPath, "utf8")) as {
      supportedFlags?: unknown;
    };
    if (Array.isArray(capRaw.supportedFlags)) {
      supportedFlags = capRaw.supportedFlags.filter((v): v is string => typeof v === "string");
    }
  } catch {
    supportedFlags = [];
  }

  const status = BootstrapStatusSchema.parse({
    ok: danserOk && ffmpegOk && ffprobeOk && renderConfigOk,
    timestamp: new Date().toISOString(),
    platform: process.platform,
    ffmpeg: {
      installed: ffmpegOk && ffprobeOk,
      ffmpegPath: settings.ffmpegBinPath,
      ffprobePath: settings.ffprobeBinPath,
      version: ffmpegOk ? "bundled" : "missing",
      nvencSupported: process.platform === "win32",
      nvencSmokeTestPassed: false,
      libx264Supported: ffmpegOk
    },
    danser: {
      installed: danserOk,
      binaryPath: settings.danserBinPath,
      capabilitiesPath: danserCapabilitiesPath,
      supportedFlags
    },
    // Oyuncu kartı isteğe bağlı: tarayıcı eksikse "ok" bozulmaz, sadece kart çizilemez.
    chrome: {
      installed: chromeOk,
      binaryPath: chromePath,
      version: chromeOk ? CHROME_HEADLESS_SHELL_VERSION : ""
    },
    osuDirs: {
      source: osuDirs.source,
      songsDir: settings.osuSongsDir,
      skinsDir: settings.osuSkinsDir,
      replaysDir: settings.osuReplaysDir,
      settingsPath: roots.settingsPath
    },
    placeholderAssets: {
      generated: modCount > 0 && gradeCount > 0,
      hudFramePath: path.join(roots.assetsRoot, "frames", "hud_placeholder.png"),
      thumbnailFramePath: path.join(roots.assetsRoot, "frames", "thumbnail_frame_placeholder.png"),
      modCount,
      gradeCount,
      flagCount
    }
  });

  await mkdir(path.dirname(roots.bootstrapStatusPath), { recursive: true });
  await writeFile(roots.bootstrapStatusPath, JSON.stringify(status, null, 2), "utf8").catch(() => {});
  return status;
}

export function isPathInside(targetPath: string, rootDir: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(rootDir);
  if (process.platform === "win32") {
    const t = resolvedTarget.toLowerCase();
    const r = resolvedRoot.toLowerCase();
    return t === r || t.startsWith(r + path.sep);
  }
  return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + path.sep);
}

export function sanitizeId(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (cleaned.length === 0) {
    throw new Error("Geçersiz şablon kimliği.");
  }
  return cleaned;
}

export function sanitizeFilename(raw: string): string {
  const base = path.basename(raw.trim());
  const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  if (cleaned.length === 0 || cleaned === "." || cleaned === "..") {
    throw new Error("Geçersiz dosya adı.");
  }
  return cleaned;
}

export function toAppAssetUrl(filePath: string, roots: AppRoots): string | null {
  const resolved = path.resolve(filePath);
  const buckets: Array<{ name: "assets" | "cache" | "output"; dir: string }> = [
    { name: "assets", dir: roots.assetsRoot },
    { name: "cache", dir: roots.cacheRoot },
    { name: "output", dir: roots.outputRoot }
  ];

  for (const bucket of buckets) {
    if (isPathInside(resolved, bucket.dir)) {
      const rel = path.relative(bucket.dir, resolved);
      const encoded = rel
        .split(path.sep)
        .filter((seg) => seg.length > 0)
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      return `app-asset://local/${bucket.name}/${encoded}`;
    }
  }
  return null;
}

export function resolveAppAssetUrl(rawUrl: string, roots: AppRoots): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "app-asset:" || parsed.hostname !== "local") {
    return null;
  }

  const rawSegments = parsed.pathname.split("/").filter((s) => s.length > 0);
  if (rawSegments.length < 2) return null;

  const bucket = rawSegments[0];
  let baseDir: string;
  if (bucket === "assets") {
    baseDir = roots.assetsRoot;
  } else if (bucket === "cache") {
    baseDir = roots.cacheRoot;
  } else if (bucket === "output") {
    baseDir = roots.outputRoot;
  } else {
    return null;
  }

  const decodedSegments: string[] = [];
  for (const seg of rawSegments.slice(1)) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return null;
    }
    if (
      decoded.length === 0 ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      decoded.includes("\0")
    ) {
      return null;
    }
    decodedSegments.push(decoded);
  }

  const resolved = path.resolve(baseDir, ...decodedSegments);
  if (!isPathInside(resolved, baseDir)) {
    return null;
  }
  return resolved;
}

export function buildDefaultSettings(roots: AppRoots): AppSettings {
  const isWin = process.platform === "win32";
  const osuDirs = resolveDefaultOsuDirs(roots.workspaceRoot);
  return AppSettingsSchema.parse({
    osuSongsDir: osuDirs.songsDir,
    osuSkinsDir: osuDirs.skinsDir,
    osuReplaysDir: osuDirs.replaysDir,
    danserBinPath: path.join(roots.binRoot, "danser", isWin ? "danser-cli.exe" : "danser-cli"),
    ffmpegBinPath: path.join(roots.binRoot, "ffmpeg", isWin ? "ffmpeg.exe" : "ffmpeg"),
    ffprobeBinPath: path.join(roots.binRoot, "ffmpeg", isWin ? "ffprobe.exe" : "ffprobe"),
    renderConfigPath: path.join(roots.configRoot, "Render.json"),
    cacheDir: roots.cacheRoot,
    outputDir: roots.outputRoot,
    beatmapMirrors: ["https://catboy.best/d", "https://api.nerinyan.moe/d"],
    preferredEncoder: isWin ? "h264_nvenc" : "libx264",
    osuApi: { clientId: null, clientSecret: null }
  });
}

export async function loadSettings(roots: AppRoots): Promise<AppSettings> {
  try {
    const raw = await readFile(roots.settingsPath, "utf8");
    const parsed = AppSettingsSchema.parse(JSON.parse(raw));
    if (roots.isPackaged) {
      const defaults = buildDefaultSettings(roots);
      const patched: AppSettings = {
        ...parsed,
        danserBinPath: existsSync(parsed.danserBinPath) ? parsed.danserBinPath : defaults.danserBinPath,
        ffmpegBinPath: existsSync(parsed.ffmpegBinPath) ? parsed.ffmpegBinPath : defaults.ffmpegBinPath,
        ffprobeBinPath: existsSync(parsed.ffprobeBinPath) ? parsed.ffprobeBinPath : defaults.ffprobeBinPath,
        renderConfigPath: existsSync(parsed.renderConfigPath) ? parsed.renderConfigPath : defaults.renderConfigPath
      };
      return patched;
    }
    return parsed;
  } catch {
    const defaults = buildDefaultSettings(roots);
    await mkdir(path.dirname(roots.settingsPath), { recursive: true });
    await writeFile(roots.settingsPath, JSON.stringify(defaults, null, 2), "utf8");
    return defaults;
  }
}

export async function saveSettings(roots: AppRoots, input: AppSettings): Promise<AppSettings> {
  const validated = AppSettingsSchema.parse(input);
  await mkdir(path.dirname(roots.settingsPath), { recursive: true });
  await writeFile(roots.settingsPath, JSON.stringify(validated, null, 2), "utf8");
  return validated;
}

export async function fileExists(targetPath: string): Promise<boolean> {
  try {
    const info = await stat(targetPath);
    return info.isFile();
  } catch {
    return false;
  }
}

export function mimeTypeForPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".svg":
      return "image/svg+xml";
    case ".ttf":
      return "font/ttf";
    case ".otf":
      return "font/otf";
    case ".woff":
      return "font/woff";
    case ".woff2":
      return "font/woff2";
    case ".json":
      return "application/json";
    default:
      return "application/octet-stream";
  }
}
