import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { createReadStream } from "node:fs";
import { cp, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const BIN_DIR = path.join(REPO_ROOT, "bin");
const PY_RUNTIME_SRC = path.join(BIN_DIR, "py-runtime");
const PY_RENDERERS_SRC = path.join(BIN_DIR, "py-renderers");

const DEPS_DIR = path.join(REPO_ROOT, "workspace", "deps-dist");

const RENDERER_DIRS = ["osu-taiko-renderer", "osu-catch-renderer", "osu-mania-renderer"];
const SKIP_NAMES = new Set(["__pycache__", ".git", ".mypy_cache", ".pytest_cache"]);
const SKIP_EXTENSIONS = new Set([".pyc", ".pyo"]);

const platformKey = `${process.platform}-${process.arch}`;
const isWindows = process.platform === "win32";

function fail(message: string): never {
  throw new Error(message);
}

function pythonBinPath(runtimeDir: string): string {
  return isWindows
    ? path.join(runtimeDir, "python.exe")
    : path.join(runtimeDir, "bin", "python3");
}

function assertSources(): void {
  if (!existsSync(PY_RUNTIME_SRC)) {
    fail(`Missing portable Python runtime at ${PY_RUNTIME_SRC}. Run: tsx scripts/setup-py-renderers.ts`);
  }
  if (!existsSync(pythonBinPath(PY_RUNTIME_SRC))) {
    fail(`Portable Python binary missing: ${pythonBinPath(PY_RUNTIME_SRC)}`);
  }
  if (!existsSync(PY_RENDERERS_SRC)) {
    fail(`Missing renderer sources at ${PY_RENDERERS_SRC}. Run: tsx scripts/setup-py-renderers.ts`);
  }
  for (const name of RENDERER_DIRS) {
    if (!existsSync(path.join(PY_RENDERERS_SRC, name))) {
      fail(`Missing renderer repository: ${path.join(PY_RENDERERS_SRC, name)}`);
    }
  }
}

async function copyTreeClean(src: string, dest: string): Promise<void> {
  await mkdir(dest, { recursive: true });
  const entries = await readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP_NAMES.has(entry.name)) continue;
    if (SKIP_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyTreeClean(srcPath, destPath);
    } else if (entry.isFile()) {
      await cp(srcPath, destPath, { recursive: false });
    }
  }
}

function run(command: string, args: string[], label: string): void {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error) {
    fail(`${label} failed to start (${command}): ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`${label} failed with exit code ${result.status}`);
  }
}

async function computeSha256(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  const stream = createReadStream(filePath);
  await new Promise<void>((resolve, reject) => {
    stream.on("data", (chunk: Buffer) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve());
  });
  return hash.digest("hex");
}

async function main(): Promise<void> {
  assertSources();

  const stageDir = path.join(DEPS_DIR, `stage-${platformKey}`);
  await rm(stageDir, { recursive: true, force: true });

  try {
    await mkdir(DEPS_DIR, { recursive: true });
    await mkdir(stageDir, { recursive: true });

    console.log(`[build-deps-bundle] Staging py-runtime for ${platformKey}...`);
    await copyTreeClean(PY_RUNTIME_SRC, path.join(stageDir, "py-runtime"));

    console.log(`[build-deps-bundle] Staging py-renderers for ${platformKey}...`);
    await copyTreeClean(PY_RENDERERS_SRC, path.join(stageDir, "py-renderers"));

    let archivePath: string;
    if (isWindows) {
      archivePath = path.join(DEPS_DIR, `py-bundle-${platformKey}.zip`);
      await rm(archivePath, { force: true });
      run(
        "tar.exe",
        ["-a", "-cf", archivePath, "-C", stageDir, "py-runtime", "py-renderers"],
        "tar.exe (zip)"
      );
    } else {
      archivePath = path.join(DEPS_DIR, `py-bundle-${platformKey}.tar.gz`);
      await rm(archivePath, { force: true });
      run("tar", ["-czf", archivePath, "-C", stageDir, "py-runtime", "py-renderers"], "tar (tar.gz)");
    }

    if (!existsSync(archivePath)) {
      fail(`Archive was not produced: ${archivePath}`);
    }

    const { size: sizeBytes } = await stat(archivePath);
    const sha256 = await computeSha256(archivePath);

    const meta = {
      platformKey,
      fileName: path.basename(archivePath),
      archivePath,
      sizeBytes,
      sha256,
      builtAt: new Date().toISOString()
    };

    const metaPath = path.join(DEPS_DIR, `py-bundle-${platformKey}.meta.json`);
    await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`, "utf8");

    console.log(JSON.stringify({ ...meta, metaPath }, null, 2));
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error("[build-deps-bundle] ERROR:", err instanceof Error ? err.message : err);
  process.exit(1);
});
