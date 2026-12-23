import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  cp,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import sharp from "sharp";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktopDir = path.join(repoRoot, "apps", "desktop");
const stageDir = path.join(os.tmpdir(), "osu-replay-studio-linux-stage");
const releaseDir = path.join(repoRoot, "release");
const binDanserDir = path.join(repoRoot, "bin", "danser");
const binFfmpegDir = path.join(repoRoot, "bin", "ffmpeg");

const FALLBACK_DANSER_LINUX_URL =
  "https://github.com/Wieku/danser-go/releases/download/0.12.1/danser-0.12.1-linux.zip";
const FFMPEG_LINUX_URL =
  "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n8.1-latest-linux64-gpl-8.1.tar.xz";

function runCommand(
  cmd: string,
  args: string[],
  opts?: { cwd?: string; env?: NodeJS.ProcessEnv; allowFail?: boolean; shell?: boolean }
): number {
  const result = spawnSync(cmd, args, {
    cwd: opts?.cwd ?? repoRoot,
    env: opts?.env ?? process.env,
    stdio: "inherit",
    shell: opts?.shell ?? false
  });

  if (result.error) {
    throw new Error(`Failed to run "${cmd} ${args.join(" ")}": ${result.error.message}`);
  }

  const code = result.status ?? 1;
  if (code !== 0 && !opts?.allowFail) {
    throw new Error(`Command "${cmd} ${args.join(" ")}" exited with code ${code}`);
  }
  return code;
}

async function downloadToFile(url: string, targetPath: string): Promise<void> {
  console.log(`Downloading ${url} ...`);
  const res = await fetch(url, {
    headers: { "User-Agent": "osu-turkiye-replay-studio-packager" },
    redirect: "follow",
    signal: AbortSignal.timeout(180_000)
  });
  if (!res.ok) {
    throw new Error(`Download failed (${res.status}) for ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength === 0) {
    throw new Error(`Downloaded empty file from ${url}`);
  }
  await mkdir(path.dirname(targetPath), { recursive: true });
  await writeFile(targetPath, buf);
}

async function resolveLatestDanserLinuxUrl(): Promise<string> {
  try {
    const res = await fetch("https://api.github.com/repos/Wieku/danser-go/releases/latest", {
      headers: {
        "User-Agent": "osu-turkiye-replay-studio-packager",
        Accept: "application/vnd.github+json"
      },
      signal: AbortSignal.timeout(30_000)
    });
    if (res.ok) {
      const payload = (await res.json()) as {
        assets?: Array<{ name?: string; browser_download_url?: string }>;
      };
      const match = payload.assets?.find(
        (a) => typeof a.name === "string" && /linux\.zip$/i.test(a.name) && a.browser_download_url
      );
      if (match?.browser_download_url) {
        return match.browser_download_url;
      }
    }
  } catch {
    // Fall back to known stable release URL.
  }
  return FALLBACK_DANSER_LINUX_URL;
}

async function ensureLinuxBinaries(refreshDeps: boolean): Promise<void> {
  const tmpDir = path.join(os.tmpdir(), "osu-replay-studio-linux-deps");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(tmpDir, { recursive: true });

  try {
    // 1. danser-go (Linux x64)
    const danserCli = path.join(binDanserDir, "danser-cli");
    if (refreshDeps || !existsSync(danserCli)) {
      await rm(binDanserDir, { recursive: true, force: true });
      await mkdir(binDanserDir, { recursive: true });

      const danserUrl = await resolveLatestDanserLinuxUrl();
      const zipPath = path.join(tmpDir, "danser-linux.zip");
      await downloadToFile(danserUrl, zipPath);

      const extractDir = path.join(tmpDir, "danser-extract");
      await mkdir(extractDir, { recursive: true });
      const zip = new AdmZip(zipPath);
      zip.extractAllTo(extractDir, true);

      // Flatten single wrapper directory if present.
      const entries = await readdir(extractDir, { withFileTypes: true });
      let sourceRoot = extractDir;
      if (entries.length === 1 && entries[0].isDirectory()) {
        sourceRoot = path.join(extractDir, entries[0].name);
      }

      await cp(sourceRoot, binDanserDir, { recursive: true, dereference: true });

      // Ensure executable bit on danser-cli and readable bits on shared libs/assets.
      const danserFiles = await readdir(binDanserDir, { withFileTypes: true });
      for (const entry of danserFiles) {
        if (!entry.isFile()) continue;
        const full = path.join(binDanserDir, entry.name);
        if (entry.name === "danser-cli" || entry.name === "danser") {
          await chmod(full, 0o755);
        } else if (entry.name.endsWith(".so") || entry.name.includes(".so.") || entry.name.endsWith(".dpak")) {
          await chmod(full, 0o644);
        }
      }

      if (!existsSync(danserCli)) {
        throw new Error(`Expected Linux binary not found after extract: ${danserCli}`);
      }

      // Probe capabilities on Linux so capabilities.json is accurate.
      let helpOutput = "";
      if (process.platform === "linux") {
        const probe = spawnSync(danserCli, ["-h"], {
          cwd: binDanserDir,
          env: {
            ...process.env,
            LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH
              ? `${binDanserDir}:${process.env.LD_LIBRARY_PATH}`
              : binDanserDir
          },
          encoding: "utf8"
        });
        helpOutput = `${probe.stdout ?? ""}\n${probe.stderr ?? ""}`;
      }

      const flagMatches = [...new Set(helpOutput.match(/-[a-zA-Z][a-zA-Z0-9_-]*/g) ?? [])];
      const capabilities = {
        probedAt: new Date().toISOString(),
        binaryPath: "danser-cli",
        supportedFlags: flagMatches,
        hasSettings: helpOutput.includes("-settings"),
        hasReplay: helpOutput.includes("-replay"),
        hasOut: helpOutput.includes("-out"),
        hasRecord: helpOutput.includes("-record")
      };
      await writeFile(path.join(binDanserDir, "capabilities.json"), JSON.stringify(capabilities, null, 2), "utf8");
      console.log(`danser-go ready: ${danserCli}`);
    }

    // 2. static FFmpeg & FFprobe (Linux x64 GPL, skipping ffplay)
    const ffmpegBin = path.join(binFfmpegDir, "ffmpeg");
    const ffprobeBin = path.join(binFfmpegDir, "ffprobe");
    if (refreshDeps || !existsSync(ffmpegBin) || !existsSync(ffprobeBin)) {
      await rm(binFfmpegDir, { recursive: true, force: true });
      await mkdir(binFfmpegDir, { recursive: true });

      const tarPath = path.join(tmpDir, "ffmpeg-linux64-gpl.tar.xz");
      await downloadToFile(FFMPEG_LINUX_URL, tarPath);

      const extractDir = path.join(tmpDir, "ffmpeg-extract");
      await mkdir(extractDir, { recursive: true });
      // Only the two binaries are needed. GNU tar matches patterns only when asked to; bsdtar always does.
      const wildcards = process.platform === "linux" ? ["--wildcards"] : [];
      runCommand("tar", ["-xJf", tarPath, "-C", extractDir, ...wildcards, "*/bin/ffmpeg", "*/bin/ffprobe"]);

      // Locate ffmpeg and ffprobe under <extracted>/bin/.
      const topEntries = await readdir(extractDir, { withFileTypes: true });
      const topDir = topEntries.find((e) => e.isDirectory());
      if (!topDir) {
        throw new Error("Unexpected FFmpeg tar.xz layout: missing top directory.");
      }
      const extractedBinDir = path.join(extractDir, topDir.name, "bin");
      await copyFile(path.join(extractedBinDir, "ffmpeg"), ffmpegBin);
      await copyFile(path.join(extractedBinDir, "ffprobe"), ffprobeBin);
      await chmod(ffmpegBin, 0o755);
      await chmod(ffprobeBin, 0o755);
      console.log(`FFmpeg ready: ${ffmpegBin}, ${ffprobeBin}`);
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

async function listPackageEntries(nmDir: string): Promise<Array<{ name: string; fullPath: string }>> {
  if (!existsSync(nmDir)) return [];
  const results: Array<{ name: string; fullPath: string }> = [];
  const entries = await readdir(nmDir);
  for (const entry of entries) {
    if (entry === ".pnpm" || entry === ".bin" || entry.startsWith(".")) continue;
    const fullPath = path.join(nmDir, entry);
    if (entry.startsWith("@")) {
      let scoped: string[] = [];
      try {
        scoped = await readdir(fullPath);
      } catch {
        continue;
      }
      for (const pkg of scoped) {
        results.push({ name: `${entry}/${pkg}`, fullPath: path.join(fullPath, pkg) });
      }
    } else {
      results.push({ name: entry, fullPath });
    }
  }
  return results;
}

const BUILD_ONLY_EXACT = new Set([
  "vite",
  "esbuild",
  "rollup",
  "tailwindcss",
  "lightningcss",
  "postcss",
  "autoprefixer",
  "typescript",
  "vitest",
  "tsx",
  "electron",
  "electron-builder",
  "app-builder-lib",
  "builder-util",
  "magic-string",
  "enhanced-resolve",
  "tinyglobby",
  "jiti",
  "fsevents",
  "lucide-react",
  "react",
  "react-dom",
  "scheduler"
]);

const BUILD_ONLY_PREFIXES = [
  "@esbuild/",
  "@rollup/",
  "@tailwindcss/",
  "@types/",
  "lightningcss-",
  "@vitest/",
  "@vitejs/",
  "@jridgewell/"
];

function isBuildOnlyPackage(pkgName: string): boolean {
  if (BUILD_ONLY_EXACT.has(pkgName)) return true;
  return BUILD_ONLY_PREFIXES.some((prefix) => pkgName.startsWith(prefix));
}

async function flattenPnpmNodeModules(nodeModulesDir: string): Promise<void> {
  if (!existsSync(nodeModulesDir)) return;

  const resolvedPackages = new Map<string, string>();

  for (const entry of await listPackageEntries(nodeModulesDir)) {
    if (entry.name.startsWith("@osu-render/") || isBuildOnlyPackage(entry.name)) continue;
    try {
      resolvedPackages.set(entry.name, await realpath(entry.fullPath));
    } catch {
      // skip broken link
    }
  }

  const pnpmStoreDir = path.join(nodeModulesDir, ".pnpm");
  if (existsSync(pnpmStoreDir)) {
    const storeEntries = await readdir(pnpmStoreDir);
    for (const storeEntry of storeEntries) {
      const nestedNm =
        storeEntry === "node_modules"
          ? path.join(pnpmStoreDir, "node_modules")
          : path.join(pnpmStoreDir, storeEntry, "node_modules");
      if (!existsSync(nestedNm)) continue;
      for (const entry of await listPackageEntries(nestedNm)) {
        if (
          entry.name.startsWith("@osu-render/") ||
          isBuildOnlyPackage(entry.name) ||
          resolvedPackages.has(entry.name)
        ) {
          continue;
        }
        try {
          resolvedPackages.set(entry.name, await realpath(entry.fullPath));
        } catch {
          // skip
        }
      }
    }
  }

  const flatDir = `${nodeModulesDir}_flat`;
  await rm(flatDir, { recursive: true, force: true });
  await mkdir(flatDir, { recursive: true });

  for (const [pkgName, sourcePath] of resolvedPackages.entries()) {
    const destPath = path.join(flatDir, ...pkgName.split("/"));
    await mkdir(path.dirname(destPath), { recursive: true });
    await cp(sourcePath, destPath, {
      recursive: true,
      dereference: true,
      filter: (src) => {
        const base = path.basename(src);
        return base !== ".bin" && base !== ".pnpm";
      }
    });
  }

  await rm(nodeModulesDir, { recursive: true, force: true });
  await rename(flatDir, nodeModulesDir);
}

async function assertZeroSymlinks(rootDir: string): Promise<void> {
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    const entries = await readdir(current);
    for (const entry of entries) {
      const fullPath = path.join(current, entry);
      const info = await lstat(fullPath);
      if (info.isSymbolicLink()) {
        throw new Error(`Unexpected symlink remained in staged node_modules: ${fullPath}`);
      }
      if (info.isDirectory()) {
        stack.push(fullPath);
      }
    }
  }
}

async function main(): Promise<void> {
  const refreshDeps = process.argv.includes("--refresh-deps");
  const bundleDeps = process.argv.includes("--bundle-deps");

  if (bundleDeps) {
    console.log("[1/8] Ensuring Linux x64 binaries (danser-go + static ffmpeg/ffprobe)...");
    await ensureLinuxBinaries(refreshDeps);
  } else {
    console.log("[1/8] Thin Linux build mode (skipping bundled bin/ download; downloaded on first launch)...");
  }

  console.log("[2/8] Building workspace...");
  runCommand("pnpm", ["-r", "build"]);

  console.log("[3/8] Preparing clean stage directory...");
  await rm(stageDir, { recursive: true, force: true });
  await rm(releaseDir, { recursive: true, force: true });
  await mkdir(stageDir, { recursive: true });

  console.log("[4/8] Deploying @osu-render/desktop and flattening node_modules (symlink-free)...");
  const deployLegacy = runCommand(
    "pnpm",
    ["deploy", "--filter", "@osu-render/desktop", "--prod", "--legacy", stageDir],
    { allowFail: true }
  );
  if (deployLegacy !== 0) {
    runCommand("pnpm", ["deploy", "--filter", "@osu-render/desktop", "--prod", stageDir]);
  }

  const stageNodeModules = path.join(stageDir, "node_modules");
  await flattenPnpmNodeModules(stageNodeModules);
  await assertZeroSymlinks(stageNodeModules);

  runCommand(
    process.execPath,
    [
      "-e",
      "const sharp=require('sharp'); const canvas=require('@napi-rs/canvas'); const AdmZip=require('adm-zip'); const zod=require('zod'); console.log('Stage runtime modules OK:', typeof sharp, typeof canvas.createCanvas, typeof AdmZip, typeof zod.z);"
    ],
    { cwd: stageDir }
  );

  console.log("[5/8] Copying built artifacts and generating app icon...");
  await cp(path.join(desktopDir, "dist"), path.join(stageDir, "dist"), { recursive: true, dereference: true });
  await cp(path.join(desktopDir, "dist-electron"), path.join(stageDir, "dist-electron"), {
    recursive: true,
    dereference: true
  });

  const stagedWasm = path.join(stageDir, "dist-electron", "vendor", "rosu-pp-202607", "rosu_pp_202607.wasm");
  if (!existsSync(stagedWasm)) {
    const sourceWasm = path.join(
      repoRoot,
      "packages",
      "osu-data",
      "vendor",
      "rosu-pp-202607",
      "rosu_pp_202607.wasm"
    );
    await mkdir(path.dirname(stagedWasm), { recursive: true });
    await copyFile(sourceWasm, stagedWasm);
  }

  const iconSource = path.join(repoRoot, "assets", "design_kit", "osutr_logo", "logo.png");
  const iconPath = path.join(stageDir, "icon.png");
  await sharp(iconSource)
    .resize(512, 512, { fit: "contain", background: { r: 11, g: 14, b: 20, alpha: 0 } })
    .png()
    .toFile(iconPath);

  console.log("[6/8] Writing stage package.json and electron-builder config...");
  let electronVersion = "";
  try {
    const electronPkgRaw = await readFile(path.join(desktopDir, "node_modules", "electron", "package.json"), "utf8");
    const electronPkg = JSON.parse(electronPkgRaw) as { version?: string };
    if (electronPkg.version) electronVersion = electronPkg.version;
  } catch {
    // fall through
  }

  const desktopPkgRaw = await readFile(path.join(desktopDir, "package.json"), "utf8");
  const desktopPkg = JSON.parse(desktopPkgRaw) as {
    version?: string;
    devDependencies?: Record<string, string>;
  };

  if (!electronVersion) {
    const declared = desktopPkg.devDependencies?.electron;
    if (!declared) throw new Error("Unable to determine installed electron version.");
    electronVersion = declared.replace(/^[\^~]/, "");
  }

  const appVersion = desktopPkg.version ?? "1.0.0";
  const allDeps: Record<string, string> = {};
  for (const entry of await listPackageEntries(stageNodeModules)) {
    let ver = "*";
    try {
      const pkgJson = JSON.parse(
        await readFile(path.join(entry.fullPath, "package.json"), "utf8")
      ) as { version?: string };
      if (pkgJson.version) ver = pkgJson.version;
    } catch {
      // keep fallback
    }
    allDeps[entry.name] = ver;
  }

  const stagePackage = {
    name: "osu-replay-studio",
    productName: "OsuReplayStudio",
    version: appVersion,
    description: "osu!türkiye Replay Studio - Automated osu! replay renderer & thumbnail composer",
    author: "osu!türkiye Replay Studio",
    private: true,
    type: "module",
    main: "dist-electron/main.mjs",
    packageManager: "npm@10.0.0",
    dependencies: allDeps
  };
  await writeFile(path.join(stageDir, "package.json"), `${JSON.stringify(stagePackage, null, 2)}\n`, "utf8");

  const afterPackPath = path.join(stageDir, "afterPack.cjs");
  await writeFile(
    afterPackPath,
    `const fs = require("node:fs");
const path = require("node:path");
exports.default = async function afterPack(context) {
  const outDir = context.appOutDir;
  const localesDir = path.join(outDir, "locales");
  if (fs.existsSync(localesDir)) {
    const keep = new Set(["en-US.pak", "tr.pak"]);
    for (const entry of fs.readdirSync(localesDir)) {
      if (!keep.has(entry)) {
        fs.rmSync(path.join(localesDir, entry), { force: true });
      }
    }
  }

  const execBins = [
    path.join(outDir, "OsuReplayStudio"),
    path.join(outDir, "resources", "runtime", "bin", "danser", "danser-cli"),
    path.join(outDir, "resources", "runtime", "bin", "ffmpeg", "ffmpeg"),
    path.join(outDir, "resources", "runtime", "bin", "ffmpeg", "ffprobe")
  ];
  for (const bin of execBins) {
    if (fs.existsSync(bin)) {
      fs.chmodSync(bin, 0o755);
    }
  }

  const launcherPath = path.join(outDir, "run.sh");
  fs.writeFileSync(
    launcherPath,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"',
      "EXTRA_ARGS=()",
      'if [ ! -u "$DIR/chrome-sandbox" ]; then',
      "  EXTRA_ARGS+=(--no-sandbox)",
      "fi",
      'exec "$DIR/OsuReplayStudio" "\${EXTRA_ARGS[@]}" "$@"'
    ].join("\\n") + "\\n",
    "utf8"
  );
  fs.chmodSync(launcherPath, 0o755);

  const readmePath = path.join(outDir, "README-LINUX.txt");
  fs.writeFileSync(
    readmePath,
    [
      "osu!turkiye Replay Studio (Linux x64)",
      "=====================================",
      "Run with: ./run.sh",
      "",
      "Bundled dependencies:",
      "- danser-cli + libbass*.so + assets.dpak",
      "- static ffmpeg + ffprobe (libx264 default encoder)",
      "- rosu-pp-202607 WASM PP engine",
      "- sharp & @napi-rs/canvas native addons",
      "- All fonts, flags, mod/grade icons and osu!turkiye templates",
      "",
      "User data directory (writable, persistent):",
      "  ~/.local/share/OsuTurkiyeReplayStudio"
    ].join("\\n") + "\\n",
    "utf8"
  );
};
`,
    "utf8"
  );

  const bundledBinResources = bundleDeps
    ? [
        {
          from: binDanserDir,
          to: "runtime/bin/danser",
          filter: ["**/*", "!danser.log", "!danser.db", "!settings/**", "!replays/**"]
        },
        {
          from: binFfmpegDir,
          to: "runtime/bin/ffmpeg",
          filter: ["**/*", "!ffplay", "!ffplay.exe"]
        },
        {
          from: path.join(repoRoot, "bin", "py-runtime"),
          to: "runtime/bin/py-runtime",
          filter: ["**/*", "!**/__pycache__/**"]
        },
        {
          from: path.join(repoRoot, "bin", "py-renderers"),
          to: "runtime/bin/py-renderers",
          filter: ["**/*", "!**/__pycache__/**"]
        }
      ]
    : [];

  const stageConfig = {
    appId: "com.osuturkiye.replaystudio",
    productName: "OsuReplayStudio",
    executableName: "OsuReplayStudio",
    electronVersion,
    npmRebuild: false,
    compression: "normal",
    afterPack: afterPackPath,
    directories: { output: releaseDir },
    publish: [
      {
        provider: "github",
        owner: "maidkedi",
        repo: "osu-turkiye-replay-studio",
        releaseType: "release"
      }
    ],
    asar: true,
    asarUnpack: [
      "**/*.node",
      "**/*.wasm",
      "**/node_modules/sharp/**",
      "**/node_modules/@img/**",
      "**/node_modules/@napi-rs/**"
    ],
    files: ["dist/**/*", "dist-electron/**/*", "node_modules/**/*", "package.json", "!**/*.map"],
    extraResources: [
      ...bundledBinResources,
      {
        from: path.join(repoRoot, "assets"),
        to: "runtime/assets",
        filter: ["**/*", "!**/*.pdf"]
      },
      {
        from: path.join(repoRoot, "config"),
        to: "runtime/config",
        filter: ["*.json"]
      },
      {
        from: path.join(repoRoot, "packages", "osu-data", "vendor", "rosu-pp-202607", "rosu_pp_202607.wasm"),
        to: "runtime/rosu-pp-202607/rosu_pp_202607.wasm"
      }
    ],
    linux: {
      target: [
        { target: "AppImage", arch: ["x64"] },
        { target: "tar.gz", arch: ["x64"] },
        { target: "dir", arch: ["x64"] }
      ],
      category: "AudioVideo",
      icon: iconPath,
      executableName: "OsuReplayStudio",
      artifactName: "OsuTurkiyeReplayStudio-${version}-linux-${arch}.${ext}"
    },
    appImage: {
      artifactName: "OsuTurkiyeReplayStudio-${version}-linux-x86_64.AppImage"
    }
  };

  const stageConfigPath = path.join(stageDir, "electron-builder.json");
  await writeFile(stageConfigPath, `${JSON.stringify(stageConfig, null, 2)}\n`, "utf8");

  console.log(`[7/8] Running electron-builder (linux AppImage + tar.gz + dir, ${bundleDeps ? "full bundled" : "thin on-demand"})...`);
  const electronBuilderBin = path.join(repoRoot, "node_modules", ".bin", "electron-builder");
  runCommand(electronBuilderBin, ["--linux", "--x64", "--publish", "never", "--config", stageConfigPath], {
    cwd: stageDir,
    // `compression` does not reach tar.gz: electron-builder always uses the slowest gzip level (9) there.
    env: { ELECTRON_BUILDER_COMPRESSION_LEVEL: "5", ...process.env }
  });

  console.log("[8/8] Verifying Linux release artifacts...");
  const releaseEntries = await readdir(releaseDir);
  console.log("Release outputs:", releaseEntries.join(", "));

  const expectedAppImage = path.join(releaseDir, `OsuTurkiyeReplayStudio-${appVersion}-linux-x86_64.AppImage`);
  const expectedTarGz = path.join(releaseDir, `OsuTurkiyeReplayStudio-${appVersion}-linux-x64.tar.gz`);

  // Normalize tar.gz filename if electron-builder emitted a slightly different arch tag.
  if (!existsSync(expectedTarGz)) {
    const producedTar = releaseEntries.find((f) => f.endsWith(".tar.gz"));
    if (producedTar) {
      await rename(path.join(releaseDir, producedTar), expectedTarGz);
      console.log(`Renamed ${producedTar} -> ${path.basename(expectedTarGz)}`);
    }
  }

  if (!existsSync(expectedAppImage)) {
    throw new Error(`Expected AppImage not found: ${expectedAppImage}`);
  }
  if (!existsSync(expectedTarGz)) {
    throw new Error(`Expected tar.gz not found: ${expectedTarGz}`);
  }

  await chmod(expectedAppImage, 0o755);

  const unpackedDir = path.join(releaseDir, "linux-unpacked", "resources", "app.asar.unpacked");
  for (const requiredRel of [
    path.join("node_modules", "sharp"),
    path.join("node_modules", "@img"),
    path.join("node_modules", "@napi-rs")
  ]) {
    const checkPath = path.join(unpackedDir, requiredRel);
    if (!existsSync(checkPath)) {
      throw new Error(`Expected unpacked native dependency missing: ${checkPath}`);
    }
  }

  const appImgMb = ((await stat(expectedAppImage)).size / (1024 * 1024)).toFixed(1);
  const tarMb = ((await stat(expectedTarGz)).size / (1024 * 1024)).toFixed(1);
  console.log("");
  console.log("=== Linux packaging complete ===");
  console.log(`AppImage: ${expectedAppImage} (${appImgMb} MB)`);
  console.log(`Tarball:  ${expectedTarGz} (${tarMb} MB)`);
  console.log(`Electron: ${electronVersion}`);
}

try {
  await main();
} finally {
  if (!process.argv.includes("--keep-stage")) {
    await rm(stageDir, { recursive: true, force: true });
  }
}
