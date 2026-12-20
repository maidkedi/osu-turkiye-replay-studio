import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import AdmZip from "adm-zip";
import { compileSchema, encodeBinarySchema, parseSchema } from "kiwi-schema";
import { afterEach, describe, expect, it } from "vitest";
import { importDesignFile } from "./design-importer.js";
import { decodeFigKiwiBuffer, importFigFileOffline } from "./fig-kiwi-reader.js";

const PNG_1X1 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4" +
    "890000000a49444154789c63000100000500019d" +
    "0000000049454e44ae426082",
  "hex"
);

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

function buildSyntheticFigZip(imgHashHex: string, imgBytes: Buffer): Buffer {
  const schemaDef = parseSchema(`
    struct GUID { uint sessionID; uint localID; }
    struct Vector { float x; float y; }
    struct Matrix { float m00; float m01; float m02; float m10; float m11; float m12; }
    struct Color { float r; float g; float b; float a; }
    struct Image { byte[] hash; }
    message Paint {
      string type = 1;
      bool visible = 2;
      float opacity = 3;
      Color color = 4;
      Image image = 5;
    }
    struct ParentIndex { GUID guid; string position; }
    struct TextData { string characters; }
    struct FontName { string style; }
    message NodeChange {
      GUID guid = 1;
      ParentIndex parentIndex = 2;
      string type = 3;
      string name = 4;
      bool visible = 5;
      float opacity = 6;
      Vector size = 7;
      Matrix transform = 8;
      Paint[] fillPaints = 9;
      float cornerRadius = 10;
      TextData textData = 11;
      float fontSize = 12;
      string textAlignHorizontal = 13;
      FontName fontName = 14;
    }
    message Message {
      NodeChange[] nodeChanges = 1;
    }
  `);

  const compiled = compileSchema(schemaDef) as { encodeMessage: (msg: unknown) => Uint8Array };
  const imgHashBytes = Uint8Array.from(Buffer.from(imgHashHex, "hex"));

  const encodedMsg = compiled.encodeMessage({
    nodeChanges: [
      {
        guid: { sessionID: 0, localID: 1 },
        type: "FRAME",
        name: "OSU HUD",
        visible: true,
        opacity: 1,
        size: { x: 680, y: 240 },
        transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 }
      },
      {
        guid: { sessionID: 0, localID: 2 },
        parentIndex: { guid: { sessionID: 0, localID: 1 }, position: "a" },
        type: "ROUNDED_RECTANGLE",
        name: "card_panel",
        visible: true,
        opacity: 0.9,
        size: { x: 640, y: 200 },
        transform: { m00: 1, m01: 0, m02: 20, m10: 0, m11: 1, m12: 20 },
        fillPaints: [{ type: "SOLID", visible: true, opacity: 1, color: { r: 0.08, g: 0.1, b: 0.16, a: 1 } }],
        cornerRadius: 16
      },
      {
        guid: { sessionID: 0, localID: 3 },
        parentIndex: { guid: { sessionID: 0, localID: 1 }, position: "b" },
        type: "TEXT",
        name: "stat_pp",
        visible: true,
        opacity: 1,
        size: { x: 180, y: 48 },
        transform: { m00: 1, m01: 0, m02: 40, m10: 0, m11: 1, m12: 80 },
        fillPaints: [{ type: "SOLID", visible: true, opacity: 1, color: { r: 1, g: 0.4, b: 0.67, a: 1 } }],
        textData: { characters: "900pp" },
        fontSize: 38,
        textAlignHorizontal: "CENTER",
        fontName: { style: "Bold" }
      },
      {
        guid: { sessionID: 0, localID: 4 },
        parentIndex: { guid: { sessionID: 0, localID: 1 }, position: "c" },
        type: "RECTANGLE",
        name: "custom_banner",
        visible: true,
        opacity: 1,
        size: { x: 120, y: 120 },
        transform: { m00: 1, m01: 0, m02: 500, m10: 0, m11: 1, m12: 60 },
        fillPaints: [{ type: "IMAGE", visible: true, opacity: 1, image: { hash: imgHashBytes } }]
      }
    ]
  });

  const schemaCompressed = zlib.deflateRawSync(encodeBinarySchema(schemaDef));
  const dataCompressed = zlib.deflateRawSync(encodedMsg);

  const header = Buffer.alloc(12);
  header.write("fig-kiwi", 0, "ascii");
  header.writeUInt32LE(15, 8);

  const len0 = Buffer.alloc(4);
  len0.writeUInt32LE(schemaCompressed.length, 0);
  const len1 = Buffer.alloc(4);
  len1.writeUInt32LE(dataCompressed.length, 0);

  const canvasFig = Buffer.concat([header, len0, schemaCompressed, len1, dataCompressed]);

  const zip = new AdmZip();
  zip.addFile("canvas.fig", canvasFig);
  zip.addFile(`images/${imgHashHex}`, imgBytes);
  return zip.toBuffer();
}

describe("offline .fig Kiwi reader", () => {
  it("decodes synthetic fig-kiwi archive, maps slots, exports shapes as SVG, and extracts embedded images", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "fig-kiwi-test-"));
    tempDirs.push(tmp);
    const imgHash = "0123456789abcdef0123456789abcdef";
    const figBytes = buildSyntheticFigZip(imgHash, PNG_1X1);
    const figPath = path.join(tmp, "hud.fig");
    await fs.writeFile(figPath, figBytes);

    const res = await importFigFileOffline({
      filePath: figPath,
      assetsRoot: path.join(tmp, "assets")
    });

    expect(res.canvas).toEqual({ width: 680, height: 240 });
    expect(res.layers).toHaveLength(3);
    expect(res.mappedSlots).toBe(1);
    expect(res.embeddedImagesImported).toBe(1);

    const card = res.layers.find((l) => l.id === "card_panel");
    expect(card?.type).toBe("static_png");
    expect(card?.type === "static_png" ? card.src.endsWith(".svg") : false).toBe(true);

    const pp = res.layers.find((l) => l.id === "stat_pp");
    expect(pp?.type === "text" ? pp.text : null).toBe("{{score.pp}}pp");
    expect(pp?.type === "text" ? pp.bold : false).toBe(true);

    const banner = res.layers.find((l) => l.id === "custom_banner");
    expect(banner?.type).toBe("static_png");
    expect(banner?.type === "static_png" ? banner.src.endsWith(".png") : false).toBe(true);

    // Verify importDesignFile dispatches .fig to offline reader cleanly.
    const viaImporter = await importDesignFile({
      filePath: figPath,
      assetsRoot: path.join(tmp, "assets2")
    });
    expect(viaImporter.status).toBe("imported");
    if (viaImporter.status === "imported") {
      expect(viaImporter.kind).toBe("fig");
      expect(viaImporter.warnings.length).toBeGreaterThan(0);
    }
  });

  it("rejects invalid fig-kiwi headers cleanly", () => {
    expect(() => decodeFigKiwiBuffer(Buffer.from("not-a-fig-file-at-all-123456"))).toThrow();
  });
});
