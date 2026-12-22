import crypto from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const MAX_AVATAR_SIZE = 1024;
const ALLOWED_FORMATS: ReadonlySet<string> = new Set(["png", "jpeg", "webp", "gif", "heif"]);

/**
 * Converts a user-picked picture to a PNG inside the app cache and returns its path.
 * The copy keeps queued renders working if the original is moved or deleted, and the
 * PNG conversion gives every renderer the same format with EXIF rotation applied.
 */
export async function importAvatarImage(sourcePath: string, cacheRoot: string): Promise<string> {
  const source = await readFile(sourcePath);

  let png: Buffer;
  try {
    const { format } = await sharp(source).metadata();
    if (!format || !ALLOWED_FORMATS.has(format)) {
      throw new Error(`unsupported format: ${format ?? "unknown"}`);
    }
    png = await sharp(source)
      .rotate()
      .resize(MAX_AVATAR_SIZE, MAX_AVATAR_SIZE, { fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer();
  } catch {
    throw new Error("Profil fotoğrafı okunamadı. PNG, JPG, WebP, GIF veya AVIF bir görsel seçin.");
  }

  const hash = crypto.createHash("sha256").update(png).digest("hex").slice(0, 16);
  const avatarDir = path.join(cacheRoot, "avatars", "manual");
  const avatarPath = path.join(avatarDir, `${hash}.png`);
  await mkdir(avatarDir, { recursive: true });
  await writeFile(avatarPath, png);
  return avatarPath;
}
