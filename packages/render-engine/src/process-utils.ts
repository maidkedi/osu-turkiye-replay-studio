import { spawn, type ChildProcess } from "node:child_process";

const nvencProbeCache = new Map<string, Promise<boolean>>();

/**
 * Terminates a child process and its descendant tree.
 * On Windows uses `taskkill /PID <pid> /T /F`. On POSIX signals the process group
 * with `SIGTERM` and escalates to `SIGKILL` after `graceMs`.
 */
export function killProcessTree(child: ChildProcess, graceMs = 2500): void {
  const pid = child.pid;
  if (!pid) {
    try {
      child.kill("SIGKILL");
    } catch {
      // ignore
    }
    return;
  }

  if (process.platform === "win32") {
    try {
      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        shell: false,
        windowsHide: true
      });
      killer.on("error", () => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      });
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
    return;
  }

  const sendSignal = (sig: NodeJS.Signals) => {
    try {
      process.kill(-pid, sig);
    } catch {
      try {
        child.kill(sig);
      } catch {
        // process already exited
      }
    }
  };

  sendSignal("SIGTERM");

  if (graceMs > 0) {
    const escalate = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        sendSignal("SIGKILL");
      }
    }, graceMs);
    escalate.unref();
    child.once("close", () => clearTimeout(escalate));
  }
}

/**
 * Probes whether FFmpeg `h264_nvenc` is usable on the current machine.
 * Results are cached per FFmpeg binary path for the process lifetime.
 */
export function probeNvencSupport(ffmpegPath: string): Promise<boolean> {
  const key = ffmpegPath.trim();
  const cached = nvencProbeCache.get(key);
  if (cached) {
    return cached;
  }

  const promise = new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };

    let child: ChildProcess;
    try {
      child = spawn(
        ffmpegPath,
        [
          "-hide_banner",
          "-loglevel", "error",
          "-f", "lavfi",
          // NVENC refuses very small frames (64x64 fails even on an RTX 2060), so keep this larger.
          "-i", "color=c=black:s=256x256:d=0.1",
          "-frames:v", "1",
          "-c:v", "h264_nvenc",
          "-f", "null",
          "-"
        ],
        {
          stdio: "ignore",
          shell: false,
          windowsHide: true,
          detached: process.platform !== "win32"
        }
      );
    } catch {
      finish(false);
      return;
    }

    const timer = setTimeout(() => {
      killProcessTree(child, 500);
      finish(false);
    }, 6000);
    timer.unref();

    child.on("error", () => finish(false));
    child.on("close", (code) => finish(code === 0));
  });

  nvencProbeCache.set(key, promise);
  return promise;
}

export function clearNvencProbeCache(): void {
  nvencProbeCache.clear();
}
