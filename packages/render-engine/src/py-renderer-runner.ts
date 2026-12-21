import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { killProcessTree } from "./process-utils.js";

export type PythonGameMode = 1 | 2 | 3;

export interface PythonRendererPaths {
  pythonBinPath: string;
  renderersDir: string;
  taikoDir: string;
  catchDir: string;
  maniaDir: string;
}

export interface PythonModeRenderOptions {
  gameMode: PythonGameMode;
  pythonBinPath: string;
  renderersDir: string;
  ffmpegBinDir: string;
  replayPath: string;
  osuFilePath: string;
  outputMp4Path: string;
  width: number;
  height: number;
  fps: number;
  encoder: "h264_nvenc" | "libx264" | "auto";
  skinDir?: string | null;
  pp?: number | null;
  starRating?: number | null;
  showResults?: boolean;
  signal?: AbortSignal;
}

export interface PythonModeRenderResult {
  rawVideoPath: string;
  gameMode: PythonGameMode;
  engineName: "osu-taiko-renderer" | "osu-catch-renderer" | "osu-mania-renderer";
}

export function resolvePythonRendererPaths(options: {
  pythonBinPath?: string;
  pyRenderersDir?: string;
  binRoot?: string;
}): PythonRendererPaths {
  const binRoot = options.binRoot ?? path.resolve(process.cwd(), "bin");
  const defaultPyBin =
    process.platform === "win32"
      ? path.join(binRoot, "py-runtime", "python.exe")
      : path.join(binRoot, "py-runtime", "bin", "python3");
  const pythonBinPath =
    options.pythonBinPath && options.pythonBinPath.trim().length > 0
      ? options.pythonBinPath
      : defaultPyBin;
  const renderersDir =
    options.pyRenderersDir && options.pyRenderersDir.trim().length > 0
      ? options.pyRenderersDir
      : path.join(binRoot, "py-renderers");

  return {
    pythonBinPath,
    renderersDir,
    taikoDir: path.join(renderersDir, "osu-taiko-renderer"),
    catchDir: path.join(renderersDir, "osu-catch-renderer"),
    maniaDir: path.join(renderersDir, "osu-mania-renderer")
  };
}

export function getEngineNameForMode(
  gameMode: PythonGameMode
): "osu-taiko-renderer" | "osu-catch-renderer" | "osu-mania-renderer" {
  switch (gameMode) {
    case 1:
      return "osu-taiko-renderer";
    case 2:
      return "osu-catch-renderer";
    case 3:
      return "osu-mania-renderer";
  }
}

export function mapEncoderForPythonRenderer(
  preferred: "h264_nvenc" | "libx264" | "auto"
): "h264_nvenc" | "libx264" | "auto" {
  if (preferred === "h264_nvenc") return "h264_nvenc";
  if (preferred === "libx264") return "libx264";
  return "auto";
}

export function buildPythonModeArgs(options: PythonModeRenderOptions): string[] {
  const beatmapDir = path.dirname(options.osuFilePath);
  const resArg = `${Math.max(2, Math.round(options.width))}x${Math.max(2, Math.round(options.height))}`;
  const fpsArg = String(Math.max(15, Math.round(options.fps)));
  const encoderArg = mapEncoderForPythonRenderer(options.encoder);

  const entrypoint: string[] =
    options.gameMode === 1
      ? ["-m", "osu_taiko_renderer"]
      : options.gameMode === 2
        ? ["-m", "osu_catch_renderer"]
        : ["-c", "from osu_mania_renderer_v2.cli import main; raise SystemExit(main())"];

  const args: string[] = [
    ...entrypoint,
    options.replayPath,
    beatmapDir,
    "-o",
    options.outputMp4Path,
    "--resolution",
    resArg,
    "--fps",
    fpsArg,
    "--encoder",
    encoderArg
  ];

  if (options.skinDir && existsSync(options.skinDir)) {
    args.push(options.gameMode === 3 ? "--skin-dir" : "--skin", options.skinDir);
  }

  if (typeof options.pp === "number" && Number.isFinite(options.pp) && options.pp >= 0) {
    args.push("--pp", options.pp.toFixed(2));
  }
  if (
    typeof options.starRating === "number" &&
    Number.isFinite(options.starRating) &&
    options.starRating >= 0
  ) {
    args.push("--sr", options.starRating.toFixed(2));
  }

  if (options.gameMode === 3) {
    args.push("--show-pp");
    if (options.showResults === false) {
      args.push("--no-result-screen");
    }
  } else if (options.showResults === false) {
    args.push("--no-results");
  }

  return args;
}

export function parsePythonProgressPercent(line: string): number | null {
  const m = line.match(/rendering[^\d]{0,12}(\d{1,3})\s*%/i) ?? line.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
  if (!m || !m[1]) return null;
  const val = Number(m[1]);
  if (!Number.isFinite(val)) return null;
  return Math.min(100, Math.max(0, val));
}

export async function runPythonModeRenderPass(
  options: PythonModeRenderOptions,
  emitter?: EventEmitter
): Promise<PythonModeRenderResult> {
  const engineName = getEngineNameForMode(options.gameMode);
  const paths = resolvePythonRendererPaths({
    pythonBinPath: options.pythonBinPath,
    pyRenderersDir: options.renderersDir
  });

  if (!existsSync(paths.pythonBinPath)) {
    throw new Error(
      `Taşınabilir Python 3.12 bulunamadı: "${paths.pythonBinPath}". 'pnpm setup:py-renderers' çalıştırın.`
    );
  }
  const requiredDir =
    options.gameMode === 1
      ? paths.taikoDir
      : options.gameMode === 2
        ? paths.catchDir
        : paths.maniaDir;
  if (!existsSync(requiredDir)) {
    throw new Error(
      `${engineName} bulunamadı: "${requiredDir}". 'pnpm setup:py-renderers' çalıştırın.`
    );
  }

  await mkdir(path.dirname(options.outputMp4Path), { recursive: true });
  const args = buildPythonModeArgs(options);
  const pythonPath = [paths.taikoDir, paths.catchDir, paths.maniaDir].join(path.delimiter);
  const pathEnvKey = process.platform === "win32" ? "Path" : "PATH";
  const existingPath = process.env[pathEnvKey] ?? process.env.PATH ?? "";
  const nextPath = [options.ffmpegBinDir, existingPath].filter(Boolean).join(path.delimiter);

  const tailLogs: string[] = [];
  const pushLine = (line: string) => {
    const trimmed = line.replace(/\r/g, "").trim();
    if (!trimmed) return;
    tailLogs.push(trimmed);
    if (tailLogs.length > 40) tailLogs.shift();
    emitter?.emit("log", { line: trimmed });
    const pct = parsePythonProgressPercent(trimmed);
    if (pct !== null) {
      emitter?.emit("progress", { percent: pct });
    }
  };

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(paths.pythonBinPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
      env: {
        ...process.env,
        [pathEnvKey]: nextPath,
        PATH: nextPath,
        PYTHONPATH: pythonPath,
        PYTHONUTF8: "1",
        PYTHONUNBUFFERED: "1"
      }
    });

    const onAbort = () => {
      killProcessTree(proc);
    };
    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
        reject(new Error(`${engineName} cancelled before start.`));
        return;
      }
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    let stdoutBuf = "";
    let stderrBuf = "";
    const flushChunk = (buf: string, chunk: Buffer): string => {
      const merged = buf + chunk.toString("utf8");
      const parts = merged.split(/[\r\n]+/);
      const rem = parts.pop() ?? "";
      for (const p of parts) pushLine(p);
      return rem;
    };

    proc.stdout?.on("data", (c: Buffer) => {
      stdoutBuf = flushChunk(stdoutBuf, c);
    });
    proc.stderr?.on("data", (c: Buffer) => {
      stderrBuf = flushChunk(stderrBuf, c);
    });

    proc.on("error", (err) => {
      options.signal?.removeEventListener("abort", onAbort);
      reject(new Error(`Failed to spawn ${engineName}: ${err.message}`));
    });

    proc.on("close", (code, signal) => {
      options.signal?.removeEventListener("abort", onAbort);
      if (stdoutBuf.trim()) pushLine(stdoutBuf);
      if (stderrBuf.trim()) pushLine(stderrBuf);
      if (options.signal?.aborted) {
        reject(new Error(`${engineName} cancelled by user.`));
        return;
      }
      if (code === 0) {
        resolve();
        return;
      }
      const snippet = tailLogs.slice(-12).join("\n");
      reject(
        new Error(
          `${engineName} exited with code ${code ?? "null"} (signal ${signal ?? "none"}).\n${snippet}`
        )
      );
    });
  });

  if (!existsSync(options.outputMp4Path)) {
    throw new Error(`${engineName} succeeded but output MP4 is missing: ${options.outputMp4Path}`);
  }
  const info = await stat(options.outputMp4Path);
  if (info.size === 0) {
    throw new Error(`${engineName} produced an empty MP4: ${options.outputMp4Path}`);
  }

  return {
    rawVideoPath: options.outputMp4Path,
    gameMode: options.gameMode,
    engineName
  };
}
