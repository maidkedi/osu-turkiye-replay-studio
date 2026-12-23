import { readFile, stat } from "node:fs/promises";
import path from "node:path";

export interface OsuDbBeatmapEntry {
  folderName: string;
  osuFileName: string;
  beatmapSetId: number;
}

interface CachedOsuDb {
  mtimeMs: number;
  size: number;
  map: Map<string, OsuDbBeatmapEntry>;
}

const osuDbCache = new Map<string, CachedOsuDb>();

class OsuDbCursor {
  public offset = 0;

  constructor(private readonly buf: Buffer) {}

  public get length(): number {
    return this.buf.length;
  }

  private ensure(count: number): void {
    if (count < 0 || this.offset + count > this.buf.length) {
      throw new Error(`Unexpected EOF in osu!.db at offset ${this.offset} (need ${count})`);
    }
  }

  public readUInt8(): number {
    this.ensure(1);
    const value = this.buf.readUInt8(this.offset);
    this.offset += 1;
    return value;
  }

  public readInt32LE(): number {
    this.ensure(4);
    const value = this.buf.readInt32LE(this.offset);
    this.offset += 4;
    return value;
  }

  public skip(count: number): void {
    this.ensure(count);
    this.offset += count;
  }

  public readUleb128(): number {
    let result = 0;
    let multiplier = 1;
    for (let i = 0; i < 5; i += 1) {
      const byte = this.readUInt8();
      if (i === 4 && (byte & 0xf0) !== 0) {
        throw new Error(`ULEB128 32-bit overflow in osu!.db at offset ${this.offset - 1}`);
      }
      result += (byte & 0x7f) * multiplier;
      if ((byte & 0x80) === 0) {
        return result;
      }
      multiplier *= 128;
    }
    throw new Error(`Invalid ULEB128 in osu!.db at offset ${this.offset}`);
  }

  public readOsuString(): string {
    const prefix = this.readUInt8();
    if (prefix === 0x00) {
      return "";
    }
    if (prefix !== 0x0b) {
      throw new Error(`Invalid osu! string prefix 0x${prefix.toString(16)} at offset ${this.offset - 1}`);
    }
    const byteLength = this.readUleb128();
    this.ensure(byteLength);
    const value = this.buf.toString("utf8", this.offset, this.offset + byteLength);
    this.offset += byteLength;
    return value;
  }

  public skipOsuString(): void {
    const prefix = this.readUInt8();
    if (prefix === 0x00) {
      return;
    }
    if (prefix !== 0x0b) {
      throw new Error(`Invalid osu! string prefix 0x${prefix.toString(16)} at offset ${this.offset - 1}`);
    }
    const byteLength = this.readUleb128();
    this.skip(byteLength);
  }

  public skipStarRatingDict(): void {
    const count = this.readInt32LE();
    if (count < 0 || count > 1024) {
      throw new Error(`Invalid star rating pair count ${count} at offset ${this.offset - 4}`);
    }
    for (let i = 0; i < count; i += 1) {
      const keyTag = this.readUInt8();
      if (keyTag !== 0x08) {
        throw new Error(`Unexpected key tag 0x${keyTag.toString(16)} in osu!.db at offset ${this.offset - 1}`);
      }
      this.skip(4);
      const valTag = this.readUInt8();
      if (valTag === 0x0c) {
        // osu! stable >= 20250107 stores star ratings as 32-bit float
        this.skip(4);
      } else if (valTag === 0x0d) {
        // older osu! stable stores star ratings as 64-bit double
        this.skip(8);
      } else {
        throw new Error(`Unexpected value tag 0x${valTag.toString(16)} in osu!.db at offset ${this.offset - 1}`);
      }
    }
  }
}

export function parseOsuDbBuffer(buffer: Buffer): Map<string, OsuDbBeatmapEntry> {
  const cursor = new OsuDbCursor(buffer);
  const version = cursor.readInt32LE();
  cursor.skip(4 + 1 + 8); // folderCount, accountUnlocked, dateAccountUnlocked
  cursor.skipOsuString(); // playerName
  const numBeatmaps = cursor.readInt32LE();
  if (numBeatmaps < 0 || numBeatmaps > 5_000_000) {
    throw new Error(`Invalid beatmap count ${numBeatmaps} in osu!.db`);
  }

  const index = new Map<string, OsuDbBeatmapEntry>();

  for (let i = 0; i < numBeatmaps; i += 1) {
    if (version < 20191106) {
      cursor.skip(4); // entry byte size
    }

    // artist, artistUnicode, title, titleUnicode, creator, difficulty, audioFileName
    cursor.skipOsuString();
    cursor.skipOsuString();
    cursor.skipOsuString();
    cursor.skipOsuString();
    cursor.skipOsuString();
    cursor.skipOsuString();
    cursor.skipOsuString();

    const md5 = cursor.readOsuString().trim().toLowerCase();
    const osuFileName = cursor.readOsuString();

    // rankedStatus(1), circles(2), sliders(2), spinners(2), lastModificationTime(8)
    cursor.skip(1 + 2 + 2 + 2 + 8);

    // AR, CS, HP, OD
    if (version < 20140609) {
      cursor.skip(4);
    } else {
      cursor.skip(16);
    }

    // sliderVelocity (double)
    cursor.skip(8);

    // Star ratings for std, taiko, ctb, mania
    if (version >= 20140609) {
      cursor.skipStarRatingDict();
      cursor.skipStarRatingDict();
      cursor.skipStarRatingDict();
      cursor.skipStarRatingDict();
    }

    // drainTime(4), totalTime(4), previewTime(4)
    cursor.skip(12);

    // timingPoints (double + double + bool = 17 bytes each)
    const timingPointCount = cursor.readInt32LE();
    if (timingPointCount < 0 || timingPointCount > 1_000_000) {
      throw new Error(`Invalid timingPointCount ${timingPointCount} in osu!.db`);
    }
    cursor.skip(timingPointCount * 17);

    // beatmapId(4)
    cursor.skip(4);
    const beatmapSetId = cursor.readInt32LE();
    // threadId(4), 4 grades(4), localOffset(2), stackLeniency(4), mode(1)
    cursor.skip(4 + 4 + 2 + 4 + 1);

    // songSource, songTags
    cursor.skipOsuString();
    cursor.skipOsuString();
    // onlineOffset(2)
    cursor.skip(2);
    // fontUsed
    cursor.skipOsuString();
    // isUnplayed(1), lastPlayed(8), isOsz2(1)
    cursor.skip(1 + 8 + 1);

    const folderName = cursor.readOsuString();

    // lastChecked(8), 5 bools(5)
    cursor.skip(8 + 5);
    if (version < 20140609) {
      cursor.skip(2);
    }
    // lastModificationTime2(4), maniaScrollSpeed(1)
    cursor.skip(4 + 1);

    if (md5.length > 0 && folderName.length > 0 && osuFileName.length > 0) {
      index.set(md5, { folderName, osuFileName, beatmapSetId });
    }
  }

  return index;
}

export async function loadOsuDbIndex(
  osuDbPath: string
): Promise<Map<string, OsuDbBeatmapEntry> | null> {
  const normalizedPath = path.resolve(osuDbPath);
  let info;
  try {
    info = await stat(normalizedPath);
  } catch {
    osuDbCache.delete(normalizedPath);
    return null;
  }
  if (!info.isFile()) {
    osuDbCache.delete(normalizedPath);
    return null;
  }

  const cached = osuDbCache.get(normalizedPath);
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
    return cached.map;
  }

  try {
    const buffer = await readFile(normalizedPath);
    const map = parseOsuDbBuffer(buffer);
    osuDbCache.set(normalizedPath, {
      mtimeMs: info.mtimeMs,
      size: info.size,
      map
    });
    return map;
  } catch {
    osuDbCache.delete(normalizedPath);
    return null;
  }
}

export async function resolveBeatmapFromOsuDb(
  md5: string,
  osuSongsDir: string
): Promise<string | null> {
  const targetMd5 = md5.trim().toLowerCase();
  if (targetMd5.length === 0) {
    return null;
  }

  const songsRoot = path.resolve(osuSongsDir);
  const osuDbPath = path.join(path.dirname(songsRoot), "osu!.db");
  const dbMap = await loadOsuDbIndex(osuDbPath);
  if (!dbMap) {
    return null;
  }

  const entry = dbMap.get(targetMd5);
  if (!entry) {
    return null;
  }

  const candidate = path.resolve(songsRoot, entry.folderName, entry.osuFileName);
  const rel = path.relative(songsRoot, candidate);
  if (path.isAbsolute(rel) || rel === ".." || rel.startsWith(`..${path.sep}`)) {
    return null;
  }

  try {
    const info = await stat(candidate);
    return info.isFile() ? candidate : null;
  } catch {
    return null;
  }
}

export function clearOsuDbCache(): void {
  osuDbCache.clear();
}
