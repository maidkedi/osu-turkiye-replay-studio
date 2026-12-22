import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { importAvatarImage } from "./avatar-import.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "osu-avatar-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function solidImage(width: number, height: number) {
  return sharp({ create: { width, height, channels: 3, background: "#e41b42" } });
}

describe("importAvatarImage", () => {
  it("converts to a size-limited PNG that no longer depends on the original", async () => {
    const source = path.join(dir, "photo.webp");
    await writeFile(source, await solidImage(3000, 1500).webp().toBuffer());

    const result = await importAvatarImage(source, dir);
    await rm(source);

    expect(path.dirname(result)).toBe(path.join(dir, "avatars", "manual"));
    const meta = await sharp(result).metadata();
    expect(meta).toMatchObject({ format: "png", width: 1024, height: 512 });
  });

  it("applies the EXIF rotation of phone photos", async () => {
    const source = path.join(dir, "phone.jpg");
    await writeFile(source, await solidImage(200, 100).jpeg().withMetadata({ orientation: 6 }).toBuffer());

    const meta = await sharp(await importAvatarImage(source, dir)).metadata();
    expect(meta).toMatchObject({ width: 100, height: 200 });
  });

  it("rejects files that are not pictures", async () => {
    const source = path.join(dir, "fake.png");
    await writeFile(source, "not an image");
    await expect(importAvatarImage(source, dir)).rejects.toThrow("Profil fotoğrafı okunamadı");
  });
});
