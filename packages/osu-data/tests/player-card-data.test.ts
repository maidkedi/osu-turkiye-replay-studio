import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  extractPlayerCardData,
  fillMonthlyPlaycounts,
  parseBeatmapAudioTiming,
  resolvePlayerProfile
} from "../src/index.js";

// Gerçek osu! API'sine istek atılmaz: cevaplar elle yazılmış taklitlerdir.
const SAMPLE_USER = {
  id: 4242,
  username: "kart_oyuncu",
  country_code: "TR",
  avatar_url: "https://a.ppy.sh/4242",
  statistics: {
    pp: 8123.45,
    global_rank: 1500,
    country_rank: 12,
    play_time: 3600 * 1234 + 1799,
    play_count: 98765
  },
  badges: [
    { description: "Turnuva 1", image_url: "https://assets.ppy.sh/badge1.png", "image@2x_url": "https://assets.ppy.sh/badge1@2x.png" },
    { description: "Turnuva 2", image_url: "https://assets.ppy.sh/badge2.png" }
  ],
  monthly_playcounts: [
    { start_date: "2025-10-01", count: 50 },
    { start_date: "2026-01-01", count: 7 }
  ]
};

describe("fillMonthlyPlaycounts", () => {
  it("fills missing months with 0 up to the current month", () => {
    const months = fillMonthlyPlaycounts(SAMPLE_USER.monthly_playcounts, new Date("2026-03-15T00:00:00Z"));
    expect(months).toEqual([
      { month: "2025-10", count: 50 },
      { month: "2025-11", count: 0 },
      { month: "2025-12", count: 0 },
      { month: "2026-01", count: 7 },
      { month: "2026-02", count: 0 },
      { month: "2026-03", count: 0 }
    ]);
  });

  it("returns an empty list for missing or malformed input", () => {
    expect(fillMonthlyPlaycounts(undefined)).toEqual([]);
    expect(fillMonthlyPlaycounts([{ start_date: "bozuk", count: 3 }])).toEqual([]);
  });
});

describe("extractPlayerCardData", () => {
  it("maps API statistics, badges and play time (seconds -> hours)", () => {
    const res = extractPlayerCardData(SAMPLE_USER, "osu", new Date("2026-01-10T00:00:00Z"));
    expect(res).not.toBeNull();
    expect(res!.data.pp).toBeCloseTo(8123.45);
    expect(res!.data.playTimeHours).toBe(1234);
    expect(res!.data.playCount).toBe(98765);
    expect(res!.data.badges.map((b) => b.description)).toEqual(["Turnuva 1", "Turnuva 2"]);
    // @2x varsa o tercih edilir
    expect(res!.badgeUrls).toEqual(["https://assets.ppy.sh/badge1@2x.png", "https://assets.ppy.sh/badge2.png"]);
    expect(res!.data.monthlyPlaycounts.at(-1)).toEqual({ month: "2026-01", count: 7 });
  });

  it("returns null without statistics", () => {
    expect(extractPlayerCardData({ id: 1, username: "x" })).toBeNull();
  });
});

describe("resolvePlayerProfile card data", () => {
  let cacheDir: string;
  beforeAll(async () => {
    cacheDir = await mkdtemp(path.join(os.tmpdir(), "osu-card-data-"));
  });
  afterAll(async () => {
    await rm(cacheDir, { recursive: true, force: true });
  });

  it("attaches card data and caches badge images from the same profile response", async () => {
    const requested: string[] = [];
    const mockFetch = async (input: string | URL): Promise<Response> => {
      const url = String(input);
      requested.push(url);
      if (url.includes("/oauth/token")) {
        return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
      }
      if (url.includes("/api/v2/users/")) {
        return new Response(JSON.stringify(SAMPLE_USER), { status: 200 });
      }
      if (url.includes("badge1@2x")) return new Response(Buffer.from("PNG1"), { status: 200 });
      if (url.includes("badge2")) return new Response("yok", { status: 404 });
      return new Response(Buffer.from("AVATAR"), { status: 200 });
    };

    const player = await resolvePlayerProfile("kart_oyuncu", {
      clientId: "1",
      clientSecret: "s",
      cacheDir,
      fetchFn: mockFetch as unknown as typeof fetch
    });

    expect(player.card).toBeDefined();
    expect(player.card!.playCount).toBe(98765);
    const [b1, b2] = player.card!.badges;
    expect(b1.imagePath).not.toBeNull();
    expect(await readFile(b1.imagePath!, "utf8")).toBe("PNG1");
    expect(b2.imagePath).toBeNull();
    // Profil için tek bir API isteği
    expect(requested.filter((u) => u.includes("/api/v2/users/")).length).toBe(1);
  });
});

describe("parseBeatmapAudioTiming", () => {
  it("reads AudioFilename and the earliest hit object time", () => {
    const content = [
      "osu file format v14",
      "",
      "[General]",
      "AudioFilename: audio.mp3",
      "AudioLeadIn: 0",
      "",
      "[HitObjects]",
      "256,192,1500,1,0,0:0:0:0:",
      "100,100,1200,5,0,0:0:0:0:",
      "300,200,2000,1,0,0:0:0:0:"
    ].join("\r\n");
    const res = parseBeatmapAudioTiming(content, path.join("C:", "Songs", "set"));
    expect(res.audioPath).toBe(path.join("C:", "Songs", "set", "audio.mp3"));
    expect(res.firstObjectMs).toBe(1200);
  });

  it("returns nulls when sections are missing", () => {
    expect(parseBeatmapAudioTiming("[Metadata]\nTitle:x", "/x")).toEqual({ audioPath: null, firstObjectMs: null });
  });
});
