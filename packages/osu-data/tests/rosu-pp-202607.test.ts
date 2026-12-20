import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";

import type { ParsedReplay } from "@osu-render/contracts";
import {
  OSU_LAZER_VERSION_THRESHOLD,
  ROSU_PP_ENGINE_ID,
  buildRenderContext,
  calculatePpAndStars,
  calculateRosuPp202607,
  isLazerReplay,
  parseOsrBuffer,
  resolveReplayRuleset,
  serializeOsrBuffer
} from "../src/index.js";

const MOD_CASES: ReadonlyArray<readonly [string, number]> = [
  ["NM", 0],
  ["HD", 8],
  ["DT", 64],
  ["HR", 16],
  ["EZHDDT", 74]
];

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

async function createWorkDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "osu-data-rosu-pp-"));
  tempDirs.push(dir);
  return dir;
}

function buildOsuFixture(): string {
  const objects: string[] = [];
  let time = 1000;

  for (let index = 0; index < 24; index += 1) {
    const x = 100 + (index % 6) * 65;
    const y = 120 + (index % 4) * 60;
    if (index % 4 === 3) {
      objects.push(`${x},${y},${time},2,0,L|${x + 120}:${y},1,120`);
      time += 280;
    } else {
      objects.push(`${x},${y},${time},1,0,0:0:0:0:`);
      time += 160;
    }
  }

  return [
    "osu file format v14",
    "",
    "[General]",
    "AudioFilename: song.mp3",
    "Mode: 0",
    "",
    "[Metadata]",
    "Title: Fixture",
    "Artist: Test",
    "Creator: Tester",
    "Version: Extra",
    "BeatmapID: 123456",
    "BeatmapSetID: 654321",
    "",
    "[Difficulty]",
    "HPDrainRate:6",
    "CircleSize:4",
    "OverallDifficulty:9",
    "ApproachRate:9",
    "SliderMultiplier:1.4",
    "SliderTickRate:1",
    "",
    "[TimingPoints]",
    "0,300,4,2,1,60,1,0",
    "",
    "[HitObjects]",
    ...objects,
    ""
  ].join("\n");
}

const osuFixture = buildOsuFixture();

const SS_HITS = {
  maxCombo: 30,
  n300: 24,
  n100: 0,
  n50: 0,
  nMiss: 0,
  nGeki: 12,
  nKatu: 0
};

function ppFor(modsBitmask: number, lazer: boolean) {
  return calculatePpAndStars({
    osuContent: osuFixture,
    mode: 0,
    modsBitmask,
    lazer,
    ...SS_HITS
  });
}

function jsonResponse(payload: unknown): Response {
  const text = JSON.stringify(payload);
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => payload,
    text: async () => text,
    arrayBuffer: async () => Buffer.from(text, "utf8").buffer
  } as unknown as Response;
}

describe("rosu-pp-202607 mods and Stable vs Lazer", () => {
  it("calculates NM, HD, DT, HR, and EZHDDT in both Stable and Lazer modes", () => {
    expect(ROSU_PP_ENGINE_ID).toBe("rosu-pp-202607");

    for (const lazer of [false, true]) {
      for (const [label, modsBitmask] of MOD_CASES) {
        const result = ppFor(modsBitmask, lazer);

        expect(result.engine, `${label} lazer=${lazer}`).toBe(ROSU_PP_ENGINE_ID);
        expect(result.lazer, `${label} lazer=${lazer}`).toBe(lazer);
        expect(result.starRating, `${label} lazer=${lazer}`).toBeGreaterThan(0);
        expect(result.pp, `${label} lazer=${lazer}`).toBeGreaterThan(0);
        expect(result.maxPossibleCombo, `${label} lazer=${lazer}`).toBeGreaterThan(24);
        expect(Number.isFinite(result.ppAim)).toBe(true);
        expect(Number.isFinite(result.ppSpeed)).toBe(true);
        expect(Number.isFinite(result.ppAcc)).toBe(true);
        expect(Number.isFinite(result.ppReading)).toBe(true);
      }
    }
  });

  it("ranks DT and HR above NM in both Stable and Lazer", () => {
    for (const lazer of [false, true]) {
      const nm = ppFor(0, lazer);
      const dt = ppFor(64, lazer);
      const hr = ppFor(16, lazer);

      expect(dt.starRating).toBeGreaterThan(nm.starRating);
      expect(dt.pp).toBeGreaterThan(nm.pp);
      expect(hr.starRating).toBeGreaterThan(nm.starRating);
    }
  });

  it("gives HD more PP than NM for identical SS hits", () => {
    for (const lazer of [false, true]) {
      expect(ppFor(8, lazer).pp).toBeGreaterThan(ppFor(0, lazer).pp);
    }
  });

  it("normalizes NC alone (512) identically to NC|DT (576)", () => {
    for (const lazer of [false, true]) {
      const nc = ppFor(512, lazer);
      const ncDt = ppFor(576, lazer);

      expect(ncDt.starRating).toBe(nc.starRating);
      expect(ncDt.pp).toBe(nc.pp);
    }
  });

  it("distinguishes imperfect Stable vs Lazer scores with sliders and legacyTotalScore", () => {
    const imperfect = {
      osuContent: osuFixture,
      mode: 0,
      modsBitmask: 0,
      maxCombo: 16,
      n300: 19,
      n100: 3,
      n50: 1,
      nMiss: 1,
      nGeki: 0,
      nKatu: 0
    };

    const stablePerfect = ppFor(0, false);
    const stableImperfect = calculatePpAndStars({
      ...imperfect,
      lazer: false,
      legacyTotalScore: 180_000
    });
    const lazerImperfect = calculatePpAndStars({
      ...imperfect,
      lazer: true
    });

    expect(stableImperfect.pp).toBeLessThan(stablePerfect.pp);
    expect(lazerImperfect.pp).not.toBe(stableImperfect.pp);
    expect(calculateRosuPp202607({ ...imperfect, lazer: true }).pp).toBe(lazerImperfect.pp);
  });
});

describe("Stable vs Lazer .osr detection and ppRulesetMode", () => {
  it("derives isLazer from .osr gameVersion", () => {
    expect(OSU_LAZER_VERSION_THRESHOLD).toBe(30_000_000);

    const stable = parseOsrBuffer(
      serializeOsrBuffer({ beatmapMd5: "a".repeat(32), playerName: "Tester", gameVersion: 20240101 })
    );
    const lazer = parseOsrBuffer(
      serializeOsrBuffer({ beatmapMd5: "a".repeat(32), playerName: "Tester", gameVersion: 30000001 })
    );

    expect(stable.isLazer).toBe(false);
    expect(isLazerReplay(stable)).toBe(false);
    expect(lazer.isLazer).toBe(true);
    expect(isLazerReplay(lazer)).toBe(true);
  });

  it("honours ppRulesetMode overrides and forces Stable when CL mod is present", () => {
    const stableReplay: Pick<ParsedReplay, "gameVersion" | "mods"> = { gameVersion: 20240101, mods: [] };
    const lazerReplay: Pick<ParsedReplay, "gameVersion" | "mods"> = { gameVersion: 30000001, mods: [] };
    const classicReplay: Pick<ParsedReplay, "gameVersion" | "mods"> = { gameVersion: 30000001, mods: ["CL"] };

    expect(resolveReplayRuleset(stableReplay, "auto")).toEqual({
      isLazer: false,
      ruleset: "stable",
      detectedRuleset: "stable"
    });
    expect(resolveReplayRuleset(lazerReplay, "auto")).toEqual({
      isLazer: true,
      ruleset: "lazer",
      detectedRuleset: "lazer"
    });
    expect(resolveReplayRuleset(lazerReplay, "stable")).toEqual({
      isLazer: false,
      ruleset: "stable",
      detectedRuleset: "lazer"
    });
    expect(resolveReplayRuleset(stableReplay, "lazer")).toEqual({
      isLazer: true,
      ruleset: "lazer",
      detectedRuleset: "stable"
    });
    expect(resolveReplayRuleset(classicReplay, "auto")).toEqual({
      isLazer: false,
      ruleset: "stable",
      detectedRuleset: "stable"
    });
  });

  it("populates ppEngine, resolved ruleset, and optional osu! API v2 score PP in buildRenderContext", async () => {
    const dir = await createWorkDir();
    const osuPath = path.join(dir, "fixture.osu");
    await writeFile(osuPath, osuFixture, "utf8");

    const stableOsr = path.join(dir, "stable.osr");
    await writeFile(
      stableOsr,
      serializeOsrBuffer({
        beatmapMd5: "a".repeat(32),
        playerName: "Tester",
        gameVersion: 20240101,
        n300: 21,
        n100: 2,
        n50: 0,
        nMiss: 1,
        maxCombo: 18,
        totalScore: 220_000,
        modsBitmask: 74,
        onlineScoreId: "99887766"
      })
    );

    const lazerOsr = path.join(dir, "lazer.osr");
    await writeFile(
      lazerOsr,
      serializeOsrBuffer({
        beatmapMd5: "a".repeat(32),
        playerName: "Tester",
        gameVersion: 30000001,
        n300: 21,
        n100: 2,
        n50: 0,
        nMiss: 1,
        maxCombo: 18,
        totalScore: 950_000,
        modsBitmask: 74,
        onlineScoreId: "0"
      })
    );

    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const urlStr = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
      if (urlStr.includes("oauth/token")) {
        return jsonResponse({ access_token: "tok", expires_in: 3600 });
      }
      if (urlStr.includes("/api/v2/scores/osu/99887766")) {
        return jsonResponse({ id: 99887766, pp: 777.77 });
      }
      if (urlStr.includes("/api/v2/users/")) {
        return jsonResponse({
          id: 7,
          username: "Tester",
          country_code: "TR",
          statistics: { global_rank: 100, country_rank: 5 }
        });
      }
      return { ok: false, status: 404 } as Response;
    });

    const settings = {
      osuSongsDir: dir,
      cacheDir: path.join(dir, "cache"),
      beatmapMirrors: [],
      osuApi: { clientId: "cid", clientSecret: "csec" }
    };

    const stableCtx = await buildRenderContext({
      replayPath: stableOsr,
      osuFilePath: osuPath,
      settings,
      ppRulesetMode: "auto",
      fetchFn: mockFetch as unknown as typeof fetch
    });

    expect(stableCtx.score.ppEngine).toBe("rosu-pp-202607");
    expect(stableCtx.score.ruleset).toBe("stable");
    expect(stableCtx.score.ppRulesetMode).toBe("auto");
    expect(stableCtx.score.apiScorePp).toBe(777.77);
    expect(stableCtx.score.pp).not.toBe(777.77);
    expect(stableCtx.score.pp).toBeGreaterThan(0);

    const forcedLazerCtx = await buildRenderContext({
      replayPath: stableOsr,
      osuFilePath: osuPath,
      settings: { ...settings, osuApi: { clientId: null, clientSecret: null } },
      ppRulesetMode: "lazer"
    });
    expect(forcedLazerCtx.score.ruleset).toBe("lazer");
    expect(forcedLazerCtx.score.ppRulesetMode).toBe("lazer");
    expect(forcedLazerCtx.score.apiScorePp).toBeNull();

    const autoLazerCtx = await buildRenderContext({
      replayPath: lazerOsr,
      osuFilePath: osuPath,
      settings: { ...settings, osuApi: { clientId: null, clientSecret: null } },
      ppRulesetMode: "auto"
    });
    expect(autoLazerCtx.score.ruleset).toBe("lazer");
    expect(autoLazerCtx.score.ppEngine).toBe("rosu-pp-202607");
  });
});
