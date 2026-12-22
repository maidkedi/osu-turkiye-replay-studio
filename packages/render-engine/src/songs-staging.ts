import { existsSync } from "node:fs";
import { copyFile, link, mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";

export interface StagedSongsDir {
  songsDir: string;
  staged: boolean;
  /** Kaç dosya kopyalanmak zorunda kaldı (hard link olmadığında; ör. farklı disk). */
  copiedFiles?: number;
  cleanup: () => Promise<void>;
}

/**
 * Bir klasörün dosyalarını hedefe hard link ile bağlar (anında, ek yer kaplamaz); hard link
 * olmazsa (farklı disk/dosya sistemi) kopyalar. Alt klasörler (ör. storyboard "sb/") korunur.
 * `skipDir` atlanır: çıktı klasörü harita klasörünün içindeyse geçici klasör kendi içine
 * tekrar tekrar kopyalanmasın. Kopyalanan dosya sayısını döner.
 */
async function linkTreeInto(
  sourceDir: string,
  targetDir: string,
  skipDir: string
): Promise<number> {
  await mkdir(targetDir, { recursive: true });
  let copied = 0;
  for (const entry of await readdir(sourceDir, { withFileTypes: true })) {
    const from = path.join(sourceDir, entry.name);
    const to = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      if (path.resolve(from) === skipDir) continue;
      copied += await linkTreeInto(from, to, skipDir);
    } else if (entry.isFile()) {
      try {
        await link(from, to);
      } catch {
        await copyFile(from, to);
        copied += 1;
      }
    }
    // Kısayol/junction gibi diğer girdiler atlanır: harita klasörlerinde bulunmazlar.
  }
  return copied;
}

/**
 * Tek bir harita klasörünü geçici bir Songs klasörüne koyar; danser-cli binlerce haritayı
 * taramak yerine sadece bunu içe aktarır.
 *
 * Neden junction/symlink değil: danser-go (Go'nun klasör gezintisi) dizin kısayollarının
 * içine girmez; kısayollu klasörde "Found 0 files" der ve harita bulunamaz. Bu yüzden
 * klasörün kendisi gerçek bir klasör olarak oluşturulur ve dosyalar hard link ile bağlanır.
 *
 * Temizlik güvenlidir: hard link'i silmek sadece o ad girdisini siler, asıl dosyanın içeriği
 * kullanıcının Songs klasöründe olduğu gibi kalır; kopyalar zaten ayrı dosyalardır.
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

  const stageRoot = path.join(baseTempDir, "_songs_stage");
  const cleanup = async (): Promise<void> => {
    await rm(stageRoot, { recursive: true, force: true }).catch(() => {});
  };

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

    // Önceki yarıda kalmış bir işten kalan klasör varsa temizle.
    await cleanup();
    const copiedFiles = await linkTreeInto(
      mapFolder,
      path.join(stageRoot, folderName),
      path.resolve(baseTempDir)
    );

    return { songsDir: stageRoot, staged: true, copiedFiles, cleanup };
  } catch {
    await cleanup();
    return { songsDir: fallbackSongsDir, staged: false, cleanup: noopCleanup };
  }
}
