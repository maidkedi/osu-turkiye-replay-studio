import { existsSync } from "node:fs";
import { mkdir, rm, rmdir, stat, symlink, unlink } from "node:fs/promises";
import path from "node:path";

export interface StagedSongsDir {
  songsDir: string;
  staged: boolean;
  cleanup: () => Promise<void>;
}

/**
 * Isolates a single beatmap folder into a temporary Songs directory using a
 * directory junction (Windows) or symlink (POSIX) so danser-cli only imports
 * that one beatmap instead of scanning thousands of songs on startup.
 *
 * Cleanup ALWAYS unlinks/removes the directory link BEFORE removing the
 * staging root so the user's real beatmap files are never touched.
 */
export async function stageSingleBeatmapSongsDir(
  osuFilePath: string | null | undefined,
  baseTempDir: string,
  fallbackSongsDir: string
): Promise<StagedSongsDir> {
  const noopCleanup = async (): Promise<void> => {};

  if (!osuFilePath || osuFilePath.trim().length === 0 || !existsSync(osuFilePath)) {
    return { songsDir: fallbackSongsDir, staged: false, cleanup: noopCleanup };
  }

  try {
    const info = await stat(osuFilePath);
    if (!info.isFile() || !osuFilePath.toLowerCase().endsWith(".osu")) {
      return { songsDir: fallbackSongsDir, staged: false, cleanup: noopCleanup };
    }

    const mapFolder = path.resolve(path.dirname(osuFilePath));
    const folderName = path.basename(mapFolder);
    if (!folderName || folderName === "." || folderName === "..") {
      return { songsDir: fallbackSongsDir, staged: false, cleanup: noopCleanup };
    }

    const stageRoot = path.join(baseTempDir, "_songs_stage");
    const linkPath = path.join(stageRoot, folderName);

    await mkdir(stageRoot, { recursive: true });
    if (existsSync(linkPath)) {
      if (process.platform === "win32") {
        await rmdir(linkPath).catch(() => unlink(linkPath).catch(() => {}));
      } else {
        await unlink(linkPath).catch(() => {});
      }
    }

    const linkType: "junction" | "dir" = process.platform === "win32" ? "junction" : "dir";
    await symlink(mapFolder, linkPath, linkType);

    let cleaned = false;
    const cleanup = async (): Promise<void> => {
      if (cleaned) return;
      cleaned = true;
      // Remove the junction/symlink itself first so target folder contents remain untouched.
      if (process.platform === "win32") {
        await rmdir(linkPath).catch(() => unlink(linkPath).catch(() => {}));
      } else {
        await unlink(linkPath).catch(() => {});
      }
      await rm(stageRoot, { recursive: true, force: true }).catch(() => {});
    };

    return { songsDir: stageRoot, staged: true, cleanup };
  } catch {
    return { songsDir: fallbackSongsDir, staged: false, cleanup: noopCleanup };
  }
}
