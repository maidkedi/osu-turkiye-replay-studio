import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { TemplateSchema } from "@osu-render/contracts";
import {
  extractDropShadow,
  extractLinearGradient,
  extractTransformAngles,
  figmaColorToHex,
  figmaColorToRgba,
  parseFigmaUrl,
  type FigmaNode
} from "../../scripts/figma/parser.js";
import { composeStaticFrame, verifyTransparentFrame } from "../../scripts/figma/compositor.js";
import {
  classifyThumbnailFrame,
  scanDocumentIcons,
  selectTargetFrames
} from "../../scripts/figma/classifier.js";

describe("Figma parser utilities", () => {
  it("parses /design and /file URLs and normalizes node-id", () => {
    expect(
      parseFigmaUrl("https://www.figma.com/design/VC2v9MCXBcFOxnCGV4In22/osu-TR?node-id=0-1&p=f")
    ).toEqual({
      fileKey: "VC2v9MCXBcFOxnCGV4In22",
      nodeId: "0:1"
    });

    expect(
      parseFigmaUrl("https://figma.com/file/AbCdEf123456/My-File?node-id=1865-13727")
    ).toEqual({
      fileKey: "AbCdEf123456",
      nodeId: "1865:13727"
    });

    expect(parseFigmaUrl("https://www.figma.com/design/KeyOnly999/Sample")).toEqual({
      fileKey: "KeyOnly999",
      nodeId: null
    });

    expect(() => parseFigmaUrl("https://example.com/design/abc/test")).toThrow(/Figma host/i);
    expect(() => parseFigmaUrl("not a url")).toThrow(/Invalid Figma URL/i);
  });

  it("converts Figma colors, shadows, linear gradients, and relativeTransform matrices", () => {
    expect(figmaColorToHex({ r: 228 / 255, g: 27 / 255, b: 66 / 255 })).toBe("#E41B42");
    expect(figmaColorToRgba({ r: 1, g: 0, b: 0, a: 1 })).toBe("#FF0000");
    expect(figmaColorToRgba({ r: 0, g: 0, b: 0, a: 0.5 }, 0.5)).toBe("rgba(0, 0, 0, 0.25)");

    const shadow = extractDropShadow([
      { type: "DROP_SHADOW", visible: false, radius: 99, color: { r: 1, g: 1, b: 1, a: 1 } },
      { type: "DROP_SHADOW", visible: true, radius: 10, offset: { x: 1, y: 2 }, color: { r: 0, g: 0, b: 0, a: 0.5 } },
      { type: "DROP_SHADOW", visible: true, radius: 24, offset: { x: 0, y: 4 }, color: { r: 1, g: 0, b: 0, a: 0.8 } }
    ]);
    expect(shadow).toEqual({
      color: "rgba(255, 0, 0, 0.8)",
      blur: 24,
      offsetX: 0,
      offsetY: 4
    });

    const grad = extractLinearGradient([
      {
        type: "GRADIENT_LINEAR",
        visible: true,
        opacity: 0.5,
        gradientHandlePositions: [
          { x: 0, y: 0 },
          { x: 0, y: 1 }
        ],
        gradientStops: [
          { position: 0, color: { r: 0, g: 0, b: 0, a: 1 } },
          { position: 1, color: { r: 1, g: 1, b: 1, a: 1 } }
        ]
      }
    ]);
    expect(grad).toEqual({
      angleDeg: 90,
      stops: [
        { offset: 0, color: "rgba(0, 0, 0, 0.5)" },
        { offset: 1, color: "rgba(255, 255, 255, 0.5)" }
      ]
    });

    expect(
      extractTransformAngles([
        [1, 0, 0],
        [0, 1, 0]
      ])
    ).toEqual({ rotation: 0, skewX: 0 });

    expect(
      extractTransformAngles([
        [0, -1, 0],
        [1, 0, 0]
      ])
    ).toEqual({ rotation: 90, skewX: 0 });

    const shear = Math.tan((-12 * Math.PI) / 180);
    const angled = extractTransformAngles([
      [1, shear, 0],
      [0, 1, 0]
    ]);
    expect(angled.rotation).toBe(0);
    expect(angled.skewX).toBeCloseTo(-12, 1);
  });
});

describe("Figma static frame compositor", () => {
  it("composites overhanging static parts onto a transparent canvas and verifies clean center alpha", async () => {
    const topBar = await sharp({
      create: { width: 220, height: 16, channels: 4, background: { r: 228, g: 27, b: 66, alpha: 1 } }
    })
      .png()
      .toBuffer();

    const bottomPill = await sharp({
      create: { width: 60, height: 20, channels: 4, background: { r: 228, g: 27, b: 66, alpha: 1 } }
    })
      .png()
      .toBuffer();

    const frameBuf = await composeStaticFrame({
      frameBox: { x: 100, y: 50, width: 200, height: 120 },
      outputScale: 1,
      parts: [
        // Intentionally overhangs 10px left and 10px right to exercise clipping
        { id: "bar", name: "TopBar", renderBounds: { x: 90, y: 50, width: 220, height: 16 }, pngBuffer: topBar },
        { id: "pill", name: "Pill", renderBounds: { x: 170, y: 150, width: 60, height: 20 }, pngBuffer: bottomPill }
      ]
    });

    const check = await verifyTransparentFrame(frameBuf);
    expect(check.ok).toBe(true);
    expect(check.hasAlpha).toBe(true);
    expect(check.width).toBe(200);
    expect(check.height).toBe(120);
    expect(check.opaquePixelCount).toBe(200 * 16 + 60 * 20);
    expect(check.centerChecks.every((c) => c.maxAlpha === 0 && c.isClean)).toBe(true);
  });
});

describe("Figma node classifier -> TemplateSchema", () => {
  it("classifies a mock Solo Thumbnail tree into a valid TemplateSchema with zero dynamic leakage", () => {
    const mockDoc: FigmaNode = {
      id: "0:0",
      name: "Document",
      type: "DOCUMENT",
      visible: true,
      children: [
        {
          id: "0:1",
          name: "Page 1",
          type: "CANVAS",
          visible: true,
          children: [
            {
              id: "10:1",
              name: "Solo Thumbnail",
              type: "FRAME",
              visible: true,
              absoluteBoundingBox: { x: 0, y: 0, width: 1280, height: 720 },
              children: [
                {
                  id: "10:2",
                  name: "BG 28",
                  type: "RECTANGLE",
                  visible: true,
                  absoluteBoundingBox: { x: 0, y: 0, width: 1280, height: 720 },
                  fills: [{ type: "IMAGE", visible: true }]
                },
                {
                  id: "10:3",
                  name: "DON'T TOUCH",
                  type: "GROUP",
                  visible: true,
                  absoluteBoundingBox: { x: 0, y: 0, width: 1280, height: 720 },
                  children: [
                    {
                      id: "10:4",
                      name: "Rectangle 561",
                      type: "RECTANGLE",
                      visible: true,
                      absoluteBoundingBox: { x: 0, y: 0, width: 1280, height: 720 },
                      effects: [{ type: "BACKGROUND_BLUR", visible: true, radius: 10 }]
                    }
                  ]
                },
                {
                  id: "10:10",
                  name: "Middle Details",
                  type: "GROUP",
                  visible: true,
                  absoluteBoundingBox: { x: 0, y: 110, width: 1280, height: 415 },
                  children: [
                    {
                      id: "10:11",
                      name: "Mods",
                      type: "FRAME",
                      visible: true,
                      absoluteBoundingBox: { x: 60, y: 425, width: 220, height: 100 },
                      children: [
                        {
                          id: "10:12",
                          name: "DT",
                          type: "RECTANGLE",
                          visible: true,
                          absoluteBoundingBox: { x: 60, y: 425, width: 100, height: 100 },
                          fills: [{ type: "IMAGE", visible: true }]
                        },
                        {
                          id: "10:13",
                          name: "HD",
                          type: "RECTANGLE",
                          visible: true,
                          absoluteBoundingBox: { x: 120, y: 425, width: 100, height: 100 },
                          fills: [{ type: "IMAGE", visible: true }]
                        }
                      ]
                    },
                    {
                      id: "10:14",
                      name: "Map Info",
                      type: "GROUP",
                      visible: true,
                      absoluteBoundingBox: { x: 0, y: 230, width: 1280, height: 195 },
                      children: [
                        {
                          id: "10:15",
                          name: "artist",
                          type: "TEXT",
                          visible: true,
                          absoluteBoundingBox: { x: 60, y: 230, width: 300, height: 60 },
                          characters: "Artist",
                          style: { fontFamily: "Metropolis", fontSize: 60, fontWeight: 400, italic: true },
                          fills: [{ type: "SOLID", visible: true, color: { r: 1, g: 1, b: 1, a: 1 } }]
                        },
                        {
                          id: "10:16",
                          name: "title",
                          type: "TEXT",
                          visible: true,
                          absoluteBoundingBox: { x: 60, y: 295, width: 300, height: 60 },
                          characters: "Song Title",
                          style: { fontFamily: "Metropolis", fontSize: 60, fontWeight: 400, italic: true },
                          fills: [{ type: "SOLID", visible: true, color: { r: 0.85, g: 0.82, b: 0.76, a: 1 } }]
                        },
                        {
                          id: "10:17",
                          name: "[difficulty]",
                          type: "TEXT",
                          visible: true,
                          absoluteBoundingBox: { x: 60, y: 360, width: 300, height: 60 },
                          characters: "[Diff]",
                          style: { fontFamily: "Metropolis", fontSize: 60, fontWeight: 400, italic: true },
                          fills: [{ type: "SOLID", visible: true, color: { r: 0.85, g: 0.82, b: 0.76, a: 1 } }]
                        }
                      ]
                    },
                    {
                      id: "10:18",
                      name: "Player",
                      type: "GROUP",
                      visible: true,
                      absoluteBoundingBox: { x: 60, y: 110, width: 450, height: 90 },
                      children: [
                        {
                          id: "10:19",
                          name: "Ellipse 211",
                          type: "ELLIPSE",
                          visible: true,
                          absoluteBoundingBox: { x: 60, y: 110, width: 90, height: 90 },
                          fills: [{ type: "IMAGE", visible: true }]
                        },
                        {
                          id: "10:20",
                          name: "mustifafifax",
                          type: "TEXT",
                          visible: true,
                          absoluteBoundingBox: { x: 165, y: 120, width: 345, height: 80 },
                          characters: "mustifafifax",
                          style: { fontFamily: "Metropolis", fontSize: 80, fontWeight: 700, italic: true },
                          fills: [{ type: "SOLID", visible: true, color: { r: 0.91, g: 0.89, b: 0.85, a: 1 } }]
                        }
                      ]
                    }
                  ]
                },
                {
                  id: "10:30",
                  name: "Map Details",
                  type: "FRAME",
                  visible: true,
                  absoluteBoundingBox: { x: 200, y: 616, width: 880, height: 60 },
                  children: [
                    {
                      id: "10:31",
                      name: "STAR",
                      type: "GROUP",
                      visible: true,
                      absoluteBoundingBox: { x: 200, y: 616, width: 220, height: 60 },
                      children: [
                        { id: "10:32", name: "Pill", type: "VECTOR", visible: true, absoluteBoundingBox: { x: 200, y: 616, width: 220, height: 60 } },
                        { id: "10:33", name: "9.18*", type: "TEXT", visible: true, absoluteBoundingBox: { x: 250, y: 626, width: 120, height: 40 }, characters: "9.18*", style: { fontFamily: "Metropolis", fontSize: 40, fontWeight: 700 } }
                      ]
                    },
                    {
                      id: "10:34",
                      name: "PP",
                      type: "GROUP",
                      visible: true,
                      absoluteBoundingBox: { x: 420, y: 616, width: 220, height: 60 },
                      children: [
                        { id: "10:35", name: "Pill", type: "VECTOR", visible: true, absoluteBoundingBox: { x: 420, y: 616, width: 220, height: 60 } },
                        { id: "10:36", name: "653pp", type: "TEXT", visible: true, absoluteBoundingBox: { x: 470, y: 626, width: 120, height: 40 }, characters: "653pp", style: { fontFamily: "Metropolis", fontSize: 40, fontWeight: 700 } }
                      ]
                    },
                    {
                      id: "10:37",
                      name: "LIVE",
                      type: "GROUP",
                      visible: false,
                      absoluteBoundingBox: { x: 640, y: 616, width: 165, height: 60 }
                    },
                    {
                      id: "10:38",
                      name: "ACC",
                      type: "GROUP",
                      visible: true,
                      absoluteBoundingBox: { x: 640, y: 616, width: 220, height: 60 },
                      children: [
                        { id: "10:39", name: "Pill", type: "VECTOR", visible: true, absoluteBoundingBox: { x: 640, y: 616, width: 220, height: 60 } },
                        { id: "10:40", name: "98.83%", type: "TEXT", visible: true, absoluteBoundingBox: { x: 690, y: 626, width: 120, height: 40 }, characters: "98.83%", style: { fontFamily: "Metropolis", fontSize: 40, fontWeight: 700 } }
                      ]
                    },
                    {
                      id: "10:41",
                      name: "COMBO",
                      type: "GROUP",
                      visible: true,
                      absoluteBoundingBox: { x: 860, y: 616, width: 220, height: 60 },
                      children: [
                        { id: "10:42", name: "Pill", type: "VECTOR", visible: true, absoluteBoundingBox: { x: 860, y: 616, width: 220, height: 60 } },
                        { id: "10:43", name: "1,065x", type: "TEXT", visible: true, absoluteBoundingBox: { x: 910, y: 626, width: 120, height: 40 }, characters: "1,065x", style: { fontFamily: "Metropolis", fontSize: 40, fontWeight: 700 } }
                      ]
                    }
                  ]
                },
                {
                  id: "10:50",
                  name: "Ranks",
                  type: "GROUP",
                  visible: true,
                  absoluteBoundingBox: { x: 943, y: 30, width: 307, height: 400 },
                  children: [
                    {
                      id: "10:51",
                      name: "A",
                      type: "TEXT",
                      visible: true,
                      absoluteBoundingBox: { x: 943, y: 30, width: 307, height: 400 },
                      characters: "A",
                      fills: [{ type: "SOLID", visible: true, color: { r: 0.36, g: 1, b: 0.36, a: 1 } }]
                    },
                    {
                      id: "10:52",
                      name: "S",
                      type: "TEXT",
                      visible: false,
                      absoluteBoundingBox: { x: 966, y: 30, width: 254, height: 400 },
                      characters: "S",
                      fills: [{ type: "SOLID", visible: true, color: { r: 1, g: 0.95, b: 0.36, a: 1 } }]
                    }
                  ]
                },
                {
                  id: "10:60",
                  name: "Title",
                  type: "GROUP",
                  visible: true,
                  absoluteBoundingBox: { x: 30, y: 30, width: 157, height: 60 }
                },
                {
                  id: "10:61",
                  name: "EZHDDT TOPPLAY?",
                  type: "TEXT",
                  visible: true,
                  absoluteBoundingBox: { x: 10, y: 553, width: 1256, height: 63 },
                  characters: "EZHDDT TOPPLAY?",
                  style: { fontFamily: "Metropolis", fontSize: 36, fontWeight: 900, italic: true, textAlignHorizontal: "CENTER" }
                },
                {
                  id: "10:62",
                  name: "Frame DON'T TOUCH",
                  type: "GROUP",
                  visible: true,
                  absoluteBoundingBox: { x: 0, y: 0, width: 1280, height: 720 }
                }
              ]
            }
          ]
        }
      ]
    };

    const selection = selectTargetFrames(mockDoc, "0:1");
    expect(selection.thumbnailFrame?.id).toBe("10:1");
    expect(selection.hudFrame).toBeNull();

    const icons = scanDocumentIcons(mockDoc);
    expect(icons.filter((i) => i.visible).map((i) => `${i.kind}:${i.key}`).sort()).toEqual([
      "grade:A",
      "mod:DT",
      "mod:HD"
    ]);
    expect(icons.find((i) => i.kind === "grade" && i.key === "S")?.visible).toBe(false);

    const { template, result } = classifyThumbnailFrame(selection.thumbnailFrame!, {
      templateId: "thumbnail_figma",
      templateName: "Mock Figma Thumbnail",
      purpose: "thumbnail",
      staticFrameAssetSrc: "assets/frames/thumbnail_figma_frame.png"
    });

    const parsed = TemplateSchema.parse(template);
    const layerIds = parsed.layers.map((l) => l.id);
    expect(layerIds).toEqual(
      expect.arrayContaining([
        "bg",
        "figma_static_frame",
        "player_avatar",
        "player_nick",
        "beatmap_artist",
        "beatmap_title",
        "beatmap_version",
        "mods_row",
        "grade_emblem",
        "custom_message",
        "stat_sr",
        "stat_pp",
        "stat_acc",
        "stat_combo"
      ])
    );

    const modLayer = parsed.layers.find((l) => l.id === "mods_row");
    expect(modLayer?.type === "mod_strip" ? modLayer.gap : null).toBe(-40);

    // Exactly 6 static nodes: 4 stat pill shapes + Title + Frame DON'T TOUCH
    expect(result.staticNodes.map((n) => n.id)).toEqual([
      "10:32",
      "10:35",
      "10:39",
      "10:42",
      "10:60",
      "10:62"
    ]);
    expect(result.fontFamilies).toEqual(["Metropolis"]);
  });
});
