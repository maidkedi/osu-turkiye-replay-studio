import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildRenderContextWithMeta,
  clearOsuDbCache,
  DEFAULT_BEATMAP_MIRRORS,
  downloadBeatmapByMd5FromMirror,
  findBeatmapByMd5Local,
  parseOsuDbBuffer,
  resolveBeatmapFromOsuDb,
  resolvePlayerProfile,
  serializeOsrBuffer
} from "../src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix = "osu-locator-test-"): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function encodeOsuStr(value: string): Buffer {
  if (value.length === 0) {
    return Buffer.from([0x00]);
  }
  const bytes = Buffer.from(value, "utf8");
  const lenBytes: number[] = [];
  let rem = bytes.length;
  do {
    let b = rem & 0x7f;
    rem >>>= 7;
    if (rem > 0) b |= 0x80;
    lenBytes.push(b);
  } while (rem > 0);
  return Buffer.concat([Buffer.from([0x0b]), Buffer.from(lenBytes), bytes]);
}

function buildSyntheticOsuDb(options: {
  version: number;
  floatStars: boolean;
  md5: string;
  folderName: string;
  osuFileName: string;
  beatmapSetId?: number;
}): Buffer {
  const parts: Buffer[] = [];
  const pushI32 = (v: number): void => {
    const b = Buffer.alloc(4);
    b.writeInt32LE(v, 0);
    parts.push(b);
  };
  const pushI64 = (v: bigint): void => {
    const b = Buffer.alloc(8);
    b.writeBigInt64LE(v, 0);
    parts.push(b);
  };
  const pushStarDict = (val: number): void => {
    pushI32(1);
    parts.push(Buffer.from([0x08]));
    pushI32(0); // NoMod
    if (options.floatStars) {
      const b = Buffer.alloc(5);
      b.writeUInt8(0x0c, 0);
      b.writeFloatLE(val, 1);
      parts.push(b);
    } else {
      const b = Buffer.alloc(9);
      b.writeUInt8(0x0d, 0);
      b.writeDoubleLE(val, 1);
      parts.push(b);
    }
  };

  pushI32(options.version);
  pushI32(1); // folderCount
  parts.push(Buffer.from([1])); // accountUnlocked
  pushI64(0n); // dateAccountUnlocked
  parts.push(encodeOsuStr("tester")); // playerName
  pushI32(1); // numBeatmaps

  // 7 strings: artist, artistU, title, titleU, creator, diff, audio
  for (let i = 0; i < 7; i += 1) {
    parts.push(encodeOsuStr(`s${i}`));
  }
  parts.push(encodeOsuStr(options.md5));
  parts.push(encodeOsuStr(options.osuFileName));
  parts.push(Buffer.alloc(1 + 2 + 2 + 2 + 8)); // status, circles, sliders, spinners, lastMod
  parts.push(Buffer.alloc(16)); // AR, CS, HP, OD floats
  parts.push(Buffer.alloc(8)); // sliderVelocity double
  pushStarDict(5.5);
  pushStarDict(0);
  pushStarDict(0);
  pushStarDict(0);
  parts.push(Buffer.alloc(12)); // drain, total, preview
  pushI32(0); // timingPoints count
  pushI32(12345); // beatmapId
  pushI32(options.beatmapSetId ?? 67890); // beatmapSetId
  parts.push(Buffer.alloc(4 + 4 + 2 + 4 + 1)); // threadId, 4 grades, localOffset, stackLeniency, mode
  parts.push(encodeOsuStr("")); // source
  parts.push(encodeOsuStr("")); // tags
  parts.push(Buffer.alloc(2)); // onlineOffset
  parts.push(encodeOsuStr("")); // font
  parts.push(Buffer.alloc(1 + 8 + 1)); // unplayed, lastPlayed, isOsz2
  parts.push(encodeOsuStr(options.folderName));
  parts.push(Buffer.alloc(8 + 5 + 4 + 1)); // lastChecked, 5 bools, lastMod2, scrollSpeed
  pushI32(4); // trailing userPermissions

  return Buffer.concat(parts);
}

afterEach(async () => {
  clearOsuDbCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe("osu!.db reader and resilient beatmap locator", () => {
  it("parses both 2025+ float star ratings and legacy double star ratings from osu!.db", async () => {
    const osuRoot = await makeTempDir();
    const songsDir = path.join(osuRoot, "Songs");
    const folderName = "67890 Artist - Title";
    const osuFileName = "map.osu";
    const mapDir = path.join(songsDir, folderName);
    await fs.mkdir(mapDir, { recursive: true });
    const osuFilePath = path.join(mapDir, osuFileName);
    await fs.writeFile(osuFilePath, "[General]\nMode: 0\n", "utf8");

    const md5 = "deadbeefdeadbeefdeadbeefdeadbeef";
    const db2026 = buildSyntheticOsuDb({
      version: 20261217,
      floatStars: true,
      md5,
      folderName,
      osuFileName
    });
    const parsed2026 = parseOsuDbBuffer(db2026);
    expect(parsed2026.get(md5)).toEqual({
      folderName,
      osuFileName,
      beatmapSetId: 67890
    });

    const dbLegacy = buildSyntheticOsuDb({
      version: 20240101,
      floatStars: false,
      md5,
      folderName,
      osuFileName
    });
    const parsedLegacy = parseOsuDbBuffer(dbLegacy);
    expect(parsedLegacy.get(md5)).toEqual({
      folderName,
      osuFileName,
      beatmapSetId: 67890
    });

    await fs.writeFile(path.join(osuRoot, "osu!.db"), db2026);
    const resolved = await resolveBeatmapFromOsuDb(md5.toUpperCase(), songsDir);
    expect(resolved).toBe(osuFilePath);
  });

  it("reports warning and returns null immediately when osuSongsDir does not exist", async () => {
    const tmp = await makeTempDir();
    const missingSongs = path.join(tmp, "does-not-exist-songs");
    const warnings: string[] = [];

    const result = await findBeatmapByMd5Local("0123456789abcdef0123456789abcdef", {
      osuSongsDir: missingSongs,
      cacheDir: path.join(tmp, "cache"),
      onWarning: (w) => warnings.push(w)
    });

    expect(result).toBeNull();
    expect(warnings.some((w) => w.includes("Songs klasörü bulunamadı"))).toBe(true);
  });

  it("falls back to custom JSON index path and parallel scan when osu!.db is absent", async () => {
    const tmp = await makeTempDir();
    const songsDir = path.join(tmp, "Songs");
    const customIndexPath = path.join(tmp, "workspace", "beatmap-index.json");
    const mapDir = path.join(songsDir, "12345 Test");
    await fs.mkdir(mapDir, { recursive: true });

    const osuContent = "[General]\nMode: 0\n[Metadata]\nTitle:Fast\n";
    const osuPath = path.join(mapDir, "fast.osu");
    await fs.writeFile(osuPath, osuContent, "utf8");
    const md5 = crypto.createHash("md5").update(osuContent).digest("hex");

    const found = await findBeatmapByMd5Local(md5, {
      osuSongsDir: songsDir,
      cacheDir: path.join(tmp, "cache"),
      indexFilePath: customIndexPath,
      concurrency: 8
    });

    expect(found).toBe(osuPath);
    const rawIdx = JSON.parse(await fs.readFile(customIndexPath, "utf8")) as {
      md5ToPath: Record<string, string>;
    };
    expect(rawIdx.md5ToPath[md5]).toBe(osuPath);
  });

  it("fails over across mirrors and exits cleanly on timeout without hanging", async () => {
    const tmp = await makeTempDir();
    const songsDir = path.join(tmp, "Songs");
    await fs.mkdir(songsDir, { recursive: true });

    const osuContent = "[General]\nMode: 0\n[Metadata]\nTitle:MirrorMap\n";
    const targetMd5 = crypto.createHash("md5").update(osuContent).digest("hex");
    const zip = new AdmZip();
    zip.addFile("map.osu", Buffer.from(osuContent, "utf8"));
    const oszBytes = zip.toBuffer();

    const warnings: string[] = [];
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.includes("/api/v2/md5/")) {
        return new Response(JSON.stringify({ BeatmapSetID: 55555 }), { status: 200 });
      }
      if (urlStr.includes("catboy.best/d/55555")) {
        // Simulate a hung mirror that aborts when AbortSignal fires.
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "TimeoutError";
            reject(err);
          });
        });
      }
      return new Response(oszBytes, {
        status: 200,
        headers: { "content-length": String(oszBytes.byteLength) }
      });
    });

    const result = await downloadBeatmapByMd5FromMirror(targetMd5, {
      osuSongsDir: songsDir,
      cacheDir: path.join(tmp, "cache"),
      mirrors: ["https://catboy.best/d", "https://api.nerinyan.moe/d"],
      metadataTimeoutMs: 500,
      downloadTimeoutMs: 600,
      fetchFn: mockFetch as unknown as typeof fetch,
      onWarning: (w) => warnings.push(w)
    });

    expect(result).not.toBeNull();
    expect(result!.endsWith("map.osu")).toBe(true);
    expect(warnings.some((w) => w.includes("zaman aşımı"))).toBe(true);
  });

  it("returns beatmapFound: false and emits progress stages cleanly for random missing MD5", async () => {
    const tmp = await makeTempDir();
    const songsDir = path.join(tmp, "Songs");
    await fs.mkdir(songsDir, { recursive: true });

    const osrPath = path.join(tmp, "missing.osr");
    await fs.writeFile(
      osrPath,
      serializeOsrBuffer({
        gameMode: 0,
        gameVersion: 20240101,
        beatmapMd5: "ffffffffffffffffffffffffffffffff",
        playerName: "GhostPlayer",
        n300: 100,
        n100: 5,
        n50: 0,
        nMiss: 2,
        maxCombo: 90,
        totalScore: 500_000,
        modsBitmask: 0
      })
    );

    const stages: string[] = [];
    const hungFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("Aborted");
          err.name = "TimeoutError";
          reject(err);
        });
      });
    });

    const started = Date.now();
    const result = await buildRenderContextWithMeta({
      replayPath: osrPath,
      settings: {
        osuSongsDir: songsDir,
        cacheDir: path.join(tmp, "cache"),
        beatmapMirrors: ["https://catboy.best/d"],
        osuApi: { clientId: null, clientSecret: null }
      },
      metadataTimeoutMs: 500,
      downloadTimeoutMs: 500,
      apiTimeoutMs: 500,
      allowMissingBeatmap: true,
      fetchFn: hungFetch as unknown as typeof fetch,
      onProgress: (stage) => stages.push(stage)
    });
    const elapsed = Date.now() - started;

    expect(result.beatmapFound).toBe(false);
    expect(result.resolvedOsuPath).toBeNull();
    expect(result.context.player.username).toBe("GhostPlayer");
    expect(result.context.score.n300).toBe(100);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(stages).toContain("parsing_osr");
    expect(stages).toContain("scanning_local");
    expect(stages).toContain("downloading_mirror");
    expect(stages).toContain("fetching_api");
    expect(elapsed).toBeLessThan(5_000);
  });

  it("times out hung osu! API calls cleanly and falls back to offline player", async () => {
    const tmp = await makeTempDir();
    const hungFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("Aborted");
          err.name = "TimeoutError";
          reject(err);
        });
      });
    });

    const started = Date.now();
    const player = await resolvePlayerProfile("TimeoutUser", {
      clientId: "cid",
      clientSecret: "csec",
      cacheDir: path.join(tmp, "cache"),
      timeoutMs: 500,
      fetchFn: hungFetch as unknown as typeof fetch
    });
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(player.username).toBe("TimeoutUser");
    expect(player.userId).toBeNull();
  });

  it("includes osu.direct & beatconnect.io by default and rejects non-ZIP HTTP 200 responses", async () => {
    expect(DEFAULT_BEATMAP_MIRRORS).toContain("https://osu.direct/api/d");
    expect(DEFAULT_BEATMAP_MIRRORS).toContain("https://beatconnect.io/b");

    const tmp = await makeTempDir();
    const songsDir = path.join(tmp, "Songs");
    await fs.mkdir(songsDir, { recursive: true });

    const osuContent = "[General]\nMode: 0\n[Metadata]\nTitle:ZipGuard\n";
    const targetMd5 = crypto.createHash("md5").update(osuContent).digest("hex");
    const zip = new AdmZip();
    zip.addFile("guard.osu", Buffer.from(osuContent, "utf8"));
    const oszBytes = zip.toBuffer();

    const warnings: string[] = [];
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes("osu.direct/api/v2/md5/")) {
        return new Response(JSON.stringify({ beatmapset_id: 2549131 }), { status: 200 });
      }
      if (s.includes("osu.direct/api/d/2549131")) {
        // Fake HTML error page with status 200 must be skipped safely.
        return new Response("<html>403 Forbidden</html>", { status: 200 });
      }
      return new Response(oszBytes, {
        status: 200,
        headers: { "content-length": String(oszBytes.byteLength) }
      });
    });

    const found = await downloadBeatmapByMd5FromMirror(targetMd5, {
      osuSongsDir: songsDir,
      cacheDir: path.join(tmp, "cache"),
      mirrors: ["https://osu.direct/api/d", "https://beatconnect.io/b"],
      fetchFn: mockFetch as unknown as typeof fetch,
      onWarning: (w) => warnings.push(w)
    });

    expect(found).not.toBeNull();
    expect(found!.endsWith("guard.osu")).toBe(true);
    expect(warnings.some((w) => w.includes("geçersiz arşiv"))).toBe(true);
  });
});
