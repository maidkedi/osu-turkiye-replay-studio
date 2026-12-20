import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import {
  cp,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import {
  AppSettingsSchema,
  BootstrapStatusSchema,
  DanserCapabilitiesSchema,
  type AppSettings,
  type BootstrapStatus,
  type DanserCapabilities
} from "@osu-render/contracts";
import { CHROME_HEADLESS_SHELL_VERSION, defaultChromeBinPath } from "@osu-render/player-card";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, "..");

const FFMPEG_URLS_WIN64 = [
  "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n8.1-latest-win64-gpl-shared-8.1.zip",
  "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl-shared.zip",
  "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip"
];

const DANSER_RELEASES_API =
  "https://api.github.com/repos/Wieku/danser-go/releases/latest";

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runProcess(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? ROOT_DIR,
      env: options.env ?? process.env,
      shell: false,
      windowsHide: true
    });

    let stdout = "";
    let stderr = "";
    const timeout = options.timeoutMs ?? 60_000;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Process timed out after ${timeout}ms: ${command}`));
    }, timeout);

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

async function downloadFile(url: string, destPath: string): Promise<void> {
  await mkdir(path.dirname(destPath), { recursive: true });
  const curlCmd =
    process.platform === "win32" ? "C:\\Windows\\System32\\curl.exe" : "curl";

  // Probe final redirected URL + Content-Length for parallel HTTP Range download
  const headRes = await runProcess(
    curlCmd,
    [
      "-4",
      "-sSI",
      "-L",
      "--connect-timeout",
      "15",
      "-A",
      "osu-replay-renderer-bootstrap/0.1.0",
      "-w",
      "\nFINAL_URL:%{url_effective}\n",
      url
    ],
    { timeoutMs: 30_000 }
  );

  let contentLength = 0;
  let acceptRanges = false;
  let effectiveUrl = url;
  if (headRes.code === 0) {
    const lines = headRes.stdout.split(/\r?\n/);
    for (const line of lines) {
      const clMatch = line.match(/^content-length:\s*(\d+)/i);
      if (clMatch) contentLength = Number(clMatch[1]);
      if (/^accept-ranges:\s*bytes/i.test(line)) acceptRanges = true;
      if (line.startsWith("FINAL_URL:")) {
        const u = line.slice("FINAL_URL:".length).trim();
        if (u.startsWith("http")) effectiveUrl = u;
      }
    }
  }

  if (acceptRanges && contentLength > 8 * 1024 * 1024) {
    const parts = 12;
    const chunkSize = Math.ceil(contentLength / parts);
    const partPaths: string[] = [];
    await Promise.all(
      Array.from({ length: parts }, async (_, idx) => {
        const start = idx * chunkSize;
        const end = Math.min(contentLength - 1, start + chunkSize - 1);
        if (start >= contentLength) return;
        const partPath = `${destPath}.part${idx}`;
        partPaths[idx] = partPath;
        const partRes = await runProcess(
          curlCmd,
          [
            "-4",
            "-sS",
            "-fL",
            "--retry",
            "4",
            "--connect-timeout",
            "15",
            "-r",
            `${start}-${end}`,
            "-A",
            "osu-replay-renderer-bootstrap/0.1.0",
            "-o",
            partPath,
            effectiveUrl
          ],
          { timeoutMs: 300_000 }
        );
        if (partRes.code !== 0) {
          throw new Error(
            `Range part ${idx} failed (${partRes.code}): ${partRes.stderr}`
          );
        }
      })
    );

    const outStream = createWriteStream(destPath);
    for (const partPath of partPaths) {
      if (!partPath) continue;
      const buf = await readFile(partPath);
      await new Promise<void>((resolve, reject) => {
        outStream.write(buf, (err) => (err ? reject(err) : resolve()));
      });
      await rm(partPath, { force: true });
    }
    await new Promise<void>((resolve, reject) => {
      outStream.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
    return;
  }

  const res = await runProcess(
    curlCmd,
    [
      "-4",
      "-sS",
      "-fL",
      "--retry",
      "3",
      "--connect-timeout",
      "15",
      "-A",
      "osu-replay-renderer-bootstrap/0.1.0",
      "-o",
      destPath,
      effectiveUrl
    ],
    { timeoutMs: 300_000 }
  );
  if (res.code !== 0) {
    throw new Error(
      `curl failed (${res.code}) downloading ${url}: ${res.stderr || res.stdout}`
    );
  }
}

async function extractZip(zipPath: string, extractDir: string): Promise<void> {
  await mkdir(extractDir, { recursive: true });
  const tarCmd =
    process.platform === "win32" ? "C:\\Windows\\System32\\tar.exe" : "unzip";
  const tarArgs =
    process.platform === "win32"
      ? ["-xf", zipPath, "-C", extractDir]
      : ["-q", "-o", zipPath, "-d", extractDir];

  const res = await runProcess(tarCmd, tarArgs, { timeoutMs: 180_000 });
  if (res.code !== 0) {
    throw new Error(
      `Failed to extract ${zipPath}: ${res.stderr || res.stdout}`
    );
  }
}

async function findFileRecursive(
  dir: string,
  targetName: string
): Promise<string | null> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === targetName.toLowerCase()) {
      return full;
    }
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const found = await findFileRecursive(path.join(dir, entry.name), targetName);
      if (found) return found;
    }
  }
  return null;
}

async function ensureDefaultRenderConfig(): Promise<string> {
  const configPath = path.join(ROOT_DIR, "config", "Render.json");
  if (await fileExists(configPath)) {
    return configPath;
  }
  await mkdir(path.dirname(configPath), { recursive: true });
  const defaultConfig = {
    General: {
      OsuSongsDir: "",
      OsuSkinsDir: "",
      OsuReplaysDir: "",
      DiscordPresenceOn: false,
      UnpackOszFiles: true,
      VerboseImportLogs: false
    },
    Graphics: {
      Width: 2560,
      Height: 1440,
      WindowWidth: 2560,
      WindowHeight: 1440,
      Fullscreen: false,
      VSync: false,
      FPSCap: 0,
      MSAA: 0,
      ShowFPS: false
    },
    Gameplay: {
      ShowResultsScreen: true,
      ResultsScreenTime: 5
    },
    Skin: {
      CurrentSkin: "default",
      FallbackSkin: "default",
      UseColorsFromSkin: true
    },
    Playfield: {
      LeadInTime: 5,
      LeadInHold: 2,
      FadeOutTime: 5
    },
    Recording: {
      FrameWidth: 2560,
      FrameHeight: 1440,
      FPS: 60,
      Encoder: "h264_nvenc",
      h264_nvenc: {
        RateControl: "cq",
        Bitrate: "10M",
        CQ: 22,
        Profile: "high",
        Preset: "p7",
        AdditionalOptions: ""
      },
      libx264: {
        RateControl: "crf",
        Bitrate: "10M",
        CRF: 14,
        Profile: "high",
        Preset: "faster",
        AdditionalOptions: ""
      },
      PixelFormat: "yuv420p",
      AudioCodec: "aac",
      OutputDir: "videos",
      Container: "mp4",
      ShowFFmpegLogs: true
    }
  };
  await writeFile(configPath, JSON.stringify(defaultConfig, null, "\t"), "utf8");
  return configPath;
}

async function ensureFfmpeg(): Promise<BootstrapStatus["ffmpeg"]> {
  const isWin = process.platform === "win32";
  const ffmpegExe = isWin ? "ffmpeg.exe" : "ffmpeg";
  const ffprobeExe = isWin ? "ffprobe.exe" : "ffprobe";
  const binDir = path.join(ROOT_DIR, "bin", "ffmpeg");
  const ffmpegPath = path.join(binDir, ffmpegExe);
  const ffprobePath = path.join(binDir, ffprobeExe);

  await mkdir(binDir, { recursive: true });

  if (!(await fileExists(ffmpegPath)) || !(await fileExists(ffprobePath))) {
    if (!isWin) {
      throw new Error(
        `FFmpeg not found at ${ffmpegPath}. Install ffmpeg/ffprobe or place static binaries in bin/ffmpeg.`
      );
    }
    const tmpDir = path.join(ROOT_DIR, "workspace", "tmp-bootstrap-ffmpeg");
    await rm(tmpDir, { recursive: true, force: true });
    await mkdir(tmpDir, { recursive: true });
    const zipPath = path.join(tmpDir, "ffmpeg.zip");

    let downloaded = false;
    let lastError: unknown;
    for (const url of FFMPEG_URLS_WIN64) {
      try {
        console.log(`[bootstrap] Downloading FFmpeg from ${url} ...`);
        await downloadFile(url, zipPath);
        downloaded = true;
        break;
      } catch (err) {
        lastError = err;
        console.warn(`[bootstrap] FFmpeg mirror failed: ${String(err)}`);
      }
    }
    if (!downloaded) {
      throw new Error(`All FFmpeg download mirrors failed: ${String(lastError)}`);
    }

    const extractDir = path.join(tmpDir, "extracted");
    await extractZip(zipPath, extractDir);

    const foundFfmpeg = await findFileRecursive(extractDir, ffmpegExe);
    const foundFfprobe = await findFileRecursive(extractDir, ffprobeExe);
    if (!foundFfmpeg || !foundFfprobe) {
      throw new Error("Extracted FFmpeg archive did not contain ffmpeg/ffprobe");
    }

    const ffmpegBinSourceDir = path.dirname(foundFfmpeg);
    const binEntries = await readdir(ffmpegBinSourceDir);
    for (const entry of binEntries) {
      const lower = entry.toLowerCase();
      if (lower.endsWith(".exe") || lower.endsWith(".dll")) {
        await cp(
          path.join(ffmpegBinSourceDir, entry),
          path.join(binDir, entry),
          { force: true }
        );
      }
    }
    if (path.dirname(foundFfprobe) !== ffmpegBinSourceDir) {
      await cp(foundFfprobe, ffprobePath, { force: true });
    }
    await rm(tmpDir, { recursive: true, force: true });
  }

  const verRes = await runProcess(ffmpegPath, ["-version"]);
  const firstLine = (verRes.stdout || verRes.stderr).split(/\r?\n/)[0] ?? "unknown";

  const encRes = await runProcess(ffmpegPath, ["-hide_banner", "-encoders"]);
  const encodersText = `${encRes.stdout}\n${encRes.stderr}`;
  const nvencSupported = /\bh264_nvenc\b/.test(encodersText);
  const libx264Supported = /\blibx264\b/.test(encodersText);

  let nvencSmokeTestPassed = false;
  if (nvencSupported) {
    const smokeRes = await runProcess(ffmpegPath, [
      "-hide_banner",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=black:s=640x360:d=1",
      "-c:v",
      "h264_nvenc",
      "-f",
      "null",
      "-"
    ]);
    nvencSmokeTestPassed = smokeRes.code === 0;
    if (!nvencSmokeTestPassed) {
      console.warn(
        `[bootstrap] h264_nvenc smoke test failed: ${smokeRes.stderr.slice(-400)}`
      );
    }
  }

  return {
    installed: true,
    ffmpegPath,
    ffprobePath,
    version: firstLine.trim(),
    nvencSupported,
    nvencSmokeTestPassed,
    libx264Supported
  };
}

function parseDanserFlags(helpOutput: string): string[] {
  const matches = helpOutput.match(/(?:^|\s)(-[a-zA-Z0-9_-]+)/gm) ?? [];
  const cleaned = matches
    .map((m) => m.trim())
    .filter((flag) => flag.startsWith("-") && flag.length > 1);
  return Array.from(new Set(cleaned)).sort();
}

async function ensureDanser(ffmpegDir: string): Promise<BootstrapStatus["danser"]> {
  const isWin = process.platform === "win32";
  const danserExe = isWin ? "danser-cli.exe" : "danser-cli";
  const danserDir = path.join(ROOT_DIR, "bin", "danser");
  const binaryPath = path.join(danserDir, danserExe);
  const capabilitiesPath = path.join(danserDir, "capabilities.json");

  await mkdir(danserDir, { recursive: true });

  if (!(await fileExists(binaryPath))) {
    console.log(`[bootstrap] Querying latest danser-go release ...`);
    const relRes = await fetch(DANSER_RELEASES_API, {
      headers: {
        "User-Agent": "osu-replay-renderer-bootstrap/0.1.0",
        Accept: "application/vnd.github+json"
      }
    });
    if (!relRes.ok) {
      throw new Error(`GitHub API returned ${relRes.status} for danser-go release`);
    }
    const release = (await relRes.json()) as {
      tag_name?: string;
      assets?: Array<{ name: string; browser_download_url: string }>;
    };
    const assets = release.assets ?? [];
    const targetSuffix = isWin ? "win.zip" : "linux.zip";
    const asset =
      assets.find((a) => a.name.toLowerCase().endsWith(targetSuffix)) ??
      assets.find((a) =>
        a.name.toLowerCase().includes(isWin ? "win" : "linux") &&
        a.name.toLowerCase().endsWith(".zip")
      );

    if (!asset) {
      throw new Error(
        `Could not find ${targetSuffix} asset in danser-go release ${release.tag_name ?? ""}`
      );
    }

    const tmpDir = path.join(ROOT_DIR, "workspace", "tmp-bootstrap-danser");
    await rm(tmpDir, { recursive: true, force: true });
    await mkdir(tmpDir, { recursive: true });
    const zipPath = path.join(tmpDir, asset.name);

    console.log(`[bootstrap] Downloading danser-go (${asset.name}) ...`);
    await downloadFile(asset.browser_download_url, zipPath);

    const extractDir = path.join(tmpDir, "extracted");
    await extractZip(zipPath, extractDir);

    const foundCli = await findFileRecursive(extractDir, danserExe);
    if (!foundCli) {
      throw new Error(`Archive ${asset.name} did not contain ${danserExe}`);
    }

    const sourceRoot = path.dirname(foundCli);
    const items = await readdir(sourceRoot);
    for (const item of items) {
      await cp(path.join(sourceRoot, item), path.join(danserDir, item), {
        recursive: true,
        force: true
      });
    }
    await rm(tmpDir, { recursive: true, force: true });
  }

  const envWithFfmpeg: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${ffmpegDir}${path.delimiter}${process.env.PATH ?? ""}`
  };
  const helpRes = await runProcess(binaryPath, ["-h"], {
    cwd: danserDir,
    env: envWithFfmpeg,
    timeoutMs: 30_000
  });
  const rawHelp = `${helpRes.stdout}\n${helpRes.stderr}`.trim();
  const supportedFlags = parseDanserFlags(rawHelp);
  const flagSet = new Set(supportedFlags);

  const capabilities: DanserCapabilities = DanserCapabilitiesSchema.parse({
    binaryPath,
    detectedAt: new Date().toISOString(),
    rawHelp,
    supportedFlags,
    hasSettings: flagSet.has("-settings"),
    hasReplay: flagSet.has("-replay"),
    hasOut: flagSet.has("-out"),
    hasRecord: flagSet.has("-record"),
    hasMd5: flagSet.has("-md5"),
    hasSkip: flagSet.has("-skip"),
    hasQuickstart: flagSet.has("-quickstart")
  });

  await writeFile(capabilitiesPath, JSON.stringify(capabilities, null, 2), "utf8");

  return {
    installed: true,
    binaryPath,
    capabilitiesPath,
    supportedFlags
  };
}

async function discoverOsuDirs(
  ffmpegPath: string,
  ffprobePath: string,
  danserPath: string,
  renderConfigPath: string
): Promise<BootstrapStatus["osuDirs"]> {
  const localAppData = process.env.LOCALAPPDATA;
  let source: "local_install" | "workspace_fallback" = "workspace_fallback";
  let songsDir = path.join(ROOT_DIR, "workspace", "osu", "Songs");
  let skinsDir = path.join(ROOT_DIR, "workspace", "osu", "Skins");
  let replaysDir = path.join(ROOT_DIR, "workspace", "osu", "Replays");

  if (localAppData) {
    const candidateBase = path.join(localAppData, "osu!");
    let detectedSongs: string | null = null;
    try {
      const entries = await readdir(candidateBase);
      const cfg = entries.find((e) => /^osu!\..+\.cfg$/i.test(e));
      if (cfg) {
        const text = await readFile(path.join(candidateBase, cfg), "utf8");
        const m = text.match(/^\s*BeatmapDirectory\s*=\s*(.+?)\s*$/im);
        if (m?.[1]) {
          const resolved = path.isAbsolute(m[1].trim())
            ? m[1].trim()
            : path.resolve(candidateBase, m[1].trim());
          if (await stat(resolved).then((s) => s.isDirectory()).catch(() => false)) {
            detectedSongs = resolved;
          }
        }
      }
    } catch {
      // ignore cfg read error
    }
    const candSongs = detectedSongs ?? path.join(candidateBase, "Songs");
    const candSkins = path.join(candidateBase, "Skins");
    const candReplays = path.join(candidateBase, "Replays");
    const hasSongs = await stat(candSongs).then((s) => s.isDirectory()).catch(() => false);
    if (hasSongs) {
      source = "local_install";
      songsDir = candSongs;
      if (await stat(candSkins).then((s) => s.isDirectory()).catch(() => false)) {
        skinsDir = candSkins;
      } else {
        await mkdir(skinsDir, { recursive: true });
      }
      if (await stat(candReplays).then((s) => s.isDirectory()).catch(() => false)) {
        replaysDir = candReplays;
      } else {
        await mkdir(replaysDir, { recursive: true });
      }
    }
  }

  if (source === "workspace_fallback") {
    await mkdir(songsDir, { recursive: true });
    await mkdir(skinsDir, { recursive: true });
    await mkdir(replaysDir, { recursive: true });
  }

  const cacheDir = path.join(ROOT_DIR, "workspace", "cache");
  const outputDir = path.join(ROOT_DIR, "workspace", "output");
  await mkdir(cacheDir, { recursive: true });
  await mkdir(outputDir, { recursive: true });

  const settingsPath = path.join(ROOT_DIR, "workspace", "app-settings.json");
  let existingApi = {
    clientId: process.env.OSU_CLIENT_ID ?? null,
    clientSecret: process.env.OSU_CLIENT_SECRET ?? null
  };
  if (await fileExists(settingsPath)) {
    try {
      const prev = JSON.parse(await readFile(settingsPath, "utf8")) as Partial<AppSettings>;
      if (prev.osuApi) {
        existingApi = {
          clientId: prev.osuApi.clientId ?? existingApi.clientId,
          clientSecret: prev.osuApi.clientSecret ?? existingApi.clientSecret
        };
      }
    } catch {
      // ignore invalid previous settings
    }
  }

  const settings: AppSettings = AppSettingsSchema.parse({
    osuSongsDir: songsDir,
    osuSkinsDir: skinsDir,
    osuReplaysDir: replaysDir,
    danserBinPath: danserPath,
    ffmpegBinPath: ffmpegPath,
    ffprobeBinPath: ffprobePath,
    renderConfigPath,
    cacheDir,
    outputDir,
    beatmapMirrors: [
      "https://osu.direct/api/d",
      "https://beatconnect.io/b",
      "https://catboy.best/d",
      "https://api.nerinyan.moe/d"
    ],
    preferredEncoder: process.platform === "win32" ? "h264_nvenc" : "libx264",
    osuApi: existingApi
  });

  await writeFile(settingsPath, JSON.stringify(settings, null, 2), "utf8");

  return {
    source,
    songsDir,
    skinsDir,
    replaysDir,
    settingsPath
  };
}

// Oyuncu kartını çizen görünmez tarayıcı: Chrome for Testing'in chrome-headless-shell'i
// (BSD lisanslı Chromium, ayrı süreç). Sürüm sabit: puppeteer-core'un test ettiği sürüm.
function chromeHeadlessShellPlatform(): string | null {
  if (process.platform === "win32") return "win64";
  if (process.platform === "linux" && process.arch === "x64") return "linux64";
  if (process.platform === "darwin") return process.arch === "arm64" ? "mac-arm64" : "mac-x64";
  return null;
}

async function ensureChrome(): Promise<NonNullable<BootstrapStatus["chrome"]>> {
  const binaryPath = defaultChromeBinPath(path.join(ROOT_DIR, "bin"));
  const versionFile = path.join(ROOT_DIR, "bin", "chrome", "VERSION");
  let installedVersion = "";
  try {
    installedVersion = (await readFile(versionFile, "utf8")).trim();
  } catch {
    // ilk kurulum
  }

  if (!(await fileExists(binaryPath)) || installedVersion !== CHROME_HEADLESS_SHELL_VERSION) {
    const platform = chromeHeadlessShellPlatform();
    if (!platform) {
      console.warn(`[bootstrap] chrome-headless-shell bu platform için yok (${process.platform}/${process.arch}); oyuncu kartı çizilemez.`);
      return { installed: false, binaryPath, version: "" };
    }
    const url =
      `https://storage.googleapis.com/chrome-for-testing-public/${CHROME_HEADLESS_SHELL_VERSION}` +
      `/${platform}/chrome-headless-shell-${platform}.zip`;
    const chromeDir = path.join(ROOT_DIR, "bin", "chrome");
    const tmpDir = path.join(ROOT_DIR, "workspace", "tmp-bootstrap-chrome");
    await rm(tmpDir, { recursive: true, force: true });
    await mkdir(tmpDir, { recursive: true });
    const zipPath = path.join(tmpDir, "chrome-headless-shell.zip");
    console.log(`[bootstrap] Downloading chrome-headless-shell ${CHROME_HEADLESS_SHELL_VERSION} from ${url} ...`);
    await downloadFile(url, zipPath);
    // Eski sürümü sil ama .gitkeep kalsın.
    await mkdir(chromeDir, { recursive: true });
    for (const entry of await readdir(chromeDir)) {
      if (entry !== ".gitkeep") await rm(path.join(chromeDir, entry), { recursive: true, force: true });
    }
    await extractZip(zipPath, chromeDir);
    await writeFile(versionFile, `${CHROME_HEADLESS_SHELL_VERSION}\n`, "utf8");
    await rm(tmpDir, { recursive: true, force: true });
  }

  const installed = await fileExists(binaryPath);
  return { installed, binaryPath, version: installed ? CHROME_HEADLESS_SHELL_VERSION : "" };
}

export async function runBootstrap(options: { binariesOnly?: boolean } = {}): Promise<BootstrapStatus> {
  const renderConfigPath = await ensureDefaultRenderConfig();
  const ffmpeg = await ensureFfmpeg();
  const danser = await ensureDanser(path.dirname(ffmpeg.ffmpegPath));
  // Kart isteğe bağlı bir özellik: tarayıcı inmezse bootstrap başarısız sayılmaz, uyarı verilir.
  let chrome: BootstrapStatus["chrome"];
  try {
    chrome = await ensureChrome();
  } catch (err) {
    console.warn(`[bootstrap] chrome-headless-shell indirilemedi (oyuncu kartı çizilemez): ${String(err)}`);
    chrome = { installed: false, binaryPath: defaultChromeBinPath(path.join(ROOT_DIR, "bin")), version: "" };
  }
  const osuDirs = await discoverOsuDirs(
    ffmpeg.ffmpegPath,
    ffmpeg.ffprobePath,
    danser.binaryPath,
    renderConfigPath
  );

  let placeholderAssets: BootstrapStatus["placeholderAssets"] = {
    generated: false,
    hudFramePath: path.join(ROOT_DIR, "assets", "frames", "hud_placeholder.png"),
    thumbnailFramePath: path.join(
      ROOT_DIR,
      "assets",
      "frames",
      "thumbnail_frame_placeholder.png"
    ),
    modCount: 0,
    gradeCount: 0,
    flagCount: 0
  };

  if (!options.binariesOnly) {
    const composerModule = (await import("@osu-render/composer")) as {
      generatePlaceholderAssets: (assetsRoot: string) => Promise<{
        hudFramePath: string;
        thumbnailFramePath: string;
        modCount: number;
        gradeCount: number;
        flagCount: number;
      }>;
    };
    const generated = await composerModule.generatePlaceholderAssets(
      path.join(ROOT_DIR, "assets")
    );
    placeholderAssets = {
      generated: true,
      ...generated
    };
  }

  const ok =
    ffmpeg.installed &&
    danser.installed &&
    (process.platform !== "win32" || ffmpeg.nvencSmokeTestPassed) &&
    (options.binariesOnly || placeholderAssets.generated);

  const status: BootstrapStatus = BootstrapStatusSchema.parse({
    ok,
    timestamp: new Date().toISOString(),
    platform: process.platform,
    ffmpeg,
    danser,
    chrome,
    osuDirs,
    placeholderAssets
  });

  const statusPath = path.join(ROOT_DIR, "workspace", "bootstrap-status.json");
  await writeFile(statusPath, JSON.stringify(status, null, 2), "utf8");
  return status;
}

const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === __filename.toLowerCase();

if (isDirectEntry) {
  const binariesOnly = process.argv.includes("--binaries-only");
  runBootstrap({ binariesOnly })
    .then((status) => {
      console.log("[bootstrap] Completed:", JSON.stringify(status, null, 2));
      if (!status.ok) {
        process.exitCode = 1;
      }
    })
    .catch((err) => {
      console.error("[bootstrap] Error:", err);
      process.exitCode = 1;
    });
}
