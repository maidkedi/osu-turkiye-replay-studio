import { spawn } from "node:child_process";
import { OverlayTimingSchema, type OverlayTiming, type TemplateTimeline } from "@osu-render/contracts";

export interface ProbedVideoInfo {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}

export async function probeVideoInfo(
  ffprobePath: string,
  videoPath: string,
  opts?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<ProbedVideoInfo> {
  const timeoutMs = opts?.timeoutMs ?? 30_000;
  const signal = opts?.signal;

  return new Promise<ProbedVideoInfo>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("ffprobe aborted before start"));
      return;
    }

    const args = [
      "-v", "error",
      "-show_entries", "format=duration:stream=codec_type,width,height,r_frame_rate,duration",
      "-of", "json",
      videoPath
    ];

    const child = spawn(ffprobePath, args, { shell: false, windowsHide: true });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const cleanup = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        // best-effort termination
      }
      cleanup();
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(new Error(`ffprobe timed out after ${timeoutMs} ms`));
    }, timeoutMs);

    const onAbort = (): void => {
      fail(new Error("ffprobe aborted"));
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`Failed to spawn ffprobe at "${ffprobePath}": ${err.message}`));
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();

      if (code !== 0) {
        reject(new Error(`ffprobe exited with code ${code}: ${stderr.trim()}`));
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        reject(new Error(`Failed to parse ffprobe JSON output`));
        return;
      }

      const root = parsed as Record<string, unknown>;

      // Detect streams
      const streams = Array.isArray(root.streams) ? root.streams as Array<Record<string, unknown>> : [];

      const videoStream = streams.find((s) => s.codec_type === "video") ?? null;
      const hasAudio = streams.some((s) => s.codec_type === "audio");

      if (!videoStream) {
        reject(new Error("No video stream found in ffprobe output"));
        return;
      }

      // Parse duration from format, fallback to video stream duration
      const format = root.format as Record<string, unknown> | undefined;
      let durationSec: number | undefined;

      if (format && typeof format.duration === "string") {
        const d = parseFloat(format.duration);
        if (!Number.isNaN(d)) durationSec = d;
      }

      if (durationSec === undefined && typeof videoStream.duration === "string") {
        const d = parseFloat(videoStream.duration as string);
        if (!Number.isNaN(d)) durationSec = d;
      }

      if (!(durationSec !== undefined && durationSec > 0)) {
        reject(new Error(`Could not determine a valid positive video duration from ffprobe output`));
        return;
      }

      // Parse width and height
      const width = typeof videoStream.width === "number" ? videoStream.width : 0;
      const height = typeof videoStream.height === "number" ? videoStream.height : 0;

      if (width <= 0 || height <= 0) {
        reject(new Error(`Invalid video dimensions: ${width}x${height}`));
        return;
      }

      // Parse r_frame_rate fraction
      let fps = 60;
      const rawFps = videoStream.r_frame_rate;
      if (typeof rawFps === "string" && rawFps.length > 0) {
        const parts = rawFps.split("/");
        if (parts.length === 2) {
          const num = parseFloat(parts[0]);
          const den = parseFloat(parts[1]);
          if (!Number.isNaN(num) && !Number.isNaN(den) && den > 0) {
            fps = num / den;
          }
        } else {
          const single = parseFloat(rawFps);
          if (!Number.isNaN(single) && single > 0) {
            fps = single;
          }
        }
      }

      resolve({
        durationSec,
        width,
        height,
        fps,
        hasAudio
      });
    });
  });
}

export interface ComputeOverlayTimingInput {
  videoDurationSec: number;
  leadInHold?: number;
  resultsScreenTime?: number;
  timeline?: Partial<TemplateTimeline>;
  fadeInStartOverride?: number;
  resultsOffsetOverride?: number;
}

export function computeOverlayTiming(input: ComputeOverlayTimingInput): OverlayTiming {
  const D = input.videoDurationSec;
  if (!(D > 0)) {
    throw new Error(`videoDurationSec must be a positive number, got ${D}`);
  }

  const fadeInStartRaw = input.fadeInStartOverride ?? input.leadInHold ?? input.timeline?.fadeInStart ?? 2.0;
  const fadeInStart = Math.max(0, Math.min(D, fadeInStartRaw));

  const fadeOutMode = input.timeline?.fadeOutMode ?? "before_results";

  let resultsOffset: number;
  if (input.resultsOffsetOverride !== undefined) {
    resultsOffset = Math.max(0, input.resultsOffsetOverride);
  } else if (fadeOutMode === "none") {
    resultsOffset = 0;
  } else if (fadeOutMode === "before_end") {
    resultsOffset = Math.max(0, input.timeline?.resultsBeforeEndOffset ?? 6.0);
  } else {
    // "before_results"
    resultsOffset = Math.max(0, (input.resultsScreenTime ?? 5.0) + (input.timeline?.resultsBeforeEndOffset ?? 1.0));
  }

  const hudEnd = Math.max(fadeInStart, D - resultsOffset);
  const availableWindow = Math.max(0, hudEnd - fadeInStart);

  const reqIn = Math.max(0, input.timeline?.fadeInDuration ?? 0.45);
  const reqOut = fadeOutMode === "none" ? 0 : Math.max(0, input.timeline?.fadeOutDuration ?? 0.45);

  let fadeInDuration: number;
  let fadeOutDuration: number;

  if (availableWindow === 0) {
    fadeInDuration = 0;
    fadeOutDuration = 0;
  } else if (reqIn + reqOut > availableWindow) {
    const total = reqIn + reqOut;
    fadeInDuration = (reqIn / total) * availableWindow;
    fadeOutDuration = (reqOut / total) * availableWindow;
  } else {
    fadeInDuration = reqIn;
    fadeOutDuration = reqOut;
  }

  const fadeOutStart = Math.max(fadeInStart, hudEnd - fadeOutDuration);

  // Round to millisecond precision (4 decimal places for seconds)
  const timing: OverlayTiming = {
    videoDurationSec: Number(D.toFixed(4)),
    fadeInStart: Number(fadeInStart.toFixed(4)),
    fadeInDuration: Number(fadeInDuration.toFixed(4)),
    fadeOutStart: Number(fadeOutStart.toFixed(4)),
    fadeOutDuration: Number(fadeOutDuration.toFixed(4)),
    hudEnd: Number(hudEnd.toFixed(4)),
    resultsOffset: Number(resultsOffset.toFixed(4))
  };

  return OverlayTimingSchema.parse(timing);
}
