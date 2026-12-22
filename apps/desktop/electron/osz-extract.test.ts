import crypto from "node:crypto";
import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractOszForReplay } from "./osz-extract.js";

const OSU = Buffer.from("osu file format v14");
const MD5 = crypto.createHash("md5").update(OSU).digest("hex");

let dir: string;
let osz: string;
let songs: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "osz-extract-"));
  osz = path.join(dir, "123 Artist - Title.osz");
  songs = path.join(dir, "Songs");
  const zip = new AdmZip();
  zip.addFile("other.osu", Buffer.from("another difficulty"));
  zip.addFile("map.osu", OSU);
  zip.addFile("bg.jpg", Buffer.from("picture"));
  await writeFile(osz, zip.toBuffer());
});

afterEach(async () => {
  for (const name of await readdir(songs).catch(() => [])) {
    await chmod(path.join(songs, name, "bg.jpg"), 0o666).catch(() => {});
  }
  await rm(dir, { recursive: true, force: true });
});

describe("extractOszForReplay", () => {
  it("imports again while a file from the first import cannot be overwritten", async () => {
    const first = await extractOszForReplay(osz, songs, MD5);
    // Read-only stands in for a background image the preview has open: writing to it fails.
    await chmod(path.join(path.dirname(first.osuFilePath!), "bg.jpg"), 0o444);

    const second = await extractOszForReplay(osz, songs, MD5);
    expect(second).toEqual({ osuFilePath: first.osuFilePath, warnings: [] });
    expect(path.basename(second.osuFilePath!)).toBe("map.osu");
  });

  it("still returns the map, with a warning, when a changed picture cannot be written", async () => {
    const first = await extractOszForReplay(osz, songs, MD5);
    const picture = path.join(path.dirname(first.osuFilePath!), "bg.jpg");
    await writeFile(picture, "edited");
    await chmod(picture, 0o444);

    const second = await extractOszForReplay(osz, songs, MD5);
    expect(second.osuFilePath).toBe(first.osuFilePath);
    expect(second.warnings).toEqual(["Beatmap dosyası yazılamadı: bg.jpg"]);
  });

  it("handles both 1v1 sides importing the same file at once", async () => {
    const [left, right] = await Promise.all([
      extractOszForReplay(osz, songs, MD5),
      extractOszForReplay(osz, songs, MD5)
    ]);
    expect(left).toEqual(right);
    expect(left.warnings).toEqual([]);
  });

  it("keeps working after a failed import", async () => {
    await expect(extractOszForReplay(path.join(dir, "missing.osz"), songs, MD5)).rejects.toThrow();
    expect((await extractOszForReplay(osz, songs, MD5)).osuFilePath).not.toBeNull();
  });
});
