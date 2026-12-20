import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { RenderContextSchema, TemplateSchema } from "@osu-render/contracts";
import {
  composeTemplate,
  extractSvgTopLevelLayers,
  inferPlaceholderFromName,
  parseSvgDimensions
} from "../src/index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe("design-mapper & native SVG rendering", () => {
  it("maps English and Turkish layer names to canonical osu! placeholders", () => {
    expect(inferPlaceholderFromName("stat_pp")).toEqual({ kind: "text", token: "{{score.pp}}pp" });
    expect(inferPlaceholderFromName("Star Rating")).toEqual({ kind: "text", token: "{{beatmap.starRating}}*" });
    expect(inferPlaceholderFromName("accuracy")).toEqual({ kind: "text", token: "{{score.accuracy}}%" });
    expect(inferPlaceholderFromName("max_combo")).toEqual({ kind: "text", token: "{{score.maxCombo}}x" });
    expect(inferPlaceholderFromName("oyuncu")).toEqual({ kind: "text", token: "{{player.username}}" });
    expect(inferPlaceholderFromName("player_avatar")).toEqual({ kind: "image", token: "{{player.avatarPath}}" });
    expect(inferPlaceholderFromName("bayrak")).toEqual({ kind: "flag", token: "{{player.countryCode}}" });
    expect(inferPlaceholderFromName("modlar")).toEqual({ kind: "mod_strip", token: "{{score.mods}}" });
    expect(inferPlaceholderFromName("grade_emblem")).toEqual({ kind: "grade_icon", token: "{{score.grade}}" });
    expect(inferPlaceholderFromName("background")).toEqual({ kind: "beatmap_bg", token: "{{beatmap.backgroundPath}}" });
    expect(inferPlaceholderFromName("mesaj")).toEqual({ kind: "text", token: "{{custom.message}}" });
    expect(inferPlaceholderFromName("decorative_line_01")).toBeNull();
  });

  it("extracts SVG canvas dimensions and top-level layers preserving <defs>", () => {
    const svg = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">`,
      `<defs><linearGradient id="g"><stop offset="0" stop-color="#ff66aa"/></linearGradient></defs>`,
      `<g id="frame_bg"><rect width="1280" height="720" fill="url(#g)"/></g>`,
      `<text id="stat_pp" x="100" y="200" font-size="48" fill="#FFFFFF">999pp</text>`,
      `</svg>`
    ].join("\n");

    expect(parseSvgDimensions(svg)).toEqual({ width: 1280, height: 720 });
    const parsed = extractSvgTopLevelLayers(svg);
    expect(parsed.layers).toHaveLength(2);
    expect(parsed.layers[0].kind).toBe("svg_fragment");
    expect(parsed.layers[0].svgMarkup).toContain("<defs>");
    expect(parsed.layers[0].svgMarkup).toContain("linearGradient");
    expect(parsed.layers[1].kind).toBe("text");
    expect(parsed.layers[1].name).toBe("stat_pp");
    expect(parsed.layers[1].textContent).toBe("999pp");
  });

  it("renders native .svg layers sharply at scaled target resolutions via sharp", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "composer-svg-"));
    tempDirs.push(tmp);
    const framesDir = path.join(tmp, "frames");
    await fs.mkdir(framesDir, { recursive: true });
    await fs.writeFile(
      path.join(framesDir, "badge.svg"),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect x="10" y="10" width="180" height="80" rx="20" fill="#ff66aa"/></svg>`,
      "utf8"
    );

    const template = TemplateSchema.parse({
      id: "svg_test",
      purpose: "video_overlay",
      canvas: { width: 200, height: 100 },
      referenceResolution: { width: 1280, height: 720 },
      layers: [
        {
          id: "badge",
          type: "static_png",
          zIndex: 0,
          x: 0,
          y: 0,
          width: 200,
          height: 100,
          src: "frames/badge.svg",
          fit: "fill"
        }
      ]
    });
    const ctx = RenderContextSchema.parse({
      player: { userId: null, username: "P", avatarPath: null, countryCode: "TR", globalRank: null, countryRank: null },
      beatmap: { md5: "m", beatmapId: null, beatmapSetId: null, artist: "A", title: "T", version: "V", creator: "C", backgroundPath: null, starRating: 5, osuFilePath: "x.osu" },
      score: { mods: [], modsBitmask: 0, accuracy: 100, pp: 500, maxCombo: 100, n300: 100, n100: 0, n50: 0, nMiss: 0, grade: "SS", totalScore: 100000 },
      custom: { message: "", skinPath: null, profileOverride: null }
    });

    const composed = await composeTemplate(template, ctx, {
      assetsRoot: tmp,
      targetResolution: { width: 400, height: 200 }
    });
    const meta = await sharp(composed.pngBuffer).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(400);
    expect(meta.height).toBe(200);
    expect(meta.hasAlpha).toBe(true);
  });
});
