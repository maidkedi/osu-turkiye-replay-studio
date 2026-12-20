import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TemplateSchema } from "@osu-render/contracts";
import {
  exportTemplateBundle,
  importTemplateBundle,
  inspectTemplateBundle
} from "./template-bundle.js";
import {
  importDesignFile,
  importEmbeddedPreviewLayer,
  importFigmaUrl,
  parseFigmaUrl
} from "./design-importer.js";

const PNG_1X1 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4" +
    "890000000a49444154789c63000100000500019d" +
    "0000000049454e44ae426082",
  "hex"
);

const tempDirs: string[] = [];

async function makeTempDir(prefix = "studio-bundle-test-"): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe(".osutpl bundle export/import & conflict policy", () => {
  it("round-trips a template bundle with SVG asset and preview, protects built-in IDs, and rejects path traversal", async () => {
    const srcRoot = await makeTempDir();
    const srcAssets = path.join(srcRoot, "assets");
    await fs.mkdir(path.join(srcAssets, "frames"), { recursive: true });
    await fs.writeFile(
      path.join(srcAssets, "frames", "deco.svg"),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="100" height="50" fill="#ff66aa"/></svg>`,
      "utf8"
    );

    const template = TemplateSchema.parse({
      id: "hud_default",
      name: "My Shared HUD",
      purpose: "video_overlay",
      canvas: { width: 680, height: 240 },
      layers: [
        {
          id: "deco",
          type: "static_png",
          zIndex: 0,
          x: 0,
          y: 0,
          width: 680,
          height: 240,
          src: "frames/deco.svg",
          fit: "fill"
        }
      ]
    });

    const bundlePath = path.join(srcRoot, "shared.osutpl");
    const exported = await exportTemplateBundle({
      template,
      assetsRoot: srcAssets,
      workspaceRoot: srcRoot,
      outputPath: bundlePath,
      author: "Egemen",
      version: "1.2.0",
      description: "Test HUD",
      previewPngBuffer: PNG_1X1
    });

    expect(exported.assetCount).toBe(1);
    expect(exported.manifest.hasPreview).toBe(true);
    expect(exported.manifest.author).toBe("Egemen");

    const dstRoot = await makeTempDir();
    const dstAssets = path.join(dstRoot, "assets");
    const dstTemplates = path.join(dstAssets, "templates");
    await fs.mkdir(dstTemplates, { recursive: true });
    await fs.writeFile(path.join(dstTemplates, "hud_default.json"), JSON.stringify(template), "utf8");

    const builtIns = new Set(["hud_default", "thumbnail_default"]);
    const inspected = await inspectTemplateBundle(bundlePath, dstTemplates, builtIns);
    expect(inspected.conflict).toBe(true);
    expect(inspected.isBuiltInConflict).toBe(true);
    expect(inspected.suggestedId).toBe("hud_default_import");
    expect(inspected.previewDataUrl?.startsWith("data:image/png;base64,")).toBe(true);

    // Even if caller requests overwrite, built-in MUST be protected and cloned.
    const imported = await importTemplateBundle({
      bundlePath,
      assetsRoot: dstAssets,
      templatesDir: dstTemplates,
      builtInIds: builtIns,
      conflictMode: "overwrite"
    });
    expect(imported.clonedFromConflict).toBe(true);
    expect(imported.template.id).toBe("hud_default_import");
    expect(imported.importedAssets).toBe(1);

    // Path traversal inside ZIP must throw (mutate entryName after addFile so adm-zip doesn't strip "..").
    const evilZip = new AdmZip();
    evilZip.addFile("template.json", Buffer.from(JSON.stringify({ ...template, id: "evil" }), "utf8"));
    evilZip.addFile("assets/placeholder.png", PNG_1X1);
    const evilEntry = evilZip.getEntry("assets/placeholder.png");
    if (evilEntry) {
      evilEntry.entryName = "assets/../../evil.png";
    }
    const evilPath = path.join(srcRoot, "evil.osutpl");
    await fs.writeFile(evilPath, evilZip.toBuffer());

    await expect(
      importTemplateBundle({
        bundlePath: evilPath,
        assetsRoot: dstAssets,
        templatesDir: dstTemplates,
        builtInIds: builtIns
      })
    ).rejects.toThrow(/Güvensiz ZIP yolu/);
  });
});

describe("design-importer (SVG, CDR embedded preview, Figma REST API)", () => {
  it("imports layered SVG and auto-maps osu! placeholder slots", async () => {
    const tmp = await makeTempDir();
    const svgPath = path.join(tmp, "overlay.svg");
    await fs.writeFile(
      svgPath,
      [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">`,
        `<g id="card_bg"><rect width="400" height="120" fill="#111"/></g>`,
        `<text id="stat_pp" x="40" y="80" font-size="36" fill="#ff66aa">800pp</text>`,
        `<rect id="player_avatar" x="10" y="10" width="80" height="80"/>`,
        `</svg>`
      ].join("\n"),
      "utf8"
    );

    const res = await importDesignFile({ filePath: svgPath, assetsRoot: path.join(tmp, "assets") });
    expect(res.status).toBe("imported");
    if (res.status !== "imported") return;
    expect(res.kind).toBe("svg");
    expect(res.layers).toHaveLength(3);
    expect(res.mappedSlots).toBe(2);
    expect(res.layers.find((l) => l.id === "stat_pp")?.type).toBe("text");
    const ppLayer = res.layers.find((l) => l.id === "stat_pp");
    if (ppLayer?.type === "text") {
      expect(ppLayer.text).toBe("{{score.pp}}pp");
    }
    expect(res.layers.find((l) => l.id === "player_avatar")?.type).toBe("image");
  });

  it("guides user on raw .cdr and extracts embedded preview if confirmed", async () => {
    const tmp = await makeTempDir();
    const cdrPath = path.join(tmp, "layout.cdr");
    const zip = new AdmZip();
    zip.addFile("previews/thumbnail.png", PNG_1X1);
    await fs.writeFile(cdrPath, zip.toBuffer());

    const assetsRoot = path.join(tmp, "assets");
    const res = await importDesignFile({ filePath: cdrPath, assetsRoot });
    expect(res.status).toBe("needs_conversion");
    if (res.status !== "needs_conversion") return;
    expect(res.format).toBe("cdr");
    expect(res.embeddedPreview?.extension).toBe(".png");

    const previewLayer = await importEmbeddedPreviewLayer({
      sourceFilePath: cdrPath,
      assetsRoot,
      zIndex: 5
    });
    expect(previewLayer.type).toBe("static_png");
  }, 20_000);

  it("parses Figma URLs and imports mocked Figma frame nodes + SVG export", async () => {
    expect(parseFigmaUrl("https://www.figma.com/design/AbCdEf123/My-HUD?node-id=12-34")).toEqual({
      fileKey: "AbCdEf123",
      nodeId: "12:34"
    });

    const tmp = await makeTempDir();
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("/v1/files/AbCdEf123/nodes")) {
        return new Response(
          JSON.stringify({
            nodes: {
              "12:34": {
                document: {
                  id: "12:34",
                  name: "HUD Frame",
                  type: "FRAME",
                  absoluteBoundingBox: { x: 100, y: 100, width: 680, height: 240 },
                  children: [
                    {
                      id: "12:35",
                      name: "badge_shape",
                      type: "RECTANGLE",
                      absoluteBoundingBox: { x: 120, y: 120, width: 200, height: 80 }
                    },
                    {
                      id: "12:36",
                      name: "stat_pp",
                      type: "TEXT",
                      characters: "1234pp",
                      absoluteBoundingBox: { x: 350, y: 150, width: 180, height: 50 },
                      style: { fontSize: 40, fontWeight: 700, textAlignHorizontal: "CENTER" },
                      fills: [{ type: "SOLID", color: { r: 1, g: 0.4, b: 0.67 } }]
                    },
                    {
                      id: "12:37",
                      name: "static_label",
                      type: "TEXT",
                      characters: "LIVE PLAY",
                      absoluteBoundingBox: { x: 350, y: 110, width: 150, height: 30 },
                      style: { fontSize: 20 }
                    }
                  ]
                }
              }
            }
          }),
          { status: 200 }
        );
      }
      if (u.includes("/v1/images/AbCdEf123")) {
        return new Response(
          JSON.stringify({ images: { "12:35": "https://cdn.example/badge.svg" } }),
          { status: 200 }
        );
      }
      return new Response(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 80"><rect width="200" height="80" fill="#222"/></svg>`,
        { status: 200 }
      );
    });

    const imported = await importFigmaUrl({
      url: "https://www.figma.com/design/AbCdEf123/My-HUD?node-id=12-34",
      accessToken: "figd_test_token",
      assetsRoot: path.join(tmp, "assets"),
      purpose: "video_overlay",
      fetchFn: mockFetch as unknown as typeof fetch
    });

    expect(imported.template.canvas).toEqual({ width: 680, height: 240 });
    expect(imported.mappedSlots).toBe(1);
    expect(imported.exportedSvgs).toBe(1);
    expect(imported.template.layers).toHaveLength(3);
    const pp = imported.template.layers.find((l) => l.id === "stat_pp");
    expect(pp?.type === "text" ? pp.text : null).toBe("{{score.pp}}pp");
  });
});
