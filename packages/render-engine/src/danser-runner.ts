import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { withScoreboardRetry } from "./danser-credentials.js";
import { killProcessTree } from "./process-utils.js";

export interface DanserPass1Options {
  danserBinPath: string;
  ffmpegBinDir: string;
  settingsName: string;
  replayPath: string;
  outBaseName: string;
  tempOutputDir: string;
  nodbcheck?: boolean;
  extraArgs?: readonly string[];
  signal?: AbortSignal;
}

export function buildDanserCliArgs(
  options: Pick<
    DanserPass1Options,
    "settingsName" | "replayPath" | "outBaseName" | "nodbcheck" | "extraArgs"
  >
): string[] {
  const args: string[] = ["-noupdatecheck"];

  if (options.nodbcheck) {
    args.push("-nodbcheck");
  }

  args.push(
    "-preciseprogress",
    `-settings=${options.settingsName}`,
    `-replay=${options.replayPath}`,
    `-out=${options.outBaseName}`
  );

  if (options.extraArgs) {
    args.push(...options.extraArgs);
  }

  return args;
}

export function parseDanserProgressLine(line: string): number | null {
  const namedMatch = line.match(
    /(?:Progress|Rendering)\s*:\s*(\d+(?:\.\d+)?)\s*%/i
  );
  if (namedMatch) {
    const value = parseFloat(namedMatch[1]);
    return Math.min(100, Math.max(0, value));
  }

  const standaloneMatch = line.match(/^\s*(\d{1,3}(?:\.\d+)?)\s*%\s*$/);
  if (standaloneMatch) {
    const value = parseFloat(standaloneMatch[1]);
    return Math.min(100, Math.max(0, value));
  }

  return null;
}

class AbortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AbortError";
  }
}

export function buildDanserEnv(
  ffmpegBinDir: string,
  danserDir: string,
  platform: NodeJS.Platform = process.platform,
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  const sep = platform === "win32" ? ";" : ":";
  const updatedPath = baseEnv.PATH ? `${ffmpegBinDir}${sep}${baseEnv.PATH}` : ffmpegBinDir;

  // Handle Windows case-insensitive PATH/Path keys.
  env.PATH = updatedPath;
  if ("Path" in baseEnv) {
    env.Path = updatedPath;
  }

  // On Linux, danser-go bundles libbass.so, libbass_fx.so, libbassmix.so beside danser-cli.
  if (platform === "linux") {
    const existingLd = baseEnv.LD_LIBRARY_PATH;
    env.LD_LIBRARY_PATH = existingLd ? `${danserDir}:${existingLd}` : danserDir;
  }

  return env;
}

async function findOutputMp4(
  tempOutputDir: string,
  outBaseName: string
): Promise<string> {
  const expectedPath = path.join(tempOutputDir, `${outBaseName}.mp4`);

  try {
    const s = await stat(expectedPath);
    if (s.isFile()) {
      return expectedPath;
    }
  } catch {
    // Expected file not found; fall through to search.
  }

  let entries: string[];
  try {
    entries = await readdir(tempOutputDir);
  } catch {
    throw new Error(
      `Cannot read temp output directory "${tempOutputDir}" to locate rendered video.`
    );
  }

  const mp4Files = entries.filter((f) => f.toLowerCase().endsWith(".mp4"));
  if (mp4Files.length === 0) {
    throw new Error(
      `No .mp4 file found in "${tempOutputDir}" after danser pass1 completed.`
    );
  }

  return path.join(tempOutputDir, mp4Files[0]);
}

export async function runDanserPass1(
  options: DanserPass1Options,
  emitter?: EventEmitter
): Promise<{ rawVideoPath: string }> {
  return withScoreboardRetry(
    (attemptEmitter, signal) => runDanserOnce({ ...options, signal }, attemptEmitter),
    emitter,
    options.signal
  );
}

async function runDanserOnce(
  options: DanserPass1Options,
  emitter?: EventEmitter
): Promise<{ rawVideoPath: string }> {
  const args = buildDanserCliArgs(options);
  const cwd = path.dirname(options.danserBinPath);
  const env = buildDanserEnv(options.ffmpegBinDir, cwd);

  return new Promise<{ rawVideoPath: string }>((resolve, reject) => {
    let settled = false;
    let aborted = false;

    const childProcess = spawn(options.danserBinPath, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });

    const logBuffer: string[] = [];

    function onAbort(): void {
      if (settled) return;
      aborted = true;
      killProcessTree(childProcess);
    }

    let abortListener: (() => void) | undefined;
    if (options.signal) {
      if (options.signal.aborted) {
        // Already aborted before spawn completed.
        onAbort();
      } else {
        abortListener = onAbort;
        options.signal.addEventListener("abort", abortListener, { once: true });
      }
    }

    function processLine(stream: "stdout" | "stderr", line: string): void {
      logBuffer.push(`[${stream}] ${line}`);
      if (logBuffer.length > 30) {
        logBuffer.splice(0, logBuffer.length - 30);
      }

      if (emitter) {
        emitter.emit("log", { stream, line });
      }

      const percent = parseDanserProgressLine(line);
      if (percent !== null && emitter) {
        emitter.emit("progress", { percent, stage: "danser_pass1", line });
      }
    }

    let stdoutBuf = "";
    let stderrBuf = "";

    childProcess.stdout.setEncoding("utf8");
    childProcess.stderr.setEncoding("utf8");

    childProcess.stdout.on("data", (chunk: string) => {
      stdoutBuf += chunk;
      const parts = stdoutBuf.split(/\r\n|\n|\r/);
      // Last element may be incomplete; hold it in buffer.
      stdoutBuf = parts.pop() ?? "";
      for (const part of parts) {
        if (part.length > 0) processLine("stdout", part);
      }
    });

    childProcess.stderr.on("data", (chunk: string) => {
      stderrBuf += chunk;
      const parts = stderrBuf.split(/\r\n|\n|\r/);
      stderrBuf = parts.pop() ?? "";
      for (const part of parts) {
        if (part.length > 0) processLine("stderr", part);
      }
    });

    function flushRemaining(): void {
      if (stdoutBuf.length > 0) {
        processLine("stdout", stdoutBuf);
        stdoutBuf = "";
      }
      if (stderrBuf.length > 0) {
        processLine("stderr", stderrBuf);
        stderrBuf = "";
      }
    }

    childProcess.on("error", (err) => {
      if (settled) return;
      settled = true;
      if (abortListener && options.signal) {
        options.signal.removeEventListener("abort", abortListener);
      }
      reject(new Error(`Failed to spawn danser: ${err.message}`));
    });

    childProcess.on("close", async (code, signalCode) => {
      if (settled) return;
      settled = true;

      if (abortListener && options.signal) {
        options.signal.removeEventListener("abort", abortListener);
      }

      flushRemaining();

      if (aborted) {
        reject(
          new AbortError(
            "Danser pass1 was aborted via AbortSignal."
          )
        );
        return;
      }

      if (code !== 0) {
        const lastLines = logBuffer.join("\n");
        reject(
          new Error(
            `Danser pass1 exited with code ${code}${signalCode ? ` (signal: ${signalCode})` : ""}.\nLast log lines:\n${lastLines}`
          )
        );
        return;
      }

      try {
        const rawVideoPath = await findOutputMp4(
          options.tempOutputDir,
          options.outBaseName
        );
        resolve({ rawVideoPath });
      } catch (err) {
        reject(err);
      }
    });
  });
}
