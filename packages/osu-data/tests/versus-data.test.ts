import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "vitest";
import {
  computeModdedBeatmapStats,
  formatReplayDateDDMMYYYY,
  parseOsuContent,
  resolvePlayerProfile
} from "../src/index.js";

const SAMPLE_OSU = `osu file format v14

[Metadata]
Title:Worst Regret (Sped Up Ver.)
Artist:youman feat. GUMI
Creator:Mapper
Version:My Ending
BeatmapID:123456
BeatmapSetID:654321

[Difficulty]
HPDrainRate:5
CircleSize:4.5
OverallDifficulty:8
ApproachRate:8.5

[Events]
0,0,"bg.jpg",0,0

[TimingPoints]
0,420.560747663551,4,2,0,100,1,0
10000,-50,4,2,0,100,0,0
`;

describe("versus data helpers", () => {
  it("parses Difficulty and dominant BPM from .osu content", async () => {
    const meta = await parseOsuContent(SAMPLE_OSU, "C:/maps/test.osu");
    assert.equal(meta.hp, 5);
    assert.equal(meta.cs, 4.5);
    assert.equal(meta.od, 8);
    assert.equal(meta.ar, 8.5);
    assert.ok(Math.abs(meta.bpm - 142.7) < 0.2, `Expected ~142.7 BPM, got ${meta.bpm}`);
  });

  it("computes modded beatmap stats for NM, HR, DT, and EZ", () => {
    const base = { bpm: 140, cs: 4, ar: 8, od: 8, hp: 5 };
    const nm = computeModdedBeatmapStats(base, 0);
    assert.equal(nm.bpm, 140);
    assert.equal(nm.cs, 4);
    assert.equal(nm.clockRate, 1);

    const hr = computeModdedBeatmapStats(base, 1 << 4);
    assert.equal(hr.cs, 5.2);
    assert.equal(hr.ar, 10);
    assert.equal(hr.od, 10);
    assert.equal(hr.hp, 7);

    const dt = computeModdedBeatmapStats(base, 1 << 6);
    assert.equal(dt.bpm, 210);
    assert.equal(dt.clockRate, 1.5);
    assert.ok(dt.ar > 9.5);
    assert.ok(dt.od > 9.5);

    const ez = computeModdedBeatmapStats(base, 1 << 1);
    assert.equal(ez.cs, 2);
    assert.equal(ez.ar, 4);
    assert.equal(ez.od, 4);
    assert.equal(ez.hp, 2.5);
  });

  it("formats replay ISO timestamp as DD/MM/YYYY", () => {
    assert.equal(formatReplayDateDDMMYYYY("2025-11-25T14:30:00.000Z"), "25/11/2025");
    assert.equal(formatReplayDateDDMMYYYY("invalid"), "");
    assert.equal(formatReplayDateDDMMYYYY(null), "");
  });

  it("extracts valid playstyle inputs from osu! API v2 user response", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "osu-playstyle-test-"));
    try {
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.includes("/oauth/token")) {
          return new Response(
            JSON.stringify({ access_token: "tok", expires_in: 3600 }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("/api/v2/users/")) {
          return new Response(
            JSON.stringify({
              id: 42,
              username: "maidkedi",
              country_code: "TR",
              playstyle: ["tablet", "keyboard", "unknown_device", "tablet"],
              statistics: { global_rank: 820, country_rank: 6 }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("", { status: 404 });
      };

      const player = await resolvePlayerProfile("maidkedi", {
        clientId: "123",
        clientSecret: "sec",
        cacheDir: tmp,
        fetchFn: mockFetch
      });
      assert.deepEqual(player.playstyle, ["tablet", "keyboard"]);
      assert.equal(player.globalRank, 820);
      assert.equal(player.countryRank, 6);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
