import dns from "node:dns";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

try {
  dns.setDefaultResultOrder("ipv4first");
} catch {
  // ignore
}

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const PY_RUNTIME_DIR = path.join(REPO_ROOT, "bin", "py-runtime");
const PY_RENDERERS_DIR = path.join(REPO_ROOT, "bin", "py-renderers");

const PY_STANDALONE_RELEASE = "20261215";
const PY_STANDALONE_VERSION = "3.12.16";
const PY_URLS: Record<"win32" | "linux", string> = {
  win32: `https://github.com/astral-sh/python-build-standalone/releases/download/${PY_STANDALONE_RELEASE}/cpython-${PY_STANDALONE_VERSION}%2B${PY_STANDALONE_RELEASE}-x86_64-pc-windows-msvc-install_only_stripped.tar.gz`,
  linux: `https://github.com/astral-sh/python-build-standalone/releases/download/${PY_STANDALONE_RELEASE}/cpython-${PY_STANDALONE_VERSION}%2B${PY_STANDALONE_RELEASE}-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz`
};

const RENDERER_REPOS: Array<{ name: string; url: string; module: string }> = [
  {
    name: "osu-taiko-renderer",
    url: "https://github.com/R3dWolfie/osu-taiko-renderer.git",
    module: "osu_taiko_renderer"
  },
  {
    name: "osu-catch-renderer",
    url: "https://github.com/R3dWolfie/osu-catch-renderer.git",
    module: "osu_catch_renderer"
  },
  {
    name: "osu-mania-renderer",
    url: "https://github.com/R3dWolfie/osu-mania-renderer.git",
    module: "osu_mania_renderer_v2"
  }
];

const PIP_PACKAGES = ["moderngl>=5.10", "osrparse>=7.0", "Pillow>=10.0", "numpy>=2.0", "soundfile>=0.12"];

export function getPortablePythonBin(runtimeDir = PY_RUNTIME_DIR, platform = process.platform): string {
  return platform === "win32"
    ? path.join(runtimeDir, "python.exe")
    : path.join(runtimeDir, "bin", "python3");
}

function buildPythonPath(renderersDir = PY_RENDERERS_DIR): string {
  return RENDERER_REPOS.map((r) => path.join(renderersDir, r.name)).join(path.delimiter);
}

function verifyAllImports(pythonBin: string): boolean {
  if (!existsSync(pythonBin)) return false;
  for (const repo of RENDERER_REPOS) {
    if (!existsSync(path.join(PY_RENDERERS_DIR, repo.name))) return false;
  }
  try {
    const code = [
      "import moderngl, osrparse, PIL, numpy, soundfile",
      ...RENDERER_REPOS.map((r) => `import ${r.module}`),
      "print('PY_RENDERERS_OK')"
    ].join("; ");
    const out = execFileSync(pythonBin, ["-c", code], {
      env: {
        ...process.env,
        PYTHONPATH: buildPythonPath(),
        PYTHONUTF8: "1"
      },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    });
    return out.includes("PY_RENDERERS_OK");
  } catch {
    return false;
  }
}

async function downloadFile(url: string, destPath: string): Promise<void> {
  console.log(`[setup-py-renderers] Downloading ${url}`);
  const res = await fetch(url, {
    headers: { "User-Agent": "osu-turkiye-replay-studio" },
    signal: AbortSignal.timeout(180_000)
  });
  if (!res.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1_000_000) {
    throw new Error(`Downloaded file unexpectedly small (${buf.length} bytes): ${url}`);
  }
  await writeFile(destPath, buf);
}

async function installPortablePython(targetPlatform: "win32" | "linux"): Promise<string> {
  const pythonBin = getPortablePythonBin(PY_RUNTIME_DIR, targetPlatform);
  if (existsSync(pythonBin)) {
    console.log(`[setup-py-renderers] Portable Python already present: ${pythonBin}`);
    return pythonBin;
  }

  const tmpDir = path.join(os.tmpdir(), "osu-studio-py-download");
  await mkdir(tmpDir, { recursive: true });
  const archivePath = path.join(tmpDir, `cpython-${PY_STANDALONE_VERSION}-${targetPlatform}.tar.gz`);

  try {
    await downloadFile(PY_URLS[targetPlatform], archivePath);
    await rm(PY_RUNTIME_DIR, { recursive: true, force: true });
    await mkdir(path.dirname(PY_RUNTIME_DIR), { recursive: true });

    const extractParent = path.join(tmpDir, `extract-${targetPlatform}`);
    await rm(extractParent, { recursive: true, force: true });
    await mkdir(extractParent, { recursive: true });

    console.log(`[setup-py-renderers] Extracting CPython ${PY_STANDALONE_VERSION}...`);
    execFileSync("tar", ["-xzf", archivePath, "-C", extractParent], { stdio: "inherit" });

    const extractedPythonDir = path.join(extractParent, "python");
    if (!existsSync(extractedPythonDir)) {
      throw new Error(`Expected 'python/' directory inside archive, not found at ${extractedPythonDir}`);
    }

    // Move extracted python directory into bin/py-runtime
    const fsPromises = await import("node:fs/promises");
    try {
      await fsPromises.rename(extractedPythonDir, PY_RUNTIME_DIR);
    } catch {
      await fsPromises.cp(extractedPythonDir, PY_RUNTIME_DIR, { recursive: true });
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  if (!existsSync(pythonBin)) {
    throw new Error(`Portable Python binary missing after extraction: ${pythonBin}`);
  }
  return pythonBin;
}

async function patchEglForWindows(repoDir: string, repoName: string): Promise<void> {
  // Check common GL context files for unconditional backend="egl" calls that fail on Windows WGL.
  const candidates = [
    path.join(repoDir, "osu_catch_renderer", "render", "gl.py"),
    path.join(repoDir, "osu_taiko_renderer", "render", "gl.py"),
    path.join(repoDir, "osu_mania_renderer_v2", "gpu", "context.py"),
    path.join(repoDir, "osu_mania_renderer_v2", "render", "gl.py"),
    path.join(repoDir, "osu_mania_renderer_v2", "renderer.py")
  ];

  for (const file of candidates) {
    if (!existsSync(file)) continue;
    const text = await readFile(file, "utf8");
    if (!text.includes('backend="egl"') && !text.includes("backend='egl'")) continue;
    if (text.includes('sys.platform == "win32"') || text.includes("sys.platform == 'win32'")) {
      continue;
    }

    // Safe single-line wrap for `moderngl.create_context(standalone=True, backend="egl"...)`
    const patched = text.replace(
      /^(\s*)([A-Za-z0-9_.]+\s*=\s*)moderngl\.create_context\(([^)]*backend=["']egl["'][^)]*)\)/gm,
      (_match, indent: string, assign: string, args: string) =>
        `${indent}import sys as _r3d_sys\n` +
        `${indent}if _r3d_sys.platform == "win32":\n` +
        `${indent}    ${assign}moderngl.create_context(standalone=True)\n` +
        `${indent}else:\n` +
        `${indent}    ${assign}moderngl.create_context(${args})`
    );
    if (patched !== text) {
      await writeFile(file, patched, "utf8");
      console.log(`[setup-py-renderers] Patched Windows WGL fallback in ${repoName}: ${path.relative(repoDir, file)}`);
    }
  }
}

async function cloneRenderers(): Promise<void> {
  await mkdir(PY_RENDERERS_DIR, { recursive: true });
  for (const repo of RENDERER_REPOS) {
    const destDir = path.join(PY_RENDERERS_DIR, repo.name);
    if (existsSync(path.join(destDir, repo.module))) {
      console.log(`[setup-py-renderers] Renderer already present: ${repo.name}`);
      await patchEglForWindows(destDir, repo.name);
      continue;
    }

    await rm(destDir, { recursive: true, force: true });
    console.log(`[setup-py-renderers] Cloning ${repo.url} (main, --depth 1)...`);
    execFileSync("git", ["clone", "--depth", "1", "--branch", "main", repo.url, destDir], {
      stdio: "inherit"
    });

    // Keep bundle lean while preserving LICENSE and COPYRIGHT for AGPL-3.0 compliance.
    for (const drop of [".git", "tests", "test", "docs", "_v2fix_backup_20260623-215133"]) {
      const target = path.join(destDir, drop);
      if (existsSync(target)) {
        await rm(target, { recursive: true, force: true });
      }
    }

    await patchEglForWindows(destDir, repo.name);
  }
}

function installPipDeps(pythonBin: string): void {
  console.log(`[setup-py-renderers] Installing Python packages: ${PIP_PACKAGES.join(", ")}`);
  execFileSync(
    pythonBin,
    ["-m", "pip", "install", "--no-cache-dir", "--disable-pip-version-check", ...PIP_PACKAGES],
    {
      stdio: "inherit",
      env: { ...process.env, PYTHONUTF8: "1" }
    }
  );
}

async function main(): Promise<void> {
  const force = process.argv.includes("--force");
  const platformArg = process.platform;
  if (platformArg !== "win32" && platformArg !== "linux") {
    throw new Error(`Unsupported platform for portable Python setup: ${platformArg}`);
  }

  const existingPython = getPortablePythonBin(PY_RUNTIME_DIR, platformArg);
  if (!force && verifyAllImports(existingPython)) {
    console.log("[setup-py-renderers] Portable Python & all 3 mode renderers already verified.");
    return;
  }

  const pythonBin = await installPortablePython(platformArg);
  await cloneRenderers();

  if (!verifyAllImports(pythonBin)) {
    installPipDeps(pythonBin);
  }

  if (!verifyAllImports(pythonBin)) {
    // Print detailed traceback so any missing dependency is immediately visible.
    const code = [
      "import moderngl, osrparse, PIL, numpy, soundfile",
      ...RENDERER_REPOS.map((r) => `import ${r.module}`),
      "print('PY_RENDERERS_OK')"
    ].join("; ");
    execFileSync(pythonBin, ["-c", code], {
      env: { ...process.env, PYTHONPATH: buildPythonPath(), PYTHONUTF8: "1" },
      stdio: "inherit"
    });
    throw new Error("Python renderer import verification failed.");
  }

  console.log("[setup-py-renderers] DONE — Python 3.12 + Taiko/Catch/Mania renderers verified.");
}

main().catch((err) => {
  console.error("[setup-py-renderers] ERROR:", err);
  process.exit(1);
});
