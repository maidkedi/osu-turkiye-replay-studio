import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { TemplateSchema } from "@osu-render/contracts";
import { composeTemplateFromFile } from "@osu-render/composer";
import { buildThumbnailFilename, parseThumbCliArgs } from "../../scripts/make-thumbnail.js";

describe("osu!türkiye Thumbnail template & CLI automation", () => {
  it("parses CLI arguments cleanly for single and batch replay automation", () => {
    const parsed = parseThumbCliArgs([
      "score.osr",
      "--message",
      "EZHDDT TOPPLAY?",
      "--out",
      "out/thumb.png",
      "--ruleset",
      "stable",
      "--format",
      "webp"
    ]);
    expect(parsed).toEqual({
      inputs: ["score.osr"],
      message: "EZHDDT TOPPLAY?",
      outPath: "out/thumb.png",
      outDir: null,
      template: "osuturkiye_thumbnail",
      ruleset: "stable",
      osuPath: null,
      profile: null,
      format: "webp",
      help: false
    });

    expect(() => parseThumbCliArgs(["a.osr", "--ruleset", "invalid"])).toThrow(/Invalid --ruleset/i);
    expect(() => parseThumbCliArgs(["a.osr", "--format", "gif"])).toThrow(/Invalid --format/i);
  });

  it("builds deterministic safe thumbnail filenames from RenderContext", () => {
    const name = buildThumbnailFilename(
      {
        player: {
          userId: 1,
          username: "mustifafifax",
          avatarPath: null,
          countryCode: "TR",
          globalRank: 100,
          countryRank: 1
        },
        beatmap: {
          md5: "abc",
          beatmapId: 1,
          beatmapSetId: 1,
          artist: "Yamajet",
          title: "Sunglow (TV Size)",
          version: "Radiant",
          creator: "Onlybiscuit",
          backgroundPath: null,
          starRating: 9.18,
          osuFilePath: "map.osu"
        },
        score: {
          mods: ["EZ", "HD", "DT"],
          modsBitmask: 74,
          accuracy: 98.83,
          pp: 653.4,
          maxCombo: 1065,
          n300: 1000,
          n100: 10,
          n50: 0,
          nMiss: 1,
          grade: "A",
          totalScore: 1000000
        },
        custom: { message: "", skinPath: null, profileOverride: null }
      },
      "png"
    );
    expect(name).toBe("mustifafifax_Sunglow_TV_Size_EZHDDT_653pp_thumbnail.png");
  });

  it("validates assets/templates/osuturkiye_thumbnail.json and renders 1280x720 thumbnail", async () => {
    const tplPath = path.resolve("assets/templates/osuturkiye_thumbnail.json");
    const raw = JSON.parse(fs.readFileSync(tplPath, "utf8"));
    const tpl = TemplateSchema.parse(raw);

    expect(tpl.id).toBe("osuturkiye_thumbnail");
    expect(tpl.name).toBe("osu!türkiye Thumbnail");
    expect(tpl.purpose).toBe("thumbnail");

    const composed = await composeTemplateFromFile(
      tplPath,
      {
        player: {
          userId: 1,
          username: "mustifafifax",
          avatarPath: null,
          countryCode: "TR",
          globalRank: 100,
          countryRank: 1
        },
        beatmap: {
          md5: "abc",
          beatmapId: 1,
          beatmapSetId: 1,
          artist: "Yamajet feat. Hiura Masako",
          title: "Sunglow",
          version: "Radiant",
          creator: "Onlybiscuit",
          backgroundPath: null,
          starRating: 9.18,
          osuFilePath: "map.osu"
        },
        score: {
          mods: ["DT", "HD", "EZ"],
          modsBitmask: 74,
          accuracy: 98.83,
          pp: 653,
          maxCombo: 1065,
          n300: 1200,
          n100: 20,
          n50: 0,
          nMiss: 2,
          grade: "A",
          totalScore: 54321000
        },
        custom: { message: "EZHDDT TOPPLAY?", skinPath: null, profileOverride: null }
      },
      { assetsRoot: path.resolve("assets"), workspaceRoot: path.resolve(".") }
    );

    const meta = await sharp(composed.pngBuffer).metadata();
    expect(meta.width).toBe(1280);
    expect(meta.height).toBe(720);
  });

  it("validates assets/templates/osuturkiye_hud.json and renders transparent 680x230 HUD", async () => {
    const hudPath = path.resolve("assets/templates/osuturkiye_hud.json");
    const raw = JSON.parse(fs.readFileSync(hudPath, "utf8"));
    const tpl = TemplateSchema.parse(raw);

    expect(tpl.id).toBe("osuturkiye_hud");
    expect(tpl.name).toBe("osu!türkiye HUD");
    expect(tpl.purpose).toBe("video_overlay");

    const composed = await composeTemplateFromFile(
      hudPath,
      {
        player: {
          userId: 1,
          username: "mostiza",
          avatarPath: null,
          countryCode: "TR",
          globalRank: 28232,
          countryRank: 243
        },
        beatmap: {
          md5: "abc",
          beatmapId: 1,
          beatmapSetId: 1,
          artist: "Artist",
          title: "Title",
          version: "Diff",
          creator: "Mapper",
          backgroundPath: null,
          starRating: 6.63,
          osuFilePath: "map.osu"
        },
        score: {
          mods: [],
          modsBitmask: 0,
          accuracy: 99.5,
          pp: 400,
          maxCombo: 500,
          n300: 500,
          n100: 5,
          n50: 0,
          nMiss: 0,
          grade: "S",
          totalScore: 1000000
        },
        custom: { message: "", skinPath: null, profileOverride: null }
      },
      { assetsRoot: path.resolve("assets"), workspaceRoot: path.resolve(".") }
    );

    const meta = await sharp(composed.pngBuffer).metadata();
    expect(meta.width).toBe(680);
    expect(meta.height).toBe(230);
    expect(meta.hasAlpha).toBe(true);
  });

  it("validates Akademi thumbnail FC/miss toggle and all 4 gameModeSlug icons", async () => {
    const tplPath = path.resolve("assets/templates/akademi_thumbnail.json");
    const tpl = TemplateSchema.parse(JSON.parse(fs.readFileSync(tplPath, "utf8")));
    expect(tpl.id).toBe("akademi_thumbnail");
    expect(tpl.name).toBe("osu!türkiye Akademi Thumbnail");

    const baseCtx = {
      player: {
        userId: 1,
        username: "Aeghil",
        avatarPath: null,
        countryCode: "TR",
        globalRank: 21140,
        countryRank: 167
      },
      beatmap: {
        md5: "abc",
        beatmapId: 1,
        beatmapSetId: 1,
        artist: "Lucy Bedroque",
        title: "How to Pretend",
        version: "Apollo's Insane",
        creator: "Apollo",
        backgroundPath: null,
        starRating: 6.68,
        osuFilePath: "map.osu"
      },
      score: {
        mods: ["DT", "NF", "V2"],
        modsBitmask: 0,
        accuracy: 98.49,
        pp: 400,
        maxCombo: 600,
        n300: 500,
        n100: 10,
        n50: 0,
        nMiss: 1,
        grade: "A" as const,
        totalScore: 1234567,
        gameMode: 0 as const
      },
      custom: { message: "", skinPath: null, profileOverride: null }
    };

    const missImg = await composeTemplateFromFile(tplPath, baseCtx, {
      assetsRoot: path.resolve("assets"),
      workspaceRoot: path.resolve(".")
    });
    const fcImg = await composeTemplateFromFile(
      tplPath,
      { ...baseCtx, score: { ...baseCtx.score, nMiss: 0, grade: "SS", gameMode: 3 } },
      { assetsRoot: path.resolve("assets"), workspaceRoot: path.resolve(".") }
    );

    const missMeta = await sharp(missImg.pngBuffer).metadata();
    expect(missMeta.width).toBe(1280);
    expect(missMeta.height).toBe(720);
    expect(Buffer.compare(missImg.pngBuffer, fcImg.pngBuffer)).not.toBe(0);

    for (const slug of ["osu", "taiko", "catch", "mania"]) {
      expect(fs.existsSync(path.resolve(`assets/akademi/modes/thumb_${slug}.png`))).toBe(true);
      expect(fs.existsSync(path.resolve(`assets/akademi/modes/hud_${slug}.png`))).toBe(true);
    }
    expect(fs.existsSync(path.resolve("assets/bundles/akademi_thumbnail.osutpl"))).toBe(true);
  });

  it("validates Akademi HUD overlay renders transparent 520x360 PNG", async () => {
    const hudPath = path.resolve("assets/templates/akademi_hud.json");
    const tpl = TemplateSchema.parse(JSON.parse(fs.readFileSync(hudPath, "utf8")));
    expect(tpl.id).toBe("akademi_hud");
    expect(tpl.name).toBe("osu!türkiye Akademi HUD");
    expect(tpl.purpose).toBe("video_overlay");

    const composed = await composeTemplateFromFile(
      hudPath,
      {
        player: {
          userId: 1,
          username: "Aeghil",
          avatarPath: null,
          countryCode: "TR",
          globalRank: 21140,
          countryRank: 167
        },
        beatmap: {
          md5: "abc",
          beatmapId: 1,
          beatmapSetId: 1,
          artist: "Artist",
          title: "Title",
          version: "Diff",
          creator: "Mapper",
          backgroundPath: null,
          starRating: 6.68,
          osuFilePath: "map.osu"
        },
        score: {
          mods: [],
          modsBitmask: 0,
          accuracy: 98.49,
          pp: 400,
          maxCombo: 600,
          n300: 500,
          n100: 10,
          n50: 0,
          nMiss: 1,
          grade: "A",
          totalScore: 1000000,
          gameMode: 0
        },
        custom: { message: "", skinPath: null, profileOverride: null }
      },
      { assetsRoot: path.resolve("assets"), workspaceRoot: path.resolve(".") }
    );

    const meta = await sharp(composed.pngBuffer).metadata();
    expect(meta.width).toBe(520);
    expect(meta.height).toBe(360);
    expect(meta.hasAlpha).toBe(true);
    expect(fs.existsSync(path.resolve("assets/bundles/akademi_hud.osutpl"))).toBe(true);
  });
});
