import crypto from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import AdmZip from "adm-zip";
import { isPathInside } from "./paths.js";

export interface OszExtractResult {
  osuFilePath: string | null;
  warnings: string[];
}

async function hasSameContent(filePath: string, data: Buffer): Promise<boolean> {
  try {
    return (await readFile(filePath)).equals(data);
  } catch {
    return false;
  }
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Unpacks the .osz into the Songs folder and finds the difficulty the replay was played on.
 *
 * Files that are already there are left alone: the preview keeps the background image open, and
 * Windows refuses to overwrite an open file. Imports run one at a time because 1v1 imports the
 * same .osz for both players at once.
 */
export function extractOszForReplay(
  oszPath: string,
  osuSongsDir: string,
  targetBeatmapMd5: string
): Promise<OszExtractResult> {
  const run = queue.then(() => unpackOsz(oszPath, osuSongsDir, targetBeatmapMd5));
  queue = run.catch(() => {});
  return run;
}

async function unpackOsz(
  oszPath: string,
  osuSongsDir: string,
  targetBeatmapMd5: string
): Promise<OszExtractResult> {
  const warnings: string[] = [];
  const buf = await readFile(oszPath);
  const hash8 = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 8);
  const baseName = path
    .basename(oszPath, path.extname(oszPath))
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48) || "beatmap";

  const targetDir = path.join(osuSongsDir, `${baseName}_${hash8}`);
  await mkdir(targetDir, { recursive: true });

  const MAX_OSZ_ENTRIES = 2000;
  const MAX_OSZ_ENTRY_BYTES = 128 * 1024 * 1024;
  const MAX_OSZ_TOTAL_BYTES = 512 * 1024 * 1024;

  const zip = new AdmZip(buf);
  const extractedOsuFiles: string[] = [];
  const osuMd5Map = new Map<string, string>();
  let entryCount = 0;
  let totalUncompressedBytes = 0;

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    entryCount += 1;
    if (entryCount > MAX_OSZ_ENTRIES) {
      throw new Error(`.osz arşivi maksimum dosya sınırını (${MAX_OSZ_ENTRIES}) aşıyor.`);
    }
    if (entry.header && entry.header.size > MAX_OSZ_ENTRY_BYTES) {
      throw new Error(`.osz içindeki dosya boyut sınırını aşıyor: ${entry.entryName}`);
    }

    const normalized = entry.entryName.replace(/\\/g, "/").replace(/^\/+/, "");
    const segments = normalized.split("/").filter((s) => s.length > 0 && s !== ".");
    if (segments.length === 0 || segments.includes("..")) continue;

    const dest = path.resolve(targetDir, ...segments);
    if (!isPathInside(dest, targetDir)) continue;

    const data = entry.getData();
    if (data.length > MAX_OSZ_ENTRY_BYTES) {
      throw new Error(`.osz içindeki dosya boyut sınırını aşıyor: ${entry.entryName}`);
    }
    totalUncompressedBytes += data.length;
    if (totalUncompressedBytes > MAX_OSZ_TOTAL_BYTES) {
      throw new Error(".osz arşivi maksimum açılmış boyut sınırını (512 MB) aşıyor.");
    }
    if (await hasSameContent(dest, data)) {
      // Already unpacked by an earlier import.
    } else {
      try {
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, data);
      } catch (err) {
        // The .osu file is essential; a picture or sound that could not be written is not.
        if (dest.toLowerCase().endsWith(".osu")) throw err;
        warnings.push(`Beatmap dosyası yazılamadı: ${path.basename(dest)}`);
      }
    }

    if (dest.toLowerCase().endsWith(".osu")) {
      extractedOsuFiles.push(dest);
      osuMd5Map.set(dest, crypto.createHash("md5").update(data).digest("hex").toLowerCase());
    }
  }

  if (extractedOsuFiles.length === 0) {
    warnings.push(".osz arşivinde .osu dosyası bulunamadı.");
    return { osuFilePath: null, warnings };
  }

  const expectedMd5 = targetBeatmapMd5.toLowerCase();
  for (const osuFile of extractedOsuFiles) {
    const md5 = osuMd5Map.get(osuFile);
    if (md5 === expectedMd5) {
      return { osuFilePath: osuFile, warnings };
    }
  }

  if (extractedOsuFiles.length === 1) {
    warnings.push("Tek .osu dosyası seçildi ancak MD5 replay ile birebir eşleşmedi.");
    return { osuFilePath: extractedOsuFiles[0], warnings };
  }

  warnings.push("Replay MD5 ile eşleşen .osu bulunamadı, ilk zorluk seçildi.");
  return { osuFilePath: extractedOsuFiles[0], warnings };
}
