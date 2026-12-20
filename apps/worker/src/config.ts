import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  AppSettingsSchema,
  PlatformProfileSchema,
  type AppSettings,
  type PlatformProfile
} from "@osu-render/contracts";

export const WorkerProfileNameSchema = z.enum(["windows-nvenc", "debian-cpu", "auto"]);
export type WorkerProfileName = z.infer<typeof WorkerProfileNameSchema>;

export const WorkerProfileConfigSchema = z.object({
  id: z.string().min(1),
  platformProfile: PlatformProfileSchema,
  resolution: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    fps: z.number().int().positive()
  }),
  ffmpeg: z.object({
    encoder: z.enum(["h264_nvenc", "libx264"]),
    preset: z.string().min(1),
    crf: z.number().int().min(0).max(51)
  })
});
export type WorkerProfileConfig = z.infer<typeof WorkerProfileConfigSchema>;

export interface ResolvedProfileOptions {
  platformProfile: PlatformProfile;
  resolutionOverride?: {
    width: number;
    height: number;
    fps?: number;
  };
}

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKER_ROOT = path.resolve(MODULE_DIR, "..");

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export function resolveWorkspaceRoot(explicitRoot?: string): string {
  if (explicitRoot && explicitRoot.trim().length > 0) {
    return path.resolve(explicitRoot);
  }

  // apps/worker/src or apps/worker/dist -> repo root is 3 levels up from file, 2 levels up from WORKER_ROOT
  return path.resolve(WORKER_ROOT, "..", "..");
}

export function resolveWorkerProfilesDir(): string {
  return path.join(WORKER_ROOT, "profiles");
}

export async function loadDebianCpuProfile(): Promise<WorkerProfileConfig> {
  const profilePath = path.join(resolveWorkerProfilesDir(), "debian-cpu.json");
  const raw = await readFile(profilePath, "utf-8");
  return WorkerProfileConfigSchema.parse(JSON.parse(raw));
}

export async function resolveProfileOptions(
  profile?: WorkerProfileName
): Promise<ResolvedProfileOptions> {
  if (profile === "windows-nvenc") {
    return {
      platformProfile: "windows_nvenc"
    };
  }

  if (profile === "debian-cpu") {
    const config = await loadDebianCpuProfile();
    return {
      platformProfile: config.platformProfile,
      resolutionOverride: {
        width: config.resolution.width,
        height: config.resolution.height,
        fps: config.resolution.fps
      }
    };
  }

  return {
    platformProfile: "auto"
  };
}

export async function loadAppSettings(
  workspaceRoot: string,
  explicitSettingsPath?: string
): Promise<AppSettings> {
  const settingsPath =
    explicitSettingsPath ?? path.join(workspaceRoot, "workspace", "app-settings.json");

  if (await pathExists(settingsPath)) {
    const raw = await readFile(settingsPath, "utf-8");
    return AppSettingsSchema.parse(JSON.parse(raw));
  }

  const isWin = process.platform === "win32";
  return AppSettingsSchema.parse({
    osuSongsDir: path.join(workspaceRoot, "workspace", "osu", "Songs"),
    osuSkinsDir: path.join(workspaceRoot, "workspace", "osu", "Skins"),
    osuReplaysDir: path.join(workspaceRoot, "workspace", "osu", "Replays"),
    danserBinPath: path.join(
      workspaceRoot,
      "bin",
      "danser",
      isWin ? "danser-cli.exe" : "danser-cli"
    ),
    ffmpegBinPath: isWin
      ? path.join(workspaceRoot, "bin", "ffmpeg", "ffmpeg.exe")
      : "ffmpeg",
    ffprobeBinPath: isWin
      ? path.join(workspaceRoot, "bin", "ffmpeg", "ffprobe.exe")
      : "ffprobe",
    renderConfigPath: path.join(workspaceRoot, "config", "Render.json"),
    cacheDir: path.join(workspaceRoot, "workspace", "cache"),
    outputDir: path.join(workspaceRoot, "workspace", "output"),
    preferredEncoder: isWin ? "auto" : "libx264"
  });
}

const SAFE_TEMPLATE_ID_RE = /^[a-zA-Z0-9_-]+$/;

export function sanitizeTemplateId(rawId: string): string | null {
  const trimmed = rawId.trim();
  if (trimmed.length === 0 || !SAFE_TEMPLATE_ID_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function resolveSafeTemplatePath(
  assetsRoot: string,
  templateId: string
): string | null {
  const safeId = sanitizeTemplateId(templateId);
  if (!safeId) {
    return null;
  }

  const templatesDir = path.resolve(assetsRoot, "templates");
  const candidate = path.resolve(templatesDir, `${safeId}.json`);
  const rel = path.relative(templatesDir, candidate);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }

  return candidate;
}
