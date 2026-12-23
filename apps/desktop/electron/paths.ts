import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { chmod, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AppSettingsSchema,
  BootstrapStatusSchema,
  type AppSettings,
  type BootstrapStatus
} from "@osu-render/contracts";
import { probeNvencSupport } from "@osu-render/render-engine";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface AppRootsOptions {
  isPackaged?: boolean;
  appPath?: string;
  execPath?: string;
  resourcesPath?: string;
  platform?: NodeJS.Platform;
  dataRootOverride?: string;
  userDataPath?: string;
}

export function isDirectoryWritable(dirPath: string): boolean {
  const probeFile = path.join(dirPath, `.write-probe-${process.pid}-${Date.now()}`);
  try {
    mkdirSync(dirPath, { recursive: true });
    writeFileSync(probeFile, "", "utf8");
    unlinkSync(probeFile);
    return true;
  } catch {
    return false;
  }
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
  bundledBinRoot: string;
  danserRuntimeDir: string;
  pyRuntimeDir: string;
  pythonBinPath: string;
  pyRenderersDir: string;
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

export const DEFAULT_BEATMAP_MIRRORS = [
  "https://osu.direct/api/d",
  "https://beatconnect.io/b",
  "https://catboy.best/d",
  "https://api.nerinyan.moe/d"
];

export function readBeatmapDirectoryFromOsuCfg(osuRoot: string): string | null {
  try {
    const entries = readdirSync(osuRoot, { withFileTypes: true });
    const username = os.userInfo().username.toLowerCase();
    const cfgFiles = entries
      .filter((e) => e.isFile() && /^osu!\..+\.cfg$/i.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => {
        const aMatch = a.toLowerCase() === `osu!.${username}.cfg` ? 0 : 1;
        const bMatch = b.toLowerCase() === `osu!.${username}.cfg` ? 0 : 1;
        return aMatch - bMatch || a.localeCompare(b);
      });

    for (const fileName of cfgFiles) {
      const text = readFileSync(path.join(osuRoot, fileName), "utf8");
      const match = text.match(/^\s*BeatmapDirectory\s*=\s*(.+?)\s*$/im);
      if (!match || !match[1]) continue;
      const rawDir = match[1].trim();
      if (!rawDir) continue;
      const resolved = path.isAbsolute(rawDir) ? rawDir : path.resolve(osuRoot, rawDir);
      if (existsSync(resolved)) {
        return resolved;
      }
    }
  } catch {
    // Ignore unreadable osu! directory or cfg files.
  }
  return null;
}

export function resolveDefaultOsuDirs(
  workspaceRoot: string,
  platform: NodeJS.Platform = process.platform,
  extraCandidates?: readonly string[]
): {
  source: "local_install" | "workspace_fallback";
  songsDir: string;
  skinsDir: string;
  replaysDir: string;
} {
  const candidates: string[] = [];
  if (extraCandidates && extraCandidates.length > 0) {
    candidates.push(...extraCandidates);
  } else if (platform === "win32") {
    if (process.env.LOCALAPPDATA) {
      candidates.push(path.join(process.env.LOCALAPPDATA, "osu!"));
    }
    const home = os.homedir();
    candidates.push(
      path.join(home, "AppData", "Local", "osu!"),
      "C:\\osu!",
      "D:\\osu!",
      "E:\\osu!",
      "C:\\Games\\osu!",
      "D:\\Games\\osu!",
      path.join(home, "osu!")
    );
  } else if (platform === "linux") {
    const home = os.homedir();
    candidates.push(
      path.join(home, ".local", "share", "osu-wine", "osu!"),
      path.join(home, "Games", "osu", "drive_c", "osu!"),
      path.join(home, ".wine", "drive_c", "osu!")
    );
  }

  const seen = new Set<string>();
  for (const localOsu of candidates) {
    const normalized = localOsu.toLowerCase();
    if (seen.has(normalized) || !existsSync(localOsu)) continue;
    seen.add(normalized);

    const cfgSongs = readBeatmapDirectoryFromOsuCfg(localOsu);
    const defaultSongs = path.join(localOsu, "Songs");
    const songs = cfgSongs ?? (existsSync(defaultSongs) ? defaultSongs : null);
    if (!songs) continue;

    const skins = path.join(localOsu, "Skins");
    const replays = path.join(localOsu, "Replays");
    return {
      source: "local_install",
      songsDir: songs,
      skinsDir: existsSync(skins) ? skins : path.join(workspaceRoot, "osu", "Skins"),
      replaysDir: existsSync(replays) ? replays : path.join(workspaceRoot, "osu", "Replays")
    };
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
  const platform = options.platform ?? process.platform;

  if (isPackaged) {
    const exeDir = path.dirname(options.execPath ?? process.execPath);
    const resourcesPath =
      options.resourcesPath ??
      (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ??
      path.join(exeDir, "resources");
    const runtimeRoot = path.join(resourcesPath, "runtime");
    const envDataDir = process.env.OSU_STUDIO_DATA_DIR?.trim();
    const portableDataDir = path.join(exeDir, "data");
    const fallbackUserDataDir = options.userDataPath?.trim()
      ? path.resolve(options.userDataPath.trim())
      : path.join(
          process.env.APPDATA?.trim() || path.join(os.homedir(), "AppData", "Roaming"),
          "OsuTurkiyeReplayStudio"
        );
    // Kurulu uygulamada veriler kurulum klasöründe durmaz: güncelleme o klasörü siler.
    // Eski veriyi kurulum sihirbazı taşır (scripts/installer.nsh); taşınmadıysa yerinde kullanılır.
    const installedByWizard = existsSync(path.join(exeDir, "Uninstall OsuReplayStudio.exe"));
    const dataRoot = options.dataRootOverride?.trim()
      ? path.resolve(options.dataRootOverride.trim())
      : envDataDir
        ? path.resolve(envDataDir)
        : platform === "linux"
          ? path.join(
              process.env.XDG_DATA_HOME?.trim() || path.join(os.homedir(), ".local", "share"),
              "OsuTurkiyeReplayStudio"
            )
          : installedByWizard && !(existsSync(portableDataDir) && !existsSync(path.join(fallbackUserDataDir, "workspace")))
            ? fallbackUserDataDir
            : isDirectoryWritable(portableDataDir)
              ? portableDataDir
              : fallbackUserDataDir;
    const assetsRoot = path.join(dataRoot, "assets");
    const workspaceRoot = path.join(dataRoot, "workspace");
    const persistentBinRoot = path.join(dataRoot, "bin");
    const bundledBinRoot = path.join(runtimeRoot, "bin");
    const binRoot = persistentBinRoot;
    const danserRuntimeDir = path.join(binRoot, "danser");
    const pyRuntimeDir =
      existsSync(path.join(binRoot, "py-runtime")) || !existsSync(path.join(bundledBinRoot, "py-runtime"))
        ? path.join(binRoot, "py-runtime")
        : path.join(bundledBinRoot, "py-runtime");
    const pythonBinPath =
      platform === "win32"
        ? path.join(pyRuntimeDir, "python.exe")
        : path.join(pyRuntimeDir, "bin", "python3");
    const pyRenderersDir =
      existsSync(path.join(binRoot, "py-renderers")) || !existsSync(path.join(bundledBinRoot, "py-renderers"))
        ? path.join(binRoot, "py-renderers")
        : path.join(bundledBinRoot, "py-renderers");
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
      binRoot,
      bundledBinRoot,
      danserRuntimeDir,
      pyRuntimeDir,
      pythonBinPath,
      pyRenderersDir,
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
  const binRoot = path.join(projectRoot, "bin");
  const pyRuntimeDir = path.join(binRoot, "py-runtime");
  const pythonBinPath =
    platform === "win32"
      ? path.join(pyRuntimeDir, "python.exe")
      : path.join(pyRuntimeDir, "bin", "python3");
  const pyRenderersDir = path.join(binRoot, "py-renderers");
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
    binRoot,
    bundledBinRoot: binRoot,
    danserRuntimeDir: path.join(binRoot, "danser"),
    pyRuntimeDir,
    pythonBinPath,
    pyRenderersDir,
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

async function syncWritableDanserRuntime(sourceDir: string, targetDir: string): Promise<void> {
  if (!existsSync(sourceDir)) return;
  await mkdir(targetDir, { recursive: true });
  const settingsDir = path.join(targetDir, "settings");
  const sourceBin = path.join(sourceDir, "danser-cli");
  const stampPath = path.join(targetDir, ".bundle-stamp");

  let expectedStamp = "";
  if (existsSync(sourceBin)) {
    const info = await stat(sourceBin);
    expectedStamp = `${info.size}:${Math.trunc(info.mtimeMs)}`;
  }

  let currentStamp = "";
  try {
    currentStamp = (await readFile(stampPath, "utf8")).trim();
  } catch {
    currentStamp = "";
  }

  const targetBin = path.join(targetDir, "danser-cli");
  const needsCopy = !existsSync(targetBin) || (expectedStamp.length > 0 && currentStamp !== expectedStamp);

  if (needsCopy) {
    const copyRecursive = async (src: string, dst: string, isRoot: boolean): Promise<void> => {
      await mkdir(dst, { recursive: true });
      const entries = await readdir(src, { withFileTypes: true });
      for (const entry of entries) {
        if (isRoot && entry.name === "settings" && existsSync(settingsDir)) {
          continue;
        }
        const srcPath = path.join(src, entry.name);
        const dstPath = path.join(dst, entry.name);
        if (entry.isDirectory()) {
          await copyRecursive(srcPath, dstPath, false);
        } else if (entry.isFile()) {
          await copyFile(srcPath, dstPath);
        }
      }
    };
    await copyRecursive(sourceDir, targetDir, true);
    if (existsSync(targetBin)) {
      await chmod(targetBin, 0o755).catch(() => {});
    }
    if (expectedStamp.length > 0) {
      await writeFile(stampPath, expectedStamp, "utf8").catch(() => {});
    }
  }

  await mkdir(settingsDir, { recursive: true });
}

export async function ensureAppRuntimeLayout(roots: AppRoots): Promise<void> {
  if (!process.env.OSU_PP_WASM_PATH && existsSync(roots.wasmPath)) {
    process.env.OSU_PP_WASM_PATH = roots.wasmPath;
  }

  await mkdir(roots.workspaceRoot, { recursive: true });
  await mkdir(roots.cacheRoot, { recursive: true });
  await mkdir(roots.outputRoot, { recursive: true });

  if (roots.isPackaged) {
    await mkdir(roots.binRoot, { recursive: true });
    await copyMissingFilesRecursive(roots.bundledAssetsRoot, roots.assetsRoot);
    await mkdir(path.join(roots.workspaceRoot, "osu", "Songs"), { recursive: true });
    await mkdir(path.join(roots.workspaceRoot, "osu", "Skins"), { recursive: true });
    await mkdir(path.join(roots.workspaceRoot, "osu", "Replays"), { recursive: true });
    // If this is a full offline build with bundled danser under resources/runtime/bin/danser,
    // copy it into the writable dataRoot/bin/danser so Program Files / AppImage never hits EACCES.
    const bundledDanserDir = path.join(roots.bundledBinRoot, "danser");
    if (existsSync(bundledDanserDir)) {
      await syncWritableDanserRuntime(bundledDanserDir, roots.danserRuntimeDir);
    }
  }
}

export async function buildLiveBootstrapStatus(roots: AppRoots): Promise<BootstrapStatus> {
  const settings = await loadSettings(roots);
  const danserOk = await fileExists(settings.danserBinPath);
  const ffmpegOk = await fileExists(settings.ffmpegBinPath);
  const ffprobeOk = await fileExists(settings.ffprobeBinPath);
  const renderConfigOk = await fileExists(settings.renderConfigPath);
  const effectivePyBin = settings.pythonBinPath ?? roots.pythonBinPath;
  const effectivePyRenderers = settings.pyRenderersDir ?? roots.pyRenderersDir;
  const pyBinOk = await fileExists(effectivePyBin);
  const taikoReady = pyBinOk && existsSync(path.join(effectivePyRenderers, "osu-taiko-renderer", "osu_taiko_renderer"));
  const catchReady = pyBinOk && existsSync(path.join(effectivePyRenderers, "osu-catch-renderer", "osu_catch_renderer"));
  const maniaReady = pyBinOk && existsSync(path.join(effectivePyRenderers, "osu-mania-renderer", "osu_mania_renderer_v2"));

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

  const nvencSmokeTestPassed = ffmpegOk && (await probeNvencSupport(settings.ffmpegBinPath));

  const status = BootstrapStatusSchema.parse({
    ok: danserOk && ffmpegOk && ffprobeOk && renderConfigOk,
    timestamp: new Date().toISOString(),
    platform: process.platform,
    ffmpeg: {
      installed: ffmpegOk && ffprobeOk,
      ffmpegPath: settings.ffmpegBinPath,
      ffprobePath: settings.ffprobeBinPath,
      version: ffmpegOk ? "bundled" : "missing",
      nvencSupported: nvencSmokeTestPassed,
      nvencSmokeTestPassed,
      libx264Supported: ffmpegOk
    },
    danser: {
      installed: danserOk,
      binaryPath: settings.danserBinPath,
      capabilitiesPath: danserCapabilitiesPath,
      supportedFlags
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
    },
    pyRenderers: {
      installed: pyBinOk && taikoReady && catchReady && maniaReady,
      pythonPath: effectivePyBin,
      taikoReady,
      catchReady,
      maniaReady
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

export function buildDefaultSettings(
  roots: AppRoots,
  platform: NodeJS.Platform = process.platform
): AppSettings {
  const isWin = platform === "win32";
  const osuDirs = resolveDefaultOsuDirs(roots.workspaceRoot, platform);
  const ffmpegExe = isWin ? "ffmpeg.exe" : "ffmpeg";
  const ffprobeExe = isWin ? "ffprobe.exe" : "ffprobe";
  const primaryFfmpeg = path.join(roots.binRoot, "ffmpeg", ffmpegExe);
  const bundledFfmpeg = path.join(roots.bundledBinRoot, "ffmpeg", ffmpegExe);
  const useBundledFfmpeg = !existsSync(primaryFfmpeg) && existsSync(bundledFfmpeg);
  const ffmpegDir = useBundledFfmpeg
    ? path.join(roots.bundledBinRoot, "ffmpeg")
    : path.join(roots.binRoot, "ffmpeg");

  return AppSettingsSchema.parse({
    osuSongsDir: osuDirs.songsDir,
    osuSkinsDir: osuDirs.skinsDir,
    osuReplaysDir: osuDirs.replaysDir,
    danserBinPath: path.join(roots.danserRuntimeDir, isWin ? "danser-cli.exe" : "danser-cli"),
    ffmpegBinPath: path.join(ffmpegDir, ffmpegExe),
    ffprobeBinPath: path.join(ffmpegDir, ffprobeExe),
    renderConfigPath: path.join(roots.configRoot, "Render.json"),
    pythonBinPath: roots.pythonBinPath,
    pyRenderersDir: roots.pyRenderersDir,
    cacheDir: roots.cacheRoot,
    outputDir: roots.outputRoot,
    beatmapMirrors: [...DEFAULT_BEATMAP_MIRRORS],
    // "auto": NVIDIA kartı varsa NVENC, yoksa işlemci. NVIDIA olmayan PC'lerde render hata vermesin.
    preferredEncoder: isWin ? "auto" : "libx264",
    osuApi: { clientId: null, clientSecret: null }
  });
}

function isDirEmpty(dirPath: string): boolean {
  try {
    return readdirSync(dirPath).length === 0;
  } catch {
    return true;
  }
}

/**
 * Ayar dosyası işlemlerini sıraya koyar. Yoksa yazma sürerken yapılan okuma yarım dosyayı görür,
 * sağlam ayarları "bozuk" sanıp kenara taşır ve osu! API bilgileri kaybolur.
 */
const settingsQueues = new Map<string, Promise<unknown>>();

function withSettingsQueue<T>(settingsPath: string, task: () => Promise<T>): Promise<T> {
  const previous = settingsQueues.get(settingsPath) ?? Promise.resolve();
  const run = previous.then(task, task);
  settingsQueues.set(settingsPath, run.catch(() => {}));
  return run;
}

/** Önce geçici dosyaya yazar, sonra yerine koyar: yarıda kesilen kayıt eski ayarları bozmaz. */
async function writeSettingsFile(settingsPath: string, settings: AppSettings): Promise<void> {
  await mkdir(path.dirname(settingsPath), { recursive: true });
  const tmpPath = `${settingsPath}.${process.pid}.tmp`;
  try {
    await writeFile(tmpPath, JSON.stringify(settings, null, 2), "utf8");
    for (let attempt = 1; ; attempt++) {
      try {
        await rename(tmpPath, settingsPath);
        return;
      } catch (err) {
        // Windows'ta antivirüs gibi bir program dosyayı kısa süre kilitleyebilir.
        const code = (err as NodeJS.ErrnoException).code ?? "";
        if (attempt >= 5 || !["EPERM", "EACCES", "EBUSY"].includes(code)) throw err;
        await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
      }
    }
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

export function loadSettings(
  roots: AppRoots,
  options?: { extraOsuCandidates?: readonly string[] }
): Promise<AppSettings> {
  return withSettingsQueue(roots.settingsPath, () => loadSettingsNow(roots, options));
}

async function loadSettingsNow(
  roots: AppRoots,
  options?: { extraOsuCandidates?: readonly string[] }
): Promise<AppSettings> {
  const defaults = buildDefaultSettings(roots);

  let raw: string;
  try {
    raw = await readFile(roots.settingsPath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== "ENOENT") {
      console.error("Ayar dosyası okunamadı, varsayılanlar kullanılıyor:", err);
      return defaults;
    }
    // Dosya henüz yok: varsayılanları best-effort yaz.
    try {
      await writeSettingsFile(roots.settingsPath, defaults);
    } catch (writeErr) {
      console.error("Varsayılan ayar dosyası yazılamadı:", writeErr);
    }
    return defaults;
  }

  let parsed: AppSettings;
  try {
    parsed = AppSettingsSchema.parse(JSON.parse(raw));
  } catch (err) {
    // Bozuk JSON: mevcut dosyayı sessizce ezme; .bak olarak koru ve varsayılanlara dön.
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupPath = path.join(
      path.dirname(roots.settingsPath),
      `app-settings.corrupt.${timestamp}.bak`
    );
    try {
      await rename(roots.settingsPath, backupPath);
    } catch (backupErr) {
      console.error("Bozuk ayar dosyası yedeklenemedi:", backupErr);
    }
    console.error("Ayar dosyası bozuk, varsayılanlar kullanılıyor:", err);
    return defaults;
  }

  try {
    let dirty = false;
    let next: AppSettings = parsed;

    // Veriler kurulum klasöründen taşındıysa kayıtlı klasör yolları eski yeri gösterir; yenisine çevir.
    if (roots.isPackaged) {
      for (const key of ["osuSongsDir", "osuSkinsDir", "osuReplaysDir", "cacheDir", "outputDir"] as const) {
        const inOldData = /[\\/]data[\\/]workspace[\\/](.+)$/i.exec(next[key]);
        if (!inOldData || existsSync(next[key])) continue;
        const moved = path.join(roots.workspaceRoot, inOldData[1]);
        if (moved !== next[key]) {
          next = { ...next, [key]: moved };
          dirty = true;
        }
      }
    }

    // Auto-upgrade legacy empty workspace fallback osu! paths when a real osu! install exists.
    const fallbackSongs = path.join(roots.workspaceRoot, "osu", "Songs");
    const fallbackSkins = path.join(roots.workspaceRoot, "osu", "Skins");
    const fallbackReplays = path.join(roots.workspaceRoot, "osu", "Replays");
    const songsIsFallbackOrMissing =
      !existsSync(next.osuSongsDir) ||
      (path.resolve(next.osuSongsDir).toLowerCase() === path.resolve(fallbackSongs).toLowerCase() &&
        isDirEmpty(next.osuSongsDir));

    if (songsIsFallbackOrMissing) {
      const detected = resolveDefaultOsuDirs(
        roots.workspaceRoot,
        process.platform,
        options?.extraOsuCandidates
      );
      if (detected.source === "local_install") {
        next = {
          ...next,
          osuSongsDir: detected.songsDir,
          osuSkinsDir:
            !existsSync(next.osuSkinsDir) ||
            path.resolve(next.osuSkinsDir).toLowerCase() === path.resolve(fallbackSkins).toLowerCase()
              ? detected.skinsDir
              : next.osuSkinsDir,
          osuReplaysDir:
            !existsSync(next.osuReplaysDir) ||
            path.resolve(next.osuReplaysDir).toLowerCase() === path.resolve(fallbackReplays).toLowerCase()
              ? detected.replaysDir
              : next.osuReplaysDir
        };
        dirty = true;
      }
    }

    // Auto-upgrade legacy mirror lists lacking osu.direct / beatconnect.io.
    const legacySet = new Set(["https://catboy.best/d", "https://api.nerinyan.moe/d"]);
    const onlyLegacyMirrors =
      next.beatmapMirrors.length > 0 &&
      next.beatmapMirrors.every((m) => legacySet.has(m.replace(/\/+$/, "").toLowerCase()));
    if (onlyLegacyMirrors) {
      const missingModern = DEFAULT_BEATMAP_MIRRORS.slice(0, 2).filter(
        (m) => !next.beatmapMirrors.some((cur) => cur.replace(/\/+$/, "").toLowerCase() === m)
      );
      if (missingModern.length > 0) {
        next = {
          ...next,
          beatmapMirrors: [...missingModern, ...next.beatmapMirrors]
        };
        dirty = true;
      }
    }

    if (roots.isPackaged) {
      const defaults = buildDefaultSettings(roots);
      const isReadOnlyBundledDanser =
        next.danserBinPath.startsWith("/tmp/.mount_") ||
        isPathInside(next.danserBinPath, path.join(roots.bundledBinRoot, "danser"));
      const migratedDanser =
        !isReadOnlyBundledDanser && existsSync(next.danserBinPath)
          ? next.danserBinPath
          : defaults.danserBinPath;
      const migratedFfmpeg = existsSync(next.ffmpegBinPath) ? next.ffmpegBinPath : defaults.ffmpegBinPath;
      const migratedFfprobe = existsSync(next.ffprobeBinPath) ? next.ffprobeBinPath : defaults.ffprobeBinPath;
      const migratedRenderConfig = existsSync(next.renderConfigPath)
        ? next.renderConfigPath
        : defaults.renderConfigPath;
      const migratedPython =
        next.pythonBinPath && existsSync(next.pythonBinPath) ? next.pythonBinPath : defaults.pythonBinPath;
      const migratedPyRenderers =
        next.pyRenderersDir && existsSync(next.pyRenderersDir) ? next.pyRenderersDir : defaults.pyRenderersDir;

      if (
        migratedDanser !== next.danserBinPath ||
        migratedFfmpeg !== next.ffmpegBinPath ||
        migratedFfprobe !== next.ffprobeBinPath ||
        migratedRenderConfig !== next.renderConfigPath ||
        migratedPython !== next.pythonBinPath ||
        migratedPyRenderers !== next.pyRenderersDir
      ) {
        dirty = true;
      }

      next = {
        ...next,
        danserBinPath: migratedDanser,
        ffmpegBinPath: migratedFfmpeg,
        ffprobeBinPath: migratedFfprobe,
        renderConfigPath: migratedRenderConfig,
        pythonBinPath: migratedPython,
        pyRenderersDir: migratedPyRenderers
      };
    }

    if (dirty) {
      await writeSettingsFile(roots.settingsPath, next).catch(() => {});
    }
    return next;
  } catch (err) {
    console.error("Ayarlar işlenirken hata oluştu, varsayılanlar kullanılıyor:", err);
    return defaults;
  }
}

export async function saveSettings(roots: AppRoots, input: AppSettings): Promise<AppSettings> {
  const validated = AppSettingsSchema.parse(input);
  await withSettingsQueue(roots.settingsPath, () => writeSettingsFile(roots.settingsPath, validated));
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
