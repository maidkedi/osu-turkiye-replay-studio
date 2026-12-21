import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import type { Dimensions, OverlayTiming, PlacementAnchor, TemplatePlacement } from "@osu-render/contracts";
import { killProcessTree } from "./process-utils.js";

export interface OverlayInputSpec {
  pngPath: string;
  width: number;
  height: number;
  placement: TemplatePlacement;
  timing: OverlayTiming;
}

export interface FfmpegPass2Options {
  ffmpegPath: string;
  inputVideoPath: string;
  outputVideoPath: string;
  videoDurationSec: number;
  videoWidth: number;
  videoHeight: number;
  fps?: number;
  overlays: readonly OverlayInputSpec[];
  encoder?: "h264_nvenc" | "libx264";
  allowEncoderFallback?: boolean;
  cq?: number;
  preset?: string;
  signal?: AbortSignal;
}

export function computeOverlayPosition(
  video: Dimensions,
  overlay: Dimensions,
  placement: TemplatePlacement
): { x: number; y: number } {
  const anchor: PlacementAnchor = placement.anchor;
  const offsetX = placement.offsetX;
  const offsetY = placement.offsetY;

  switch (anchor) {
    case "top-left":
      return { x: offsetX, y: offsetY };
    case "top-right":
      return { x: video.width - overlay.width - offsetX, y: offsetY };
    case "bottom-left":
      return { x: offsetX, y: video.height - overlay.height - offsetY };
    case "bottom-right":
      return {
        x: video.width - overlay.width - offsetX,
        y: video.height - overlay.height - offsetY
      };
    case "center":
      return {
        x: Math.round((video.width - overlay.width) / 2 + offsetX),
        y: Math.round((video.height - overlay.height) / 2 + offsetY)
      };
  }
}

export function buildFfmpegOverlayArgs(
  options: Omit<FfmpegPass2Options, "ffmpegPath" | "signal">
): string[] {
  const args: string[] = ["-hide_banner", "-y", "-i", options.inputVideoPath];

  for (const ov of options.overlays) {
    args.push(
      "-loop", "1",
      "-framerate", String(Math.round(options.fps ?? 60)),
      "-t", options.videoDurationSec.toFixed(4),
      "-i", ov.pngPath
    );
  }

  if (options.overlays.length > 0) {
    const parts: string[] = [];

    let prevLabel = "[0:v]";

    for (let i = 0; i < options.overlays.length; i++) {
      const ov = options.overlays[i];

      // Prepare overlay stream with fade filters
      let overlayChain = `[${i + 1}:v]format=rgba`;
      if (ov.timing.fadeInDuration > 0) {
        overlayChain += `,fade=t=in:st=${ov.timing.fadeInStart.toFixed(4)}:d=${ov.timing.fadeInDuration.toFixed(4)}:alpha=1`;
      }
      if (ov.timing.fadeOutDuration > 0) {
        overlayChain += `,fade=t=out:st=${ov.timing.fadeOutStart.toFixed(4)}:d=${ov.timing.fadeOutDuration.toFixed(4)}:alpha=1`;
      }
      overlayChain += `[ov${i}]`;
      parts.push(overlayChain);

      const pos = computeOverlayPosition(
        { width: options.videoWidth, height: options.videoHeight },
        { width: ov.width, height: ov.height },
        ov.placement
      );

      const isLast = i === options.overlays.length - 1;
      const nextLabel = isLast ? "[vout]" : `[base${i + 1}]`;

      let overlayOp =
        `${prevLabel}[ov${i}]overlay=x=${pos.x}:y=${pos.y}:eof_action=pass:enable='between(t,${ov.timing.fadeInStart.toFixed(4)},${ov.timing.hudEnd.toFixed(4)})'`;

      if (isLast) {
        overlayOp += `,format=yuv420p[vout]`;
      } else {
        overlayOp += nextLabel;
      }

      parts.push(overlayOp);
      prevLabel = isLast ? "[vout]" : nextLabel;
    }

    const filterComplex = parts.join("; ");
    args.push("-filter_complex", filterComplex, "-map", "[vout]", "-map", "0:a?");
  } else {
    args.push("-vf", "format=yuv420p", "-map", "0:v:0", "-map", "0:a?");
  }

  // Encoder args
  const encoder = options.encoder ?? "h264_nvenc";
  if (encoder === "h264_nvenc") {
    args.push(
      "-c:v", "h264_nvenc",
      "-preset", options.preset ?? "p7",
      "-profile:v", "high",
      "-rc", "vbr",
      "-cq", String(options.cq ?? 22),
      "-b:v", "0"
    );
  } else {
    args.push(
      "-c:v", "libx264",
      "-preset", options.preset ?? "faster",
      "-profile:v", "high",
      "-crf", String(options.cq ?? 22)
    );
  }

  // Audio + MP4 streaming + progress pipe
  args.push(
    "-c:a", "copy",
    "-movflags", "+faststart",
    "-progress", "pipe:1",
    "-nostats",
    options.outputVideoPath
  );

  return args;
}

export function parseFfmpegProgressChunk(chunk: string, totalDurationSec: number): number | null {
  if (chunk.includes("progress=end")) {
    return 100;
  }

  // Try out_time_us first (microseconds)
  const usMatch = chunk.match(/out_time_us=(\d+)/);
  if (usMatch) {
    const microseconds = parseInt(usMatch[1], 10);
    const seconds = microseconds / 1_000_000;
    const percent = Math.min(100, Math.max(0, (seconds / totalDurationSec) * 100));
    return Number(percent.toFixed(1));
  }

  // Try out_time_ms (note: FFmpeg -progress reports microseconds here too)
  const msMatch = chunk.match(/out_time_ms=(\d+)/);
  if (msMatch) {
    const microseconds = parseInt(msMatch[1], 10);
    const seconds = microseconds / 1_000_000;
    const percent = Math.min(100, Math.max(0, (seconds / totalDurationSec) * 100));
    return Number(percent.toFixed(1));
  }

  // Try out_time=HH:MM:SS.ss format
  const timeMatch = chunk.match(/out_time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (timeMatch) {
    const hours = parseInt(timeMatch[1], 10);
    const minutes = parseInt(timeMatch[2], 10);
    const secs = parseFloat(timeMatch[3]);
    const seconds = hours * 3600 + minutes * 60 + secs;
    const percent = Math.min(100, Math.max(0, (seconds / totalDurationSec) * 100));
    return Number(percent.toFixed(1));
  }

  return null;
}

function runFfmpegOverlayPassSingle(
  options: FfmpegPass2Options,
  emitter?: EventEmitter
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const args = buildFfmpegOverlayArgs(options);
    const child = spawn(options.ffmpegPath, args, {
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32"
    });

    let stderrTail = "";
    let aborted = false;

    const abortHandler = () => {
      if (aborted) return;
      aborted = true;
      killProcessTree(child);
    };

    if (options.signal) {
      if (options.signal.aborted) {
        abortHandler();
      } else {
        options.signal.addEventListener("abort", abortHandler, { once: true });
      }
    }

    child.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      const percent = parseFfmpegProgressChunk(text, options.videoDurationSec);
      if (percent !== null && emitter) {
        emitter.emit("progress", { percent, stage: "ffmpeg_pass2" });
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      stderrTail += text;
      // Keep only the last 4096 chars to avoid unbounded memory
      if (stderrTail.length > 4096) {
        stderrTail = stderrTail.slice(-4096);
      }
    });

    child.on("error", (err) => {
      if (options.signal) {
        options.signal.removeEventListener("abort", abortHandler);
      }
      reject(new Error(`Failed to spawn ffmpeg at "${options.ffmpegPath}": ${err.message}`));
    });

    child.on("close", (code) => {
      if (options.signal) {
        options.signal.removeEventListener("abort", abortHandler);
      }

      if (aborted) {
        const abortError = new Error("FFmpeg pass 2 was aborted");
        abortError.name = "AbortError";
        reject(abortError);
        return;
      }

      if (code === 0) {
        resolve();
      } else {
        reject(new Error(
          `ffmpeg exited with code ${code}: ${stderrTail.trim()}`
        ));
      }
    });
  });
}

export async function runFfmpegOverlayPass(
  options: FfmpegPass2Options,
  emitter?: EventEmitter
): Promise<"h264_nvenc" | "libx264"> {
  const requestedEncoder = options.encoder ?? "h264_nvenc";
  try {
    await runFfmpegOverlayPassSingle({ ...options, encoder: requestedEncoder }, emitter);
    return requestedEncoder;
  } catch (err) {
    if (
      requestedEncoder === "h264_nvenc" &&
      options.allowEncoderFallback &&
      !(err instanceof Error && err.name === "AbortError")
    ) {
      await runFfmpegOverlayPassSingle(
        { ...options, encoder: "libx264", preset: "veryfast" },
        emitter
      );
      return "libx264";
    }
    throw err;
  }
}
