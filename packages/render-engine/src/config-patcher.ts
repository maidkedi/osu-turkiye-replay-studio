import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AppSettings, PlatformProfile } from "@osu-render/contracts";

export interface DanserConfigPatchOptions {
  jobId: string;
  baseRenderConfigPath: string;
  danserDir: string;
  osuSongsDir: string;
  osuSkinsDir: string;
  osuReplaysDir: string;
  skinName?: string | null;
  tempOutputDir: string;
  platformProfile?: PlatformProfile;
  nvencAvailable?: boolean;
  intermediateCq?: number;
  resolutionOverride?: { width: number; height: number; fps?: number };
  audioOverride?: { musicVolume?: number; sampleVolume?: number };
  danserOverrides?: Record<string, unknown>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepMergePlain(
  target: Record<string, unknown>,
  source: Record<string, unknown>
): void {
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (isPlainObject(value) && isPlainObject(target[key])) {
      deepMergePlain(target[key] as Record<string, unknown>, value);
    } else if (isPlainObject(value)) {
      target[key] = JSON.parse(JSON.stringify(value));
    } else {
      target[key] = value;
    }
  }
}

function hasOverridePath(
  overrides: Record<string, unknown> | undefined,
  keys: readonly string[]
): boolean {
  if (!overrides) return false;
  let cur: unknown = overrides;
  for (const key of keys) {
    if (!isPlainObject(cur) || !(key in cur)) return false;
    cur = cur[key];
  }
  return cur !== undefined;
}

const ASPECT_ADJUSTED_HUD_KEYS = [
  "PPCounter",
  "HitCounter",
  "StrainGraph",
  "AimErrorMeter"
] as const;

export interface PatchedDanserConfig {
  settingsName: string;
  settingsFilePath: string;
  encoder: "h264_nvenc" | "libx264";
  leadInHold: number;
  resultsScreenTime: number;
  frameWidth: number;
  frameHeight: number;
  fps: number;
  rawConfig: Record<string, unknown>;
  cleanup: () => Promise<void>;
}

export async function createPatchedDanserConfig(
  options: DanserConfigPatchOptions
): Promise<PatchedDanserConfig> {
  const raw = await readFile(options.baseRenderConfigPath, "utf-8");
  const config: Record<string, unknown> = JSON.parse(raw) as Record<string, unknown>;

  // Capture base resolution before overrides for aspect-ratio HUD repositioning.
  const baseRecording = isPlainObject(config.Recording) ? config.Recording : {};
  const baseFrameWidth = Number((baseRecording.FrameWidth as number | undefined) ?? 2560);
  const baseFrameHeight = Number((baseRecording.FrameHeight as number | undefined) ?? 1440);

  // Deep clone to avoid mutating the original object structure
  const cloned: Record<string, unknown> = JSON.parse(JSON.stringify(config));

  // Apply user-customized Danser profile overrides first.
  if (options.danserOverrides) {
    deepMergePlain(cloned, options.danserOverrides);
  }

  // Determine encoder
  let encoder: "h264_nvenc" | "libx264";
  if (options.platformProfile === "linux_x264") {
    encoder = "libx264";
  } else if (options.platformProfile === "windows_nvenc") {
    encoder = "h264_nvenc";
  } else {
    const nvencAvailable = options.nvencAvailable ?? process.platform === "win32";
    encoder = nvencAvailable ? "h264_nvenc" : "libx264";
  }

  // Ensure nested objects exist before patching
  if (!cloned.General || typeof cloned.General !== "object") {
    cloned.General = {};
  }
  const general = cloned.General as Record<string, unknown>;

  if (!cloned.Skin || typeof cloned.Skin !== "object") {
    cloned.Skin = {};
  }
  const skin = cloned.Skin as Record<string, unknown>;

  if (!cloned.Recording || typeof cloned.Recording !== "object") {
    cloned.Recording = {};
  }
  const recording = cloned.Recording as Record<string, unknown>;

  if (!cloned.Playfield || typeof cloned.Playfield !== "object") {
    cloned.Playfield = {};
  }
  const playfield = cloned.Playfield as Record<string, unknown>;

  if (!cloned.Gameplay || typeof cloned.Gameplay !== "object") {
    cloned.Gameplay = {};
  }
  const gameplay = cloned.Gameplay as Record<string, unknown>;

  // Patch General paths and skip slow Discord RPC / .osz auto-unpack during headless render.
  general.OsuSongsDir = options.osuSongsDir;
  general.OsuSkinsDir = options.osuSkinsDir;
  general.OsuReplaysDir = options.osuReplaysDir;
  if (!hasOverridePath(options.danserOverrides, ["General", "DiscordPresenceOn"])) {
    general.DiscordPresenceOn = false;
  }
  if (!hasOverridePath(options.danserOverrides, ["General", "UnpackOszFiles"])) {
    general.UnpackOszFiles = false;
  }

  // Patch skin name if provided
  if (options.skinName) {
    skin.CurrentSkin = options.skinName;
  }

  // Patch Recording output dir and encoder
  recording.OutputDir = options.tempOutputDir;
  recording.Encoder = encoder;

  // Patch encoder-specific quality settings (use fast intermediate presets unless user overrode Preset/CQ/CRF)
  if (encoder === "h264_nvenc") {
    const existing = typeof recording.h264_nvenc === "object" && recording.h264_nvenc !== null
      ? recording.h264_nvenc as Record<string, unknown>
      : {};
    const preset = hasOverridePath(options.danserOverrides, ["Recording", "h264_nvenc", "Preset"])
      ? existing.Preset
      : "p4";
    const cq = hasOverridePath(options.danserOverrides, ["Recording", "h264_nvenc", "CQ"])
      ? existing.CQ
      : options.intermediateCq ?? 15;
    recording.h264_nvenc = { ...existing, CQ: cq, Preset: preset };
  } else {
    const existing = typeof recording.libx264 === "object" && recording.libx264 !== null
      ? recording.libx264 as Record<string, unknown>
      : {};
    const preset = hasOverridePath(options.danserOverrides, ["Recording", "libx264", "Preset"])
      ? existing.Preset
      : "veryfast";
    const crf = hasOverridePath(options.danserOverrides, ["Recording", "libx264", "CRF"])
      ? existing.CRF
      : options.intermediateCq ?? 14;
    recording.libx264 = { ...existing, CRF: crf, Preset: preset };
  }

  // Patch resolution override if provided
  if (options.resolutionOverride) {
    recording.FrameWidth = options.resolutionOverride.width;
    recording.FrameHeight = options.resolutionOverride.height;
    if (options.resolutionOverride.fps !== undefined) {
      recording.FPS = options.resolutionOverride.fps;
    }
  }

  // Auto-reposition right-side Danser HUD elements (PPCounter, HitCounter, StrainGraph, AimErrorMeter)
  // when rendering at a narrower aspect ratio (e.g. 16:9 Render.json -> 4:3 1v1 cutout),
  // unless the user explicitly overrode that element's XPosition in danserOverrides.
  const targetFrameWidth = Number((recording.FrameWidth as number | undefined) ?? baseFrameWidth);
  const targetFrameHeight = Number((recording.FrameHeight as number | undefined) ?? baseFrameHeight);
  if (baseFrameHeight > 0 && targetFrameHeight > 0) {
    const baseVirtualW = 768 * (baseFrameWidth / baseFrameHeight);
    const targetVirtualW = 768 * (targetFrameWidth / targetFrameHeight);
    if (Math.abs(targetVirtualW - baseVirtualW) > 10) {
      for (const hudKey of ASPECT_ADJUSTED_HUD_KEYS) {
        if (hasOverridePath(options.danserOverrides, ["Gameplay", hudKey, "XPosition"])) {
          continue;
        }
        const elem = gameplay[hudKey];
        if (!isPlainObject(elem) || typeof elem.XPosition !== "number") {
          continue;
        }
        if (elem.XPosition > baseVirtualW * 0.55) {
          const rightMargin = baseVirtualW - elem.XPosition;
          elem.XPosition = Math.max(0, Math.round(targetVirtualW - rightMargin));
        } else if (elem.XPosition > targetVirtualW) {
          elem.XPosition = Math.round(elem.XPosition * (targetVirtualW / baseVirtualW));
        }
      }
    }
  }

  // Patch audio override if provided (e.g. hitsounds-only pass for 1v1 stereo hitsounds)
  if (options.audioOverride) {
    if (!cloned.Audio || typeof cloned.Audio !== "object") {
      cloned.Audio = {};
    }
    const audio = cloned.Audio as Record<string, unknown>;
    if (options.audioOverride.musicVolume !== undefined) {
      audio.MusicVolume = options.audioOverride.musicVolume;
    }
    if (options.audioOverride.sampleVolume !== undefined) {
      audio.SampleVolume = options.audioOverride.sampleVolume;
    }
  }

  // Extract timing and dimension values from the patched config
  const leadInHold = Number(
    (playfield.LeadInHold as number | undefined) ?? 2
  );
  const resultsScreenTime = Number(
    (gameplay.ResultsScreenTime as number | undefined) ?? 5
  );
  const frameWidth = Number(
    (recording.FrameWidth as number | undefined) ?? 2560
  );
  const frameHeight = Number(
    (recording.FrameHeight as number | undefined) ?? 1440
  );
  const fps = Number(
    (recording.FPS as number | undefined) ?? 60
  );

  // Sanitize jobId and construct settings paths
  const safeJobId = options.jobId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const settingsName = `auto_${safeJobId}`;
  const settingsDir = path.join(options.danserDir, "settings");
  const settingsFilePath = path.join(settingsDir, `${settingsName}.json`);

  // Ensure settings directory exists and write the patched config
  await mkdir(settingsDir, { recursive: true });
  await writeFile(settingsFilePath, JSON.stringify(cloned, null, "\t"), "utf-8");

  let cleaned = false;
  const cleanup = async (): Promise<void> => {
    if (cleaned) return;
    cleaned = true;
    await rm(settingsFilePath, { force: true });
  };

  return {
    settingsName,
    settingsFilePath,
    encoder,
    leadInHold,
    resultsScreenTime,
    frameWidth,
    frameHeight,
    fps,
    rawConfig: cloned,
    cleanup
  };
}
