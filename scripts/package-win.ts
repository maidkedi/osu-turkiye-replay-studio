import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, copyFile, lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktopDir = path.join(repoRoot, "apps", "desktop");
// Stage outside the pnpm workspace so electron-builder never walks up to pnpm-lock.yaml.
const stageDir = path.join(os.tmpdir(), "osu-replay-studio-win-stage");
const releaseDir = path.join(repoRoot, "release");

/**
 * Quotes a single argument for cmd.exe so paths/args containing spaces or
 * special characters are not split (fixes DEP0190 when shell: true is used).
 * Uses the standard Windows command-line escaping rules.
 */
function quoteWinArg(arg: string): string {
  if (arg.length > 0 && !/[\s"'\\&|()<>^,;=%]/.test(arg)) {
    return arg;
  }
  let out = '"';
  let backslashes = 0;
  for (const ch of arg) {
    if (ch === "\\") {
      backslashes++;
    } else if (ch === '"') {
      out += "\\".repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
    } else {
      out += "\\".repeat(backslashes) + ch;
      backslashes = 0;
    }
  }
  out += "\\".repeat(backslashes * 2) + '"';
  return out;
}

function runCommand(
  cmd: string,
  args: string[],
  opts?: { cwd?: string; env?: NodeJS.ProcessEnv; allowFail?: boolean; shell?: boolean }
): number {
  const useShell = opts?.shell ?? (process.platform === "win32");
  const spawnOptions = {
    cwd: opts?.cwd ?? repoRoot,
    env: opts?.env ?? process.env,
    stdio: "inherit" as const,
    shell: useShell
  };
  // Under shell:true, pass a single pre-quoted command string instead of an
  // args array (Node joins args without quoting, which triggers DEP0190).
  // cmd itself is quoted too, so executable paths containing spaces stay intact;
  // cmd.exe /s strips only the outermost quote pair Node adds, leaving the
  // inner quoted program path untouched.
  const result =
    useShell && process.platform === "win32"
      ? spawnSync([quoteWinArg(cmd), ...args.map(quoteWinArg)].join(" "), spawnOptions)
      : spawnSync(cmd, args, spawnOptions);

  if (result.error) {
    throw new Error(`Failed to run "${cmd} ${args.join(" ")}": ${result.error.message}`);
  }

  const code = result.status ?? 1;
  if (code !== 0 && !opts?.allowFail) {
    throw new Error(`Command "${cmd} ${args.join(" ")}" exited with code ${code}`);
  }

  return code;
}

function quotePs(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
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

/**
 * Converts a pnpm-deployed node_modules tree into a completely flat, symlink-free
 * node_modules directory containing all direct and transitive production dependencies.
 */
async function flattenPnpmNodeModules(nodeModulesDir: string): Promise<void> {
  if (!existsSync(nodeModulesDir)) {
    return;
  }

  const resolvedPackages = new Map<string, string>();

  // 1. Collect all top-level direct packages first (highest priority).
  for (const entry of await listPackageEntries(nodeModulesDir)) {
    if (entry.name.startsWith("@osu-render/") || isBuildOnlyPackage(entry.name)) continue;
    try {
      const realTarget = await realpath(entry.fullPath);
      resolvedPackages.set(entry.name, realTarget);
    } catch {
      // skip broken link
    }
  }

  // 2. Collect all transitive & optional native packages from .pnpm/*/node_modules/*.
  const pnpmStoreDir = path.join(nodeModulesDir, ".pnpm");
  if (existsSync(pnpmStoreDir)) {
    const storeEntries = await readdir(pnpmStoreDir);
    for (const storeEntry of storeEntries) {
      if (storeEntry === "node_modules") {
        for (const entry of await listPackageEntries(path.join(pnpmStoreDir, "node_modules"))) {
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
        continue;
      }
      const nestedNm = path.join(pnpmStoreDir, storeEntry, "node_modules");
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

  // 3. Copy every resolved package into a fresh symlink-free node_modules directory.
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

  // 4. Swap flat directory into place.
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
  console.log("[1/8] Building workspace...");
  runCommand("pnpm", ["-r", "build"]);

  console.log("[2/8] Preparing clean stage directory...");
  await rm(stageDir, { recursive: true, force: true });
  await rm(releaseDir, { recursive: true, force: true });
  await mkdir(stageDir, { recursive: true });

  console.log("[3/8] Deploying @osu-render/desktop and flattening node_modules (symlink-free)...");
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

  // Verify critical native & JS runtime modules resolve cleanly inside stageDir before packaging.
  runCommand(
    process.execPath,
    [
      "-e",
      "const sharp=require('sharp'); const canvas=require('@napi-rs/canvas'); const AdmZip=require('adm-zip'); const zod=require('zod'); console.log('Stage runtime modules OK:', typeof sharp, typeof canvas.createCanvas, typeof AdmZip, typeof zod.z);"
    ],
    { cwd: stageDir, shell: false }
  );

  console.log("[4/8] Copying built artifacts into stage...");
  const desktopDist = path.join(desktopDir, "dist");
  if (!existsSync(desktopDist)) {
    throw new Error(`Missing build output: ${desktopDist}`);
  }
  await cp(desktopDist, path.join(stageDir, "dist"), { recursive: true, dereference: true });

  const desktopElectronDist = path.join(desktopDir, "dist-electron");
  if (!existsSync(desktopElectronDist)) {
    throw new Error(`Missing build output: ${desktopElectronDist}`);
  }
  await cp(desktopElectronDist, path.join(stageDir, "dist-electron"), { recursive: true, dereference: true });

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
    if (!existsSync(sourceWasm)) {
      throw new Error(`Missing rosu-pp wasm at: ${sourceWasm}`);
    }
    await mkdir(path.dirname(stagedWasm), { recursive: true });
    await copyFile(sourceWasm, stagedWasm);
  }

  console.log("[5/8] Writing stage package.json...");
  let electronVersion = "";
  try {
    const electronPkgRaw = await readFile(path.join(desktopDir, "node_modules", "electron", "package.json"), "utf8");
    const electronPkg = JSON.parse(electronPkgRaw) as { version?: string };
    if (electronPkg.version) {
      electronVersion = electronPkg.version;
    }
  } catch {
    // fall through
  }

  const desktopPkgRaw = await readFile(path.join(desktopDir, "package.json"), "utf8");
  const desktopPkg = JSON.parse(desktopPkgRaw) as {
    version?: string;
    devDependencies?: Record<string, string>;
    dependencies?: Record<string, string>;
  };

  if (!electronVersion) {
    const declared = desktopPkg.devDependencies?.electron;
    if (!declared) {
      throw new Error("Unable to determine installed electron version.");
    }
    electronVersion = declared.replace(/^[\^~]/, "");
  }

  const flatEntries = await listPackageEntries(stageNodeModules);
  const allDeps: Record<string, string> = {};
  for (const entry of flatEntries) {
    let ver = desktopPkg.dependencies?.[entry.name] ?? "*";
    if (ver === "*" || ver.startsWith("workspace:")) {
      try {
        const pkgJson = JSON.parse(
          await readFile(path.join(entry.fullPath, "package.json"), "utf8")
        ) as { version?: string };
        if (pkgJson.version) ver = pkgJson.version;
      } catch {
        // keep fallback
      }
    }
    allDeps[entry.name] = ver;
  }

  const stagePackage = {
    name: "osu-replay-studio",
    productName: "OsuReplayStudio",
    version: desktopPkg.version ?? "0.1.0",
    description: "osu! Replay Studio - Automated osu! replay renderer & thumbnail composer",
    author: "osu! Replay Studio",
    private: true,
    type: "module",
    main: "dist-electron/main.mjs",
    packageManager: "npm@10.0.0",
    dependencies: allDeps
  };

  await writeFile(path.join(stageDir, "package.json"), `${JSON.stringify(stagePackage, null, 2)}\n`, "utf8");

  const buildSetup = process.argv.includes("--setup");
  const bundleDeps = process.argv.includes("--bundle-deps");
  const appVersion = desktopPkg.version ?? "1.0.0";

  // Write afterPack hook to prune unused Chromium locales (~40 MB saved, keeping en-US + tr).
  const afterPackPath = path.join(stageDir, "afterPack.cjs");
  await writeFile(
    afterPackPath,
    `const fs = require("node:fs");
const path = require("node:path");
exports.default = async function afterPack(context) {
  const localesDir = path.join(context.appOutDir, "locales");
  if (!fs.existsSync(localesDir)) return;
  const keep = new Set(["en-US.pak", "tr.pak"]);
  for (const entry of fs.readdirSync(localesDir)) {
    if (!keep.has(entry)) {
      fs.rmSync(path.join(localesDir, entry), { force: true });
    }
  }
};
`,
    "utf8"
  );

  if (bundleDeps) {
    const pyRuntimeBin = path.join(repoRoot, "bin", "py-runtime", "python.exe");
    const pyRenderersRoot = path.join(repoRoot, "bin", "py-renderers");
    const pyRendererNames = ["osu-taiko-renderer", "osu-catch-renderer", "osu-mania-renderer"];
    const missingPy =
      !existsSync(pyRuntimeBin) || pyRendererNames.some((name) => !existsSync(path.join(pyRenderersRoot, name)));
    if (missingPy) {
      console.log("Python runtime/renderers missing; running setup-py-renderers.ts...");
      runCommand("pnpm", ["exec", "tsx", "scripts/setup-py-renderers.ts"]);
    }
  }

  console.log(
    buildSetup
      ? `[6/8] Running electron-builder (win nsis + dir, ${bundleDeps ? "full bundled" : "thin on-demand"} mode)...`
      : `[6/8] Running electron-builder (win dir, ${bundleDeps ? "full bundled" : "thin on-demand"} mode)...`
  );
  const bundledBinResources = bundleDeps
    ? [
        {
          from: path.join(repoRoot, "bin", "danser"),
          to: "runtime/bin/danser",
          // Leave out what danser saved on this PC; it creates these again when needed.
          filter: ["**/*", "!danser.log", "!danser.db", "!settings/**", "!replays/**"]
        },
        {
          from: path.join(repoRoot, "bin", "ffmpeg"),
          to: "runtime/bin/ffmpeg",
          filter: ["**/*", "!ffplay.exe"]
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
    compression: buildSetup ? "maximum" : "normal",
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
    win: {
      target: buildSetup ? ["nsis", "dir"] : ["dir"],
      signAndEditExecutable: false
    },
    ...(buildSetup
      ? {
          nsis: {
            include: path.join(repoRoot, "scripts", "installer.nsh"),
            oneClick: false,
            perMachine: false,
            allowToChangeInstallationDirectory: true,
            createDesktopShortcut: true,
            createStartMenuShortcut: true,
            shortcutName: "osu!türkiye Replay Studio",
            artifactName: "OsuTurkiyeReplayStudio-Setup-${version}.exe"
          }
        }
      : {})
  };

  const stageConfigPath = path.join(stageDir, "electron-builder.json");
  await writeFile(stageConfigPath, `${JSON.stringify(stageConfig, null, 2)}\n`, "utf8");

  const electronBuilderBin = path.join(
    repoRoot,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "electron-builder.cmd" : "electron-builder"
  );
  const builderArgs = buildSetup
    ? ["--win", "nsis", "dir", "--publish", "never", "--config", stageConfigPath]
    : ["--win", "dir", "--publish", "never", "--config", stageConfigPath];
  runCommand(electronBuilderBin, builderArgs, {
    cwd: stageDir
  });

  if (buildSetup) {
    const setupPath = path.join(releaseDir, `OsuTurkiyeReplayStudio-Setup-${appVersion}.exe`);
    const blockmapPath = `${setupPath}.blockmap`;
    const latestYmlPath = path.join(releaseDir, "latest.yml");
    if (!existsSync(setupPath)) {
      throw new Error(`Expected NSIS setup executable not found: ${setupPath}`);
    }
    if (!existsSync(blockmapPath)) {
      throw new Error(`Expected NSIS blockmap not found: ${blockmapPath}`);
    }
    if (!existsSync(latestYmlPath)) {
      throw new Error(`Expected auto-update metadata latest.yml not found: ${latestYmlPath}`);
    }
    const setupMb = ((await stat(setupPath)).size / (1024 * 1024)).toFixed(1);
    console.log(`Setup EXE:   ${setupPath} (${setupMb} MB)`);
    console.log(`Blockmap:    ${blockmapPath}`);
    console.log(`Auto-Update: ${latestYmlPath}`);
  }

  console.log("[7/8] Verifying packaged executable and unpacked native modules...");
  const exePath = path.join(releaseDir, "win-unpacked", "OsuReplayStudio.exe");
  if (!existsSync(exePath) || !(await stat(exePath)).isFile()) {
    throw new Error(`Packaged executable not found: ${exePath}`);
  }
  const unpackedDir = path.join(releaseDir, "win-unpacked", "resources", "app.asar.unpacked");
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
  const runtimeDir = path.join(releaseDir, "win-unpacked", "resources", "runtime");
  if (!existsSync(path.join(runtimeDir, "rosu-pp-202607", "rosu_pp_202607.wasm"))) {
    throw new Error("Expected bundled rosu_pp_202607.wasm missing.");
  }
  if (bundleDeps) {
    for (const requiredRel of [
      path.join("bin", "py-runtime", "python.exe"),
      path.join("bin", "py-renderers", "osu-taiko-renderer"),
      path.join("bin", "py-renderers", "osu-catch-renderer"),
      path.join("bin", "py-renderers", "osu-mania-renderer")
    ]) {
      const checkPath = path.join(runtimeDir, requiredRel);
      if (!existsSync(checkPath)) {
        throw new Error(`Expected bundled Python runtime/renderer missing: ${checkPath}`);
      }
    }
  }

  console.log("[8/8] Creating Desktop shortcut...");
  const desktopRoot = path.join(process.env.USERPROFILE || os.homedir(), "Desktop");
  await mkdir(desktopRoot, { recursive: true });
  const shortcutPath = path.join(desktopRoot, "osu! Replay Studio.lnk");

  const psScript = [
    `$ws = New-Object -ComObject WScript.Shell`,
    `$sc = $ws.CreateShortcut(${quotePs(shortcutPath)})`,
    `$sc.WindowStyle = 1`,
    `$sc.TargetPath = ${quotePs(exePath)}`,
    `$sc.WorkingDirectory = ${quotePs(path.dirname(exePath))}`,
    `$sc.IconLocation = ${quotePs(`${exePath},0`)}`,
    `$sc.Description = ${quotePs("osu! Replay Studio")}`,
    `$sc.Save()`,
    `exit 0`
  ].join("; ");

  const psResult = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", psScript],
    { cwd: repoRoot, env: process.env, stdio: "inherit", shell: false }
  );

  if (psResult.error || (psResult.status ?? 1) !== 0 || !existsSync(shortcutPath)) {
    throw new Error(`Failed to create desktop shortcut at ${shortcutPath}`);
  }

  console.log("");
  console.log("=== Packaging complete ===");
  console.log(`Executable:  ${exePath}`);
  console.log(`Shortcut:    ${shortcutPath}`);
  console.log(`Electron:    ${electronVersion}`);
}

try {
  await main();
} finally {
  if (!process.argv.includes("--keep-stage")) {
    await rm(stageDir, { recursive: true, force: true });
  }
}
