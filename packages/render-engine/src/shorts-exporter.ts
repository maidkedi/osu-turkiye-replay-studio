import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { composeShortsOutroCaption } from "@osu-render/composer";
import { killProcessTree } from "./process-utils.js";
import { probeVideoInfo } from "./timing.js";
import { getShortsTotalDuration, type ShortsSegment } from "./shorts-timeline.js";

export interface ShortsOutroOptions {
  enabled: boolean;
  durationSec: number;
  blurSigma: number;
  fadeAudioSec: number;
  line1: string;
  accentText: string;
  line2Suffix: string;
}

export interface ExportShortsCutOptions {
  inputVideoPath: string;
  outputVideoPath: string;
  ffmpegBinPath: string;
  ffprobeBinPath: string;
  assetsRoot: string;
  segments: readonly ShortsSegment[];
  outro: ShortsOutroOptions;
  preferredEncoder?: "auto" | "h264_nvenc" | "libx264";
  signal?: AbortSignal;
  onProgress?: (percent: number, message: string) => void;
}

export interface ExportShortsCutResult {
  outputVideoPath: string;
  durationSec: number;
  width: number;
  height: number;
  bytes: number;
  encoder: "h264_nvenc" | "libx264";
}

function parseFfmpegTimeSec(line: string): number | null {
  const m = line.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function runFfmpeg(
  ffmpegBinPath: string,
  args: string[],
  totalDuration: number,
  signal?: AbortSignal,
  onProgress?: (percent: number, message: string) => void
): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegBinPath, args, {
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32"
    });
    let stderr = "";
    let lastPct = -1;

    const onAbort = () => {
      killProcessTree(child);
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        reject(new Error("Shorts export cancelled"));
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
      if (stderr.length > 16_000) stderr = stderr.slice(-16_000);
      const t = parseFfmpegTimeSec(chunk);
      if (t !== null && totalDuration > 0 && onProgress) {
        const pct = Math.min(99, Math.max(0, Math.round((t / totalDuration) * 100)));
        if (pct !== lastPct) {
          lastPct = pct;
          onProgress(pct, `Dışa aktarılıyor: %${pct}`);
        }
      }
    });

    child.on("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) {
        reject(new Error("Shorts export cancelled"));
        return;
      }
      resolve({ code: code ?? 1, stderr });
    });
  });
}

function encoderArgs(encoder: "h264_nvenc" | "libx264"): string[] {
  if (encoder === "h264_nvenc") {
    return ["-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "19", "-pix_fmt", "yuv420p"];
  }
  return ["-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p"];
}

export async function exportShortsCut(
  options: ExportShortsCutOptions
): Promise<ExportShortsCutResult> {
  if (options.segments.length === 0) {
    throw new Error("En az bir video segmenti gerekli.");
  }

  const probed = await probeVideoInfo(options.ffprobeBinPath, options.inputVideoPath);
  const clamped: ShortsSegment[] = [];
  for (const seg of options.segments) {
    const start = Math.max(0, Math.min(seg.sourceIn, probed.durationSec));
    const end = Math.max(0, Math.min(seg.sourceOut, probed.durationSec));
    if (end - start < 0.1) {
      throw new Error(`Segment "${seg.id}" çok kısa (< 0.1 sn).`);
    }
    clamped.push({ id: seg.id, sourceIn: start, sourceOut: end });
  }

  const totalDuration = getShortsTotalDuration(clamped);
  if (totalDuration < 0.1) {
    throw new Error("Toplam Shorts süresi 0.1 sn'den kısa olamaz.");
  }

  await mkdir(path.dirname(options.outputVideoPath), { recursive: true });
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "osu-shorts-cut-"));

  try {
    const filterLines: string[] = [];
    for (let i = 0; i < clamped.length; i++) {
      const s = clamped[i]!;
      filterLines.push(
        `[0:v]trim=start=${s.sourceIn.toFixed(3)}:end=${s.sourceOut.toFixed(3)},setpts=PTS-STARTPTS[vseg${i}];`
      );
      if (probed.hasAudio) {
        filterLines.push(
          `[0:a]atrim=start=${s.sourceIn.toFixed(3)}:end=${s.sourceOut.toFixed(3)},asetpts=PTS-STARTPTS[aseg${i}];`
        );
      }
    }

    const concatInputs: string[] = [];
    for (let i = 0; i < clamped.length; i++) {
      concatInputs.push(`[vseg${i}]`);
      if (probed.hasAudio) concatInputs.push(`[aseg${i}]`);
    }
    if (probed.hasAudio) {
      filterLines.push(`${concatInputs.join("")}concat=n=${clamped.length}:v=1:a=1[vcat][acat];`);
    } else {
      filterLines.push(`${concatInputs.join("")}concat=n=${clamped.length}:v=1:a=0[vcat];`);
    }

    const baseArgs: string[] = ["-hide_banner", "-nostdin", "-y", "-i", options.inputVideoPath];
    const useOutro = options.outro.enabled && totalDuration > 0.6;

    if (useOutro) {
      const captionRes = await composeShortsOutroCaption({
        width: probed.width,
        height: probed.height,
        line1: options.outro.line1,
        accentText: options.outro.accentText,
        line2Suffix: options.outro.line2Suffix,
        assetsRoot: options.assetsRoot
      });
      const captionPath = path.join(tmpDir, "outro_caption.png");
      await writeFile(captionPath, captionRes.pngBuffer);
      baseArgs.push("-loop", "1", "-i", captionPath);

      const effOutroDur = Math.min(options.outro.durationSec, Math.max(0.5, totalDuration - 0.3));
      const outroStart = Math.max(0, totalDuration - effOutroDur);
      const fadeInDur = Math.min(0.35, effOutroDur * 0.35);

      filterLines.push(`[vcat]split=2[vsharp][vblur_src];`);
      filterLines.push(
        `[vblur_src]gblur=sigma=${Math.max(1, options.outro.blurSigma).toFixed(1)},eq=brightness=-0.10:saturation=0.90,format=rgba,fade=t=in:st=${outroStart.toFixed(3)}:d=${fadeInDur.toFixed(3)}:alpha=1[vblur];`
      );
      filterLines.push(`[vsharp][vblur]overlay=0:0:eof_action=pass:format=auto[vbg];`);
      filterLines.push(
        `[1:v]format=rgba,fade=t=in:st=${(outroStart + 0.06).toFixed(3)}:d=${fadeInDur.toFixed(3)}:alpha=1[vcap];`
      );
      filterLines.push(`[vbg][vcap]overlay=0:0:shortest=1:format=auto,format=yuv420p[vout]`);

      if (probed.hasAudio) {
        if (options.outro.fadeAudioSec > 0) {
          const fadeDur = Math.min(options.outro.fadeAudioSec, totalDuration);
          const fadeStart = Math.max(0, totalDuration - fadeDur);
          filterLines.push(`;[acat]afade=t=out:st=${fadeStart.toFixed(3)}:d=${fadeDur.toFixed(3)}[aout]`);
        } else {
          filterLines.push(`;[acat]anull[aout]`);
        }
      }
    } else {
      filterLines.push(`[vcat]format=yuv420p[vout]`);
      if (probed.hasAudio) {
        filterLines.push(`;[acat]anull[aout]`);
      }
    }

    const filterPath = path.join(tmpDir, "filtergraph.txt");
    await writeFile(filterPath, filterLines.join("\n"), "utf8");
    // "-/option file" reads the value from a file; newer FFmpeg removed -filter_complex_script.
    baseArgs.push("-/filter_complex", filterPath);

    const tailArgs: string[] = ["-map", "[vout]"];
    if (probed.hasAudio) {
      tailArgs.push("-map", "[aout]", "-c:a", "aac", "-b:a", "192k");
    }
    tailArgs.push("-t", totalDuration.toFixed(3), "-movflags", "+faststart", "-y", options.outputVideoPath);

    const tryNvenc =
      options.preferredEncoder === "h264_nvenc" ||
      (options.preferredEncoder !== "libx264" && process.platform === "win32");

    let usedEncoder: "h264_nvenc" | "libx264" = "libx264";
    if (tryNvenc) {
      options.onProgress?.(2, "NVENC ile dışa aktarılıyor...");
      const res = await runFfmpeg(
        options.ffmpegBinPath,
        [...baseArgs, ...encoderArgs("h264_nvenc"), ...tailArgs],
        totalDuration,
        options.signal,
        options.onProgress
      );
      if (res.code === 0) {
        usedEncoder = "h264_nvenc";
      } else if (options.preferredEncoder === "h264_nvenc") {
        throw new Error(`ffmpeg h264_nvenc failed (${res.code}): ${res.stderr.slice(-500)}`);
      } else {
        options.onProgress?.(4, "NVENC kullanılamadı, libx264 ile deneniyor...");
        const fb = await runFfmpeg(
          options.ffmpegBinPath,
          [...baseArgs, ...encoderArgs("libx264"), ...tailArgs],
          totalDuration,
          options.signal,
          options.onProgress
        );
        if (fb.code !== 0) {
          throw new Error(`ffmpeg libx264 failed (${fb.code}): ${fb.stderr.slice(-500)}`);
        }
        usedEncoder = "libx264";
      }
    } else {
      options.onProgress?.(2, "libx264 ile dışa aktarılıyor...");
      const res = await runFfmpeg(
        options.ffmpegBinPath,
        [...baseArgs, ...encoderArgs("libx264"), ...tailArgs],
        totalDuration,
        options.signal,
        options.onProgress
      );
      if (res.code !== 0) {
        throw new Error(`ffmpeg libx264 failed (${res.code}): ${res.stderr.slice(-500)}`);
      }
      usedEncoder = "libx264";
    }

    const outInfo = await stat(options.outputVideoPath);
    const outProbe = await probeVideoInfo(options.ffprobeBinPath, options.outputVideoPath);
    options.onProgress?.(100, "Shorts dışa aktarma tamamlandı.");

    return {
      outputVideoPath: options.outputVideoPath,
      durationSec: outProbe.durationSec,
      width: outProbe.width,
      height: outProbe.height,
      bytes: outInfo.size,
      encoder: usedEncoder
    };
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
