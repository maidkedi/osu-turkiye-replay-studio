import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import AdmZip from "adm-zip";

import { RenderContextSchema } from "@osu-render/contracts";

import {
  decodeModsBitmask,
  encodeModsBitmask,
  calculateStandardAccuracy,
  calculateStandardGrade,
  parseOsrBuffer,
  serializeOsrBuffer,
  parseOsuContent,
  parseOsuFile,
  calculatePpAndStars,
  findBeatmapByMd5Local,
  locateOrDownloadBeatmap,
  resolvePlayerProfile,
  buildRenderContext
} from "../src/index.js";

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const tempDirs: string[] = [];

async function makeTempDir(prefix = "osu-data-test-"): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function jsonResponse(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => payload,
    text: async () => JSON.stringify(payload),
    arrayBuffer: async () => Buffer.from(JSON.stringify(payload)).buffer.slice(
      0,
      Buffer.byteLength(JSON.stringify(payload))
    )
  } as unknown as Response;
}

function binaryResponse(buffer: Buffer): Response {
  const ab = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "application/zip" }),
    json: async () => { throw new Error("not json"); },
    text: async () => buffer.toString("utf8"),
    arrayBuffer: async () => ab
  } as unknown as Response;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

/* ------------------------------------------------------------------ */
/* 1. decodeModsBitmask / encodeModsBitmask                            */
/* ------------------------------------------------------------------ */

describe("decodeModsBitmask / encodeModsBitmask", () => {
  it("decodes EZ|HD|DT (74)", () => {
    expect(decodeModsBitmask(74)).toEqual(["EZ", "HD", "DT"]);
    expect(encodeModsBitmask(["EZ", "HD", "DT"])).toBe(74);
  });

  it("decodes NC|DT (576) — only returns NC", () => {
    const mods = decodeModsBitmask(576);
    expect(mods).toContain("NC");
    expect(mods).not.toContain("DT");
  });

  it("decodes PF|SD (16416) — only returns PF", () => {
    const mods = decodeModsBitmask(16416);
    expect(mods).toContain("PF");
    expect(mods).not.toContain("SD");
  });

  it("decodes HT (256)", () => {
    expect(decodeModsBitmask(256)).toEqual(["HT"]);
  });

  it("decodes V2 (536870912)", () => {
    expect(decodeModsBitmask(536870912)).toEqual(["V2"]);
  });

  it("decodes 0 as empty array", () => {
    expect(decodeModsBitmask(0)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* 2. calculateStandardAccuracy / calculateStandardGrade               */
/* ------------------------------------------------------------------ */

describe("calculateStandardAccuracy / calculateStandardGrade", () => {
  it("100% + HD -> SSH, 100% without mods -> SS", () => {
    const acc = calculateStandardAccuracy({ n300: 100, n100: 0, n50: 0, nMiss: 0 });
    expect(acc).toBe(100);
    expect(calculateStandardGrade({ n300: 100, n100: 0, n50: 0, nMiss: 0, mods: ["HD"] })).toBe("SSH");
    expect(calculateStandardGrade({ n300: 100, n100: 0, n50: 0, nMiss: 0, mods: [] })).toBe("SS");
  });

  it("~98.7% + HD -> SH, without HD -> S", () => {
    const base = { n300: 95, n100: 5, n50: 0, nMiss: 0 };
    expect(calculateStandardGrade({ ...base, mods: ["HD"] })).toBe("SH");
    expect(calculateStandardGrade({ ...base, mods: [] })).toBe("S");
  });

  it("~97.8% with 1 miss -> A", () => {
    expect(calculateStandardGrade({ n300: 95, n100: 4, n50: 0, nMiss: 1, mods: [] })).toBe("A");
  });

  it("85x300 + 15x100 -> A", () => {
    expect(calculateStandardGrade({ n300: 85, n100: 15, n50: 0, nMiss: 0, mods: [] })).toBe("A");
  });

  it("85x300 + 14x100 + 1 miss -> B", () => {
    expect(calculateStandardGrade({ n300: 85, n100: 14, n50: 0, nMiss: 1, mods: [] })).toBe("B");
  });

  it("65x300 + 35x50 -> C", () => {
    expect(calculateStandardGrade({ n300: 65, n100: 0, n50: 35, nMiss: 0, mods: [] })).toBe("C");
  });

  it("50x300 + 50 miss -> D", () => {
    expect(calculateStandardGrade({ n300: 50, n100: 0, n50: 0, nMiss: 50, mods: [] })).toBe("D");
  });
});

/* ------------------------------------------------------------------ */
/* 3. serializeOsrBuffer / parseOsrBuffer roundtrip                    */
/* ------------------------------------------------------------------ */

describe("serializeOsrBuffer / parseOsrBuffer", () => {
  it("roundtrips a binary .osr replay", () => {
    const original = {
      gameMode: 0,
      gameVersion: 20230101,
      beatmapMd5: "0123456789abcdef0123456789abcdef",
      playerName: "mostiza",
      replayMd5: "",
      n300: 500,
      n100: 10,
      n50: 2,
      nGeki: 0,
      nKatu: 0,
      nMiss: 1,
      totalScore: 9500000,
      maxCombo: 420,
      perfect: false,
      modsBitmask: 74,
      mods: ["EZ", "HD", "DT"],
      timestamp: "2026-12-17T20:00:00.000Z",
      onlineScoreId: "9876543210",
      compressedData: Buffer.from([1, 2, 3, 4])
    };

    const buf = serializeOsrBuffer(original);
    expect(Buffer.isBuffer(buf)).toBe(true);

    const parsed = parseOsrBuffer(buf);
    expect(parsed.playerName).toBe("mostiza");
    expect(parsed.beatmapMd5).toBe("0123456789abcdef0123456789abcdef");
    expect(parsed.n300).toBe(500);
    expect(parsed.n100).toBe(10);
    expect(parsed.n50).toBe(2);
    expect(parsed.nMiss).toBe(1);
    expect(parsed.maxCombo).toBe(420);
    expect(parsed.totalScore).toBe(9500000);
    expect(parsed.modsBitmask).toBe(74);
    expect(parsed.onlineScoreId).toBe("9876543210");
  });
});

/* ------------------------------------------------------------------ */
/* 4. parseOsuContent / calculatePpAndStars                            */
/* ------------------------------------------------------------------ */

describe("parseOsuContent / calculatePpAndStars", () => {
  let tmpDir: string;
  let osuPath: string;
  let osuBuffer: Buffer;

  beforeAll(async () => {
    tmpDir = await makeTempDir();
    const bgPath = path.join(tmpDir, "bg.png");
    await fs.writeFile(bgPath, PNG_BYTES);

    const hitObjects = Array.from({ length: 20 }, (_, i) => {
      const x = 100 + (i % 5) * 80;
      const y = 100 + Math.floor(i / 5) * 80;
      return `${x},${y},${1000 + i * 135},1,0,0:0:0:0:`;
    }).join("\n");

    const content = [
      "osu file format v14",
      "",
      "[General]",
      "AudioFilename: audio.mp3",
      "Mode: 0",
      "",
      "[Metadata]",
      "Title:FREEDOM DiVE",
      "Artist:Xi",
      "Creator:Nakagawa-Kanon",
      "Version:FOUR DIMENSIONS",
      "BeatmapID:129891",
      "BeatmapSetID:39804",
      "",
      "[Difficulty]",
      "HPDrainRate:6",
      "CircleSize:4",
      "OverallDifficulty:9",
      "ApproachRate:9",
      "SliderMultiplier:1.4",
      "SliderTickRate:1",
      "",
      "[Events]",
      `0,0,"bg.png",0,0`,
      "",
      "[TimingPoints]",
      "0,270,4,2,1,60,1,0",
      "",
      "[HitObjects]",
      hitObjects,
      ""
    ].join("\n");

    osuBuffer = Buffer.from(content, "utf8");
    osuPath = path.join(tmpDir, "test.osu");
    await fs.writeFile(osuPath, osuBuffer);
  });

  it("parseOsuFile extracts metadata and resolves backgroundPath", async () => {
    const meta = await parseOsuFile(osuPath);
    expect(meta.artist).toBe("Xi");
    expect(meta.title).toBe("FREEDOM DiVE");
    expect(meta.version).toBe("FOUR DIMENSIONS");
    expect(meta.creator).toBe("Nakagawa-Kanon");
    expect(meta.beatmapId).toBe(129891);
    expect(meta.beatmapSetId).toBe(39804);
    expect(meta.backgroundPath).toContain("bg.png");
  });

  it("calculatePpAndStars returns positive starRating and pp; DT > no-mod", () => {
    const noMod = calculatePpAndStars({
      osuContent: osuBuffer,
      modsBitmask: 0,
      maxCombo: 20,
      n300: 20, n100: 0, n50: 0, nMiss: 0,
      nGeki: 0, nKatu: 0,
      lazer: false
    });
    expect(noMod.starRating).toBeGreaterThan(0);
    expect(noMod.pp).toBeGreaterThan(0);

    const dt = calculatePpAndStars({
      osuContent: osuBuffer,
      modsBitmask: 64,
      maxCombo: 20,
      n300: 20, n100: 0, n50: 0, nMiss: 0,
      nGeki: 0, nKatu: 0,
      lazer: false
    });
    expect(dt.starRating).toBeGreaterThan(noMod.starRating);
    expect(dt.pp).toBeGreaterThan(noMod.pp);
  });
});

/* ------------------------------------------------------------------ */
/* 5. findBeatmapByMd5Local / locateOrDownloadBeatmap                  */
/* ------------------------------------------------------------------ */

describe("findBeatmapByMd5Local / locateOrDownloadBeatmap", () => {
  it("finds beatmap locally and creates index file", async () => {
    const tmpDir = await makeTempDir();
    const songsDir = path.join(tmpDir, "songs");
    const cacheDir = path.join(tmpDir, "cache");
    await fs.mkdir(songsDir, { recursive: true });
    await fs.mkdir(cacheDir, { recursive: true });

    const osuContent = [
      "[General]", "Mode: 0", "Version: 14", "BeatmapID: 123", "BeatmapSetID: 456",
      "[Metadata]", "Title:Test", "Artist:Tester", "Creator:TC", "Version:Easy",
      "[Difficulty]", "HPDrainRate:5", "CircleSize:4", "OverallDifficulty:7",
      "ApproachRate:7", "SliderMultiplier:1.4", "SliderTickRate:1",
      "[TimingPoints]", "0,500,4,2,1,60,1,0",
      "[HitObjects]", "256,192,1000,0,0"
    ].join("\n");

    const osuPath = path.join(songsDir, "123 beatmap.osu");
    await fs.writeFile(osuPath, osuContent, "utf8");
    const md5 = crypto.createHash("md5").update(await fs.readFile(osuPath)).digest("hex");

    const found = await findBeatmapByMd5Local(md5, { osuSongsDir: songsDir, cacheDir });
    expect(found).toBe(osuPath);

    const indexPath = path.join(cacheDir, "beatmap-md5-index.json");
    const indexExists = await fs.access(indexPath).then(() => true).catch(() => false);
    expect(indexExists).toBe(true);
  });

  it("locateOrDownloadBeatmap downloads from mirror when not found locally", async () => {
    const tmpDir = await makeTempDir();
    const songsDir = path.join(tmpDir, "songs");
    const cacheDir = path.join(tmpDir, "cache");
    await fs.mkdir(songsDir, { recursive: true });
    await fs.mkdir(cacheDir, { recursive: true });

    const osuContent = [
      "[General]", "Mode: 0", "Version: 14", "BeatmapID: 789", "BeatmapSetID: 77777",
      "[Metadata]", "Title:Downloaded", "Artist:Mirror", "Creator:MC", "Version:Normal",
      "[Difficulty]", "HPDrainRate:5", "CircleSize:4", "OverallDifficulty:7",
      "ApproachRate:7", "SliderMultiplier:1.4", "SliderTickRate:1",
      "[TimingPoints]", "0,500,4,2,1,60,1,0",
      "[HitObjects]", "256,192,1000,0,0"
    ].join("\n");

    const zip = new AdmZip();
    zip.addFile("789 Downloaded (Mirror) [Normal].osu", Buffer.from(osuContent, "utf8"));
    const oszBuffer = zip.toBuffer();

    const targetMd5 = crypto.createHash("md5").update(Buffer.from(osuContent, "utf8")).digest("hex");

    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const urlStr = typeof url === "string" ? url : url instanceof URL ? url.toString() : (url as Request).url;
      if (urlStr.includes("/md5/")) {
        return jsonResponse({ BeatmapSetID: 77777 });
      }
      return binaryResponse(oszBuffer);
    });

    const result = await locateOrDownloadBeatmap(targetMd5, {
      osuSongsDir: songsDir,
      cacheDir,
      mirrors: ["https://mirror.example.com/d"],
      beatmapSetIdHint: null,
      fetchFn: mockFetch as unknown as typeof fetch
    });

    expect(result).not.toBeNull();
    expect(result!.length).toBeGreaterThan(0);
  });
});

/* ------------------------------------------------------------------ */
/* 6. resolvePlayerProfile / buildRenderContext                        */
/* ------------------------------------------------------------------ */

describe("resolvePlayerProfile / buildRenderContext", () => {
  it("no-credentials fallback returns userId null, countryCode XX, username from key", async () => {
    const profile = await resolvePlayerProfile("mostiza", {
      clientId: null,
      clientSecret: null,
      cacheDir: path.join(os.tmpdir(), "osu-fallback-cache"),
      fetchFn: undefined,
      fallback: {}
    });

    expect(profile.userId).toBeNull();
    expect(profile.countryCode).toBe("XX");
    expect(profile.username).toBe("mostiza");
  });

  it("mocked fetch with credentials returns full profile", async () => {
    const tmpDir = await makeTempDir();

    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const urlStr = typeof url === "string" ? url : url instanceof URL ? url.toString() : (url as Request).url;

      if (urlStr.includes("token") || urlStr.includes("oauth")) {
        return jsonResponse({ access_token: "fake-token", expires_in: 86400 });
      }
      if (urlStr.includes("/avatar/")) {
        return binaryResponse(PNG_BYTES);
      }
      if (urlStr.includes("users")) {
        return jsonResponse({
          id: 42,
          username: "mostiza",
          country_code: "TR",
          statistics: { global_rank: 28232, country_rank: 243 },
          avatar_url: "https://a.ppy.sh/42"
        });
      }
      return jsonResponse({});
    });

    const profile = await resolvePlayerProfile("mostiza", {
      clientId: "client123",
      clientSecret: "secret456",
      cacheDir: tmpDir,
      fetchFn: mockFetch as unknown as typeof fetch,
      fallback: {}
    });

    expect(profile.userId).toBe(42);
    expect(profile.username).toBe("mostiza");
    expect(profile.countryCode).toBe("TR");
    expect(profile.globalRank).toBe(28232);
    expect(profile.countryRank).toBe(243);
  });

  it("buildRenderContext returns valid RenderContext", async () => {
    const tmpDir = await makeTempDir();
    const songsDir = path.join(tmpDir, "songs");
    const cacheDir = path.join(tmpDir, "cache");
    await fs.mkdir(songsDir, { recursive: true });
    await fs.mkdir(cacheDir, { recursive: true });

    const osuContent = [
      "[General]", "Mode: 0", "Version: 14", "BeatmapID: 123", "BeatmapSetID: 456",
      "[Metadata]", "Title:Test", "Artist:Tester", "Creator:TC", "Version:Easy",
      "[Difficulty]", "HPDrainRate:5", "CircleSize:4", "OverallDifficulty:7",
      "ApproachRate:7", "SliderMultiplier:1.4", "SliderTickRate:1",
      "[TimingPoints]", "0,500,4,2,1,60,1,0",
      "[HitObjects]", "256,192,1000,0,0"
    ].join("\n");

    const osuPath = path.join(songsDir, "123.osu");
    await fs.writeFile(osuPath, osuContent, "utf8");

    const replayBuf = serializeOsrBuffer({
      gameMode: 0,
      gameVersion: 20230101,
      beatmapMd5: crypto.createHash("md5").update(Buffer.from(osuContent)).digest("hex"),
      playerName: "mostiza",
      replayMd5: "",
      n300: 100, n100: 5, n50: 2, nGeki: 0, nKatu: 0, nMiss: 0,
      totalScore: 5000000, maxCombo: 107, perfect: false,
      modsBitmask: 0,
      timestamp: "2026-01-01T00:00:00.000Z",
      onlineScoreId: "1111111",
      compressedData: Buffer.from([0])
    });

    const replayPath = path.join(tmpDir, "test.osr");
    await fs.writeFile(replayPath, replayBuf);

    const ctx = await buildRenderContext({
      replayPath,
      settings: {
        osuSongsDir: songsDir,
        cacheDir,
        beatmapMirrors: [],
        osuApi: { clientId: null, clientSecret: null }
      },
      osuFilePath: osuPath
    });

    const validated = RenderContextSchema.parse(ctx);
    expect(validated.player.username).toBe("mostiza");
    expect(validated.beatmap.title).toBe("Test");
    expect(validated.score.n300).toBe(100);
    expect(validated.score.grade).toBeDefined();
  });
});

const PNG_BYTES = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4" +
    "890000000a49444154789c63000100000500019d" +
    "0000000049454e44ae426082",
  "hex"
);
