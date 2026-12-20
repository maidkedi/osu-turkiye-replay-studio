import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "vitest";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import type { VersusRenderContext } from "@osu-render/contracts";
import {
  composeVersusOverlay,
  composeVersusThumbnail,
  getVersusVideoSlots
} from "../src/index.js";

const ASSETS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "assets");

function makeContext(overrides?: Partial<VersusRenderContext>): VersusRenderContext {
  const mkPlayer = (username: string, gr: number, cr: number) => ({
    player: {
      userId: gr,
      username,
      avatarPath: null,
      countryCode: "TR",
      globalRank: gr,
      countryRank: cr,
      playstyle: ["keyboard", "mouse"] as ("keyboard" | "mouse")[]
    },
    beatmap: {
      md5: "abc123",
      beatmapId: 1,
      beatmapSetId: 1,
      artist: "youman feat. GUMI",
      title: "Worst Regret (Sped Up Ver.)",
      version: "My Ending",
      creator: "Mapper",
      backgroundPath: null,
      starRating: 7.97,
      osuFilePath: "sample.osu",
      bpm: 214,
      cs: 4.5,
      ar: 9.8,
      od: 9,
      hp: 5
    },
    score: {
      mods: ["HD", "DT"],
      modsBitmask: 72,
      accuracy: 99.27,
      pp: 653,
      maxCombo: 240,
      n300: 100,
      n100: 2,
      n50: 0,
      nMiss: 0,
      grade: "S" as const,
      totalScore: 1391193
    },
    custom: { message: "", skinPath: null, profileOverride: null }
  });

  return {
    left: {
      context: mkPlayer("maidkedi", 820, 6),
      replayPath: "left.osr",
      skinPath: null,
      playstyle: ["keyboard", "mouse"],
      replayDateText: "25/11/2025"
    },
    right: {
      context: mkPlayer("mustifafifax", 4178, 33),
      replayPath: "right.osr",
      skinPath: null,
      playstyle: ["tablet", "keyboard"],
      replayDateText: "27/11/2025"
    },
    statsSource: "left",
    beatmapStats: { starRating: 7.97, bpm: 214, cs: 4.5, ar: 9.8, od: 9, hp: 5, mods: ["HD", "DT"] },
    backgroundPreset: "osutr_default",
    customBackgroundPath: null,
    resolution: { width: 1920, height: 1080, fps: 60 },
    ...overrides
  };
}

describe("versus composer", () => {
  it("scales video cutout slots cleanly with even dimensions", () => {
    const s1080 = getVersusVideoSlots({ width: 1920, height: 1080 });
    assert.equal(s1080.left.width % 2, 0);
    assert.equal(s1080.left.height % 2, 0);
    assert.equal(s1080.left.width, 900);
    assert.equal(s1080.right.x, 990);

    const s1440 = getVersusVideoSlots({ width: 2560, height: 1440 });
    assert.equal(s1440.left.width, 1200);
    assert.equal(s1440.left.height, 900);
  });

  it("renders 1920x1080 overlay with transparent video cutouts and opaque logo badge", async () => {
    const res = await composeVersusOverlay(makeContext(), {
      assetsRoot: ASSETS_ROOT,
      previewMode: false
    });
    assert.equal(res.width, 1920);
    assert.equal(res.height, 1080);

    const { data, info } = await sharp(res.pngBuffer)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const aAt = (x: number, y: number) => data[(y * info.width + x) * 4 + 3];

    assert.equal(aAt(480, 540), 0, "left video cutout center must be transparent");
    assert.equal(aAt(1440, 540), 0, "right video cutout center must be transparent");
    assert.equal(aAt(1760, 975), 255, "bottom-right logo badge must be opaque");
  });

  it("renders 1280x720 VS thumbnail PNG", async () => {
    const res = await composeVersusThumbnail(makeContext(), { assetsRoot: ASSETS_ROOT });
    assert.equal(res.width, 1280);
    assert.equal(res.height, 720);
    const meta = await sharp(res.pngBuffer).metadata();
    assert.equal(meta.width, 1280);
    assert.equal(meta.height, 720);
    assert.equal(meta.format, "png");
  });
});
