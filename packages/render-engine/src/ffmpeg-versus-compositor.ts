import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import type { VersusAudioMode } from "@osu-render/contracts";
import type { VersusVideoSlots } from "@osu-render/composer";
import { parseFfmpegProgressChunk } from "./ffmpeg-compositor.js";
import { killProcessTree } from "./process-utils.js";

export interface FfmpegVersusPassOptions {
  ffmpegPath: string;
  leftVideoPath: string;
  rightVideoPath: string;
  overlayPngPath: string;
  outputVideoPath: string;
  totalDurationSec: number;
  width: number;
  height: number;
  fps?: number;
  slots: VersusVideoSlots;
  audioMode: VersusAudioMode;
  hasLeftAudio?: boolean;
  hasRightAudio?: boolean;
  muteRightAudio?: boolean;
  encoder?: "h264_nvenc" | "libx264";
  allowEncoderFallback?: boolean;
  cq?: number;
  preset?: string;
  signal?: AbortSignal;
}

export function buildFfmpegVersusArgs(
  options: Omit<FfmpegVersusPassOptions, "ffmpegPath" | "signal">
): string[] {
  const fps = Math.round(options.fps ?? 60);
  const dur = Math.max(0.1, options.totalDurationSec).toFixed(4);
  const hasLeftAudio = options.hasLeftAudio ?? true;
  const hasRightAudio = options.hasRightAudio ?? true;

  const args: string[] = [
    "-hide_banner",
    "-y",
    "-f", "lavfi",
    "-i", `color=c=black:s=${options.width}x${options.height}:r=${fps}:d=${dur}`,
    "-i", options.leftVideoPath,
    "-i", options.rightVideoPath,
    "-i", options.overlayPngPath
  ];

  const { left, right } = options.slots;
  const filterParts: string[] = [
    `[1:v]scale=${left.width}:${left.height}:flags=lanczos,setsar=1[v1]`,
    `[2:v]scale=${right.width}:${right.height}:flags=lanczos,setsar=1[v2]`,
    `[0:v][v1]overlay=x=${left.x}:y=${left.y}:eof_action=repeat[s1]`,
    `[s1][v2]overlay=x=${right.x}:y=${right.y}:eof_action=repeat[s2]`,
    `[s2][3:v]overlay=x=0:y=0:repeatlast=1:shortest=0,format=yuv420p[vout]`
  ];

  let audioArgs: string[];
  if (options.audioMode === "stereo_hitsounds" && hasLeftAudio && hasRightAudio && !options.muteRightAudio) {
    // Player 1 carries music + hitsounds; Player 2 carries hitsounds-only (MusicVolume=0).
    // Gently pan Player 2's hitsounds to the right channel without clipping.
    filterParts.push(
      `[1:a]aformat=sample_rates=48000:channel_layouts=stereo[a1]`,
      `[2:a]aformat=sample_rates=48000:channel_layouts=stereo,pan=stereo|c0=0.35*c0|c1=0.95*c1[a2]`,
      `[a1][a2]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[aout]`
    );
    audioArgs = ["-map", "[vout]", "-map", "[aout]", "-c:a", "aac", "-b:a", "256k"];
  } else if (options.audioMode === "stereo_hitsounds" && hasLeftAudio) {
    audioArgs = ["-map", "[vout]", "-map", "1:a?", "-c:a", "copy"];
  } else if (options.audioMode === "right" && hasRightAudio) {
    audioArgs = ["-map", "[vout]", "-map", "2:a?", "-c:a", "copy"];
  } else if (hasLeftAudio) {
    audioArgs = ["-map", "[vout]", "-map", "1:a?", "-c:a", "copy"];
  } else if (hasRightAudio) {
    audioArgs = ["-map", "[vout]", "-map", "2:a?", "-c:a", "copy"];
  } else {
    audioArgs = ["-map", "[vout]", "-an"];
  }

  args.push("-filter_complex", filterParts.join("; "), ...audioArgs);

  const encoder = options.encoder ?? "h264_nvenc";
  if (encoder === "h264_nvenc") {
    args.push(
      "-c:v", "h264_nvenc",
      "-preset", options.preset ?? "p5",
      "-profile:v", "high",
      "-rc", "vbr",
      "-cq", String(options.cq ?? 22),
      "-b:v", "0"
    );
  } else {
    args.push(
      "-c:v", "libx264",
      "-preset", options.preset ?? "veryfast",
      "-profile:v", "high",
      "-crf", String(options.cq ?? 22)
    );
  }

  args.push(
    "-t", dur,
    "-movflags", "+faststart",
    "-progress", "pipe:1",
    "-nostats",
    options.outputVideoPath
  );

  return args;
}

function runFfmpegVersusPassSingle(
  options: FfmpegVersusPassOptions,
  emitter?: EventEmitter
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const args = buildFfmpegVersusArgs(options);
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
      const percent = parseFfmpegProgressChunk(chunk.toString(), options.totalDurationSec);
      if (percent !== null && emitter) {
        emitter.emit("progress", { percent, stage: "ffmpeg_pass2" });
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderrTail += chunk.toString();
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
        const err = new Error("FFmpeg 1v1 pass was aborted");
        err.name = "AbortError";
        reject(err);
        return;
      }
      if (code !== 0) {
        reject(new Error(`FFmpeg 1v1 exited with code ${code}: ${stderrTail.slice(-1500)}`));
        return;
      }
      resolve();
    });
  });
}

export async function runFfmpegVersusPass(
  options: FfmpegVersusPassOptions,
  emitter?: EventEmitter
): Promise<"h264_nvenc" | "libx264"> {
  const requestedEncoder = options.encoder ?? "h264_nvenc";
  try {
    await runFfmpegVersusPassSingle({ ...options, encoder: requestedEncoder }, emitter);
    return requestedEncoder;
  } catch (err) {
    if (
      requestedEncoder === "h264_nvenc" &&
      options.allowEncoderFallback &&
      !(err instanceof Error && err.name === "AbortError")
    ) {
      await runFfmpegVersusPassSingle(
        { ...options, encoder: "libx264", preset: "veryfast" },
        emitter
      );
      return "libx264";
    }
    throw err;
  }
}
