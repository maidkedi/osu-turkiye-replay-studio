import crypto from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import AdmZip from "adm-zip";
import { decompress as zstdDecompress } from "fzstd";
import { ByteBuffer, compileSchema, decodeBinarySchema } from "kiwi-schema";
import sharp from "sharp";
import { inferPlaceholderFromName } from "@osu-render/composer";
import type { TemplateLayer } from "@osu-render/contracts";

interface FigGuid {
  sessionID?: number;
  localID?: number;
}

interface FigPaint {
  type?: string;
  visible?: boolean;
  opacity?: number;
  color?: { r: number; g: number; b: number; a?: number };
  image?: { hash?: Uint8Array | number[] };
}

interface FigNodeChange {
  guid?: FigGuid;
  parentIndex?: { guid?: FigGuid; position?: string };
  type?: string;
  name?: string;
  visible?: boolean;
  opacity?: number;
  size?: { x?: number; y?: number };
  transform?: {
    m00?: number;
    m01?: number;
    m02?: number;
    m10?: number;
    m11?: number;
    m12?: number;
  };
  fillPaints?: FigPaint[];
  strokePaints?: FigPaint[];
  strokeWeight?: number;
  cornerRadius?: number;
  textData?: { characters?: string };
  fontSize?: number;
  textAlignHorizontal?: string;
  fontName?: { style?: string };
}

interface FigMessage {
  nodeChanges?: FigNodeChange[];
}

const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];

function isZstd(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === ZSTD_MAGIC[0] &&
    bytes[1] === ZSTD_MAGIC[1] &&
    bytes[2] === ZSTD_MAGIC[2] &&
    bytes[3] === ZSTD_MAGIC[3]
  );
}

function decompressChunk(bytes: Uint8Array): Uint8Array {
  if (isZstd(bytes)) {
    return zstdDecompress(bytes);
  }
  try {
    return zlib.inflateRawSync(bytes);
  } catch {
    try {
      return zlib.inflateSync(bytes);
    } catch {
      return bytes;
    }
  }
}

function guidKey(guid?: FigGuid): string {
  if (!guid) return "";
  return `${guid.sessionID ?? 0}:${guid.localID ?? 0}`;
}

function hashToHex(hash?: Uint8Array | number[]): string | null {
  if (!hash || hash.length === 0) return null;
  const arr = hash instanceof Uint8Array ? hash : Uint8Array.from(hash);
  return Buffer.from(arr).toString("hex").toLowerCase();
}

function safeId(raw: string, used: Set<string>, fallback: string): string {
  const stem = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 36) || fallback;
  if (!used.has(stem)) {
    used.add(stem);
    return stem;
  }
  for (let i = 2; i < 1000; i += 1) {
    const cand = `${stem}_${i}`;
    if (!used.has(cand)) {
      used.add(cand);
      return cand;
    }
  }
  const unique = `${stem}_${Date.now()}`;
  used.add(unique);
  return unique;
}

function paintToCss(paints?: FigPaint[]): string | undefined {
  if (!Array.isArray(paints)) return undefined;
  const solid = paints.find((p) => p.type === "SOLID" && p.visible !== false && p.color);
  if (!solid?.color) return undefined;
  const r = Math.round(Math.min(1, Math.max(0, solid.color.r)) * 255);
  const g = Math.round(Math.min(1, Math.max(0, solid.color.g)) * 255);
  const b = Math.round(Math.min(1, Math.max(0, solid.color.b)) * 255);
  const a = (solid.color.a ?? 1) * (solid.opacity ?? 1);
  if (a >= 0.999) {
    return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
  }
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(2)})`;
}

export function decodeFigKiwiBuffer(canvasFigBytes: Uint8Array): FigMessage {
  const buf = Buffer.from(canvasFigBytes.buffer, canvasFigBytes.byteOffset, canvasFigBytes.byteLength);
  if (buf.length < 20) {
    throw new Error("Geçersiz fig-kiwi dosyası (çok kısa).");
  }

  const magic = buf.subarray(0, 8).toString("ascii");
  if (magic !== "fig-kiwi" && magic !== "fig-jam." && magic !== "fig-deck") {
    throw new Error(`Desteklenmeyen Figma başlığı: "${magic}".`);
  }

  let offset = 12; // 8-byte magic + 4-byte uint32 version
  const chunks: Uint8Array[] = [];
  while (offset + 4 <= buf.length) {
    const chunkLen = buf.readUInt32LE(offset);
    offset += 4;
    if (chunkLen === 0 || offset + chunkLen > buf.length) {
      throw new Error("Bozuk fig-kiwi chunk boyutu.");
    }
    chunks.push(buf.subarray(offset, offset + chunkLen));
    offset += chunkLen;
    if (chunks.length >= 2) break;
  }

  if (chunks.length < 2) {
    throw new Error("fig-kiwi içinde şema veya veri chunk'ı eksik.");
  }

  const schemaBytes = decompressChunk(chunks[0]);
  const dataBytes = decompressChunk(chunks[1]);

  const schema = decodeBinarySchema(new ByteBuffer(schemaBytes));
  const compiled = compileSchema(schema) as { decodeMessage: (b: Uint8Array) => FigMessage };
  return compiled.decodeMessage(dataBytes);
}

export function extractFigArchive(fileBuffer: Buffer): {
  canvasFig: Uint8Array;
  images: Map<string, Buffer>;
} {
  const images = new Map<string, Buffer>();
  // Direct fig-kiwi binary without ZIP wrapper
  if (fileBuffer.length >= 8 && fileBuffer.subarray(0, 8).toString("ascii") === "fig-kiwi") {
    return { canvasFig: fileBuffer, images };
  }

  const zip = new AdmZip(fileBuffer);
  const canvasEntry = zip.getEntry("canvas.fig");
  if (!canvasEntry) {
    throw new Error(".fig arşivinde canvas.fig bulunamadı.");
  }

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const norm = entry.entryName.replace(/\\/g, "/").toLowerCase();
    if (norm.startsWith("images/")) {
      const hash = path.posix.basename(norm);
      const data = entry.getData();
      if (hash.length >= 16 && data.length > 0 && data.length <= 20 * 1024 * 1024) {
        images.set(hash, data);
      }
    }
  }

  return { canvasFig: canvasEntry.getData(), images };
}

export interface OfflineFigImportResult {
  canvas: { width: number; height: number };
  layers: TemplateLayer[];
  mappedSlots: number;
  embeddedImagesImported: number;
  warnings: string[];
}

export async function importFigFileOffline(options: {
  filePath: string;
  assetsRoot: string;
  baseZIndex?: number;
  existingLayerIds?: readonly string[];
}): Promise<OfflineFigImportResult> {
  const fileBuf = await readFile(options.filePath);
  const { canvasFig, images } = extractFigArchive(fileBuf);
  const message = decodeFigKiwiBuffer(canvasFig);
  const nodes = Array.isArray(message.nodeChanges) ? message.nodeChanges : [];
  if (nodes.length === 0) {
    throw new Error(".fig dosyasında düğüm bulunamadı.");
  }

  // Group children by parent guid.
  const childrenByParent = new Map<string, FigNodeChange[]>();
  for (const node of nodes) {
    if (node.visible === false) continue;
    const parentKey = guidKey(node.parentIndex?.guid);
    if (!parentKey) continue;
    const list = childrenByParent.get(parentKey) ?? [];
    list.push(node);
    childrenByParent.set(parentKey, list);
  }

  // Pick the best root FRAME (prefer one with children and positive size).
  const candidateFrames = nodes.filter(
    (n) =>
      n.type === "FRAME" &&
      n.visible !== false &&
      (n.size?.x ?? 0) >= 64 &&
      (n.size?.y ?? 0) >= 64
  );
  candidateFrames.sort((a, b) => {
    const aCount = (childrenByParent.get(guidKey(a.guid)) ?? []).length;
    const bCount = (childrenByParent.get(guidKey(b.guid)) ?? []).length;
    if (bCount !== aCount) return bCount - aCount;
    return (b.size?.x ?? 0) * (b.size?.y ?? 0) - (a.size?.x ?? 0) * (a.size?.y ?? 0);
  });

  const rootFrame = candidateFrames[0] ?? null;
  if (!rootFrame) {
    throw new Error(".fig dosyasında uygun FRAME düğümü bulunamadı.");
  }

  const canvas = {
    width: Math.max(64, Math.round(rootFrame.size?.x ?? 1280)),
    height: Math.max(64, Math.round(rootFrame.size?.y ?? 720))
  };

  const directChildren = (childrenByParent.get(guidKey(rootFrame.guid)) ?? []).sort((a, b) =>
    (a.parentIndex?.position ?? "").localeCompare(b.parentIndex?.position ?? "")
  );

  const framesDir = path.join(options.assetsRoot, "frames");
  await mkdir(framesDir, { recursive: true });
  const usedIds = new Set(options.existingLayerIds ?? []);
  const startZ = options.baseZIndex ?? 10;

  const layers: TemplateLayer[] = [];
  const warnings: string[] = [
    "Deneysel çevrimdışı .fig okuyucu kullanıldı: karmaşık vektör/blur/auto-layout efektleri birebir çıkmayabilir. Tam doğruluk için Figma URL + Token veya SVG dışa aktarım önerilir."
  ];
  let mappedSlots = 0;
  let embeddedImagesImported = 0;

  for (let i = 0; i < directChildren.length; i += 1) {
    const child = directChildren[i];
    const x = Math.round(child.transform?.m02 ?? 0);
    const y = Math.round(child.transform?.m12 ?? 0);
    const width = Math.max(12, Math.round(child.size?.x ?? 100));
    const height = Math.max(12, Math.round(child.size?.y ?? 40));
    const opacity =
      typeof child.opacity === "number" && Number.isFinite(child.opacity)
        ? Math.min(1, Math.max(0, child.opacity))
        : 1;
    const rawName = child.name ?? `${child.type ?? "layer"}_${i + 1}`;
    const id = safeId(rawName, usedIds, `fig_${i + 1}`);
    const zIndex = startZ + i;
    const slot = inferPlaceholderFromName(rawName);
    const fillColor = paintToCss(child.fillPaints) ?? "#FFFFFF";
    const fontStyle = child.fontName?.style?.toLowerCase() ?? "";
    const alignRaw = child.textAlignHorizontal?.toLowerCase();
    const align = alignRaw === "center" ? "center" : alignRaw === "right" ? "right" : "left";

    if (slot) {
      mappedSlots += 1;
      switch (slot.kind) {
        case "image":
          layers.push({
            id, type: "image", zIndex, visible: true, opacity, x, y, width, height, skewX: 0, rotation: 0,
            src: slot.token, mask: "circle", borderRadius: Math.round(Math.min(width, height) / 2),
            fit: "cover", borderWidth: 0, fallbackColor: "#252A40"
          });
          break;
        case "flag":
          layers.push({
            id, type: "flag", zIndex, visible: true, opacity, x, y, width, height, skewX: 0, rotation: 0,
            countryCode: slot.token, mask: "rounded", borderRadius: 4, borderWidth: 0
          });
          break;
        case "mod_strip":
          layers.push({
            id, type: "mod_strip", zIndex, visible: true, opacity, x, y, width, height, skewX: 0, rotation: 0,
            mods: slot.token, iconWidth: 56, iconHeight: 40, gap: 6, align: "left", hideNoMod: true
          });
          break;
        case "grade_icon":
          layers.push({
            id, type: "grade_icon", zIndex, visible: true, opacity, x, y, width, height, skewX: 0, rotation: 0,
            grade: slot.token, fit: "contain"
          });
          break;
        case "beatmap_bg":
          layers.push({
            id, type: "beatmap_bg", zIndex, visible: true, opacity, x, y, width, height, skewX: 0, rotation: 0,
            src: slot.token, blurPx: 12, dim: 0.45, vignette: 0.45, fallbackColor: "#141622"
          });
          break;
        case "text":
          layers.push({
            id, type: "text", zIndex, visible: true, opacity, x, y, width, height, skewX: 0, rotation: 0,
            text: slot.token, fontFamily: "Segoe UI, Inter, Arial, sans-serif",
            fontSize: Math.max(10, Math.round(child.fontSize ?? 32)), minFontSize: 10,
            color: fillColor, bold: fontStyle.includes("bold"), italic: fontStyle.includes("italic"),
            align, verticalAlign: "middle", autoShrink: true,
            hideIfEmpty: slot.token === "{{custom.message}}", uppercase: false
          });
          break;
      }
      continue;
    }

    // Check embedded image fill
    const imgPaint = child.fillPaints?.find((p) => p.type === "IMAGE" && p.visible !== false);
    const imgHash = hashToHex(imgPaint?.image?.hash);
    if (imgHash && images.has(imgHash)) {
      const imgBuf = images.get(imgHash)!;
      const meta = await sharp(imgBuf).metadata().catch(() => null);
      const ext = meta?.format === "jpeg" ? ".jpg" : meta?.format === "webp" ? ".webp" : ".png";
      const fileName = `figimg_${id}_${crypto.createHash("sha256").update(imgBuf).digest("hex").slice(0, 6)}${ext}`;
      await writeFile(path.join(framesDir, fileName), imgBuf);
      embeddedImagesImported += 1;
      layers.push({
        id, type: "static_png", zIndex, visible: true, opacity, x, y, width, height, skewX: 0, rotation: 0,
        src: `frames/${fileName}`, fit: "cover", optional: false
      });
      continue;
    }

    if (child.type === "TEXT" && child.textData?.characters?.trim()) {
      layers.push({
        id, type: "text", zIndex, visible: true, opacity, x, y, width, height, skewX: 0, rotation: 0,
        text: child.textData.characters, fontFamily: "Segoe UI, Inter, Arial, sans-serif",
        fontSize: Math.max(10, Math.round(child.fontSize ?? 28)), minFontSize: 10,
        color: fillColor, bold: fontStyle.includes("bold"), italic: fontStyle.includes("italic"),
        align, verticalAlign: "middle", autoShrink: true, hideIfEmpty: false, uppercase: false
      });
      continue;
    }

    // Basic geometric shape fallback rendered as clean native SVG fragment.
    if (
      (child.type === "RECTANGLE" || child.type === "ROUNDED_RECTANGLE" || child.type === "ELLIPSE") &&
      paintToCss(child.fillPaints)
    ) {
      const fill = paintToCss(child.fillPaints)!;
      const rx = Math.max(0, Math.round(child.cornerRadius ?? 0));
      const shape =
        child.type === "ELLIPSE"
          ? `<ellipse cx="${width / 2}" cy="${height / 2}" rx="${width / 2}" ry="${height / 2}" fill="${fill}"/>`
          : `<rect width="${width}" height="${height}" rx="${rx}" fill="${fill}"/>`;
      const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${shape}</svg>`;
      const svgBuf = Buffer.from(svgMarkup, "utf8");
      const fileName = `figshape_${id}_${crypto.createHash("sha256").update(svgBuf).digest("hex").slice(0, 6)}.svg`;
      await writeFile(path.join(framesDir, fileName), svgBuf);
      layers.push({
        id, type: "static_png", zIndex, visible: true, opacity, x, y, width, height, skewX: 0, rotation: 0,
        src: `frames/${fileName}`, fit: "fill", optional: false
      });
    }
  }

  return { canvas, layers, mappedSlots, embeddedImagesImported, warnings };
}
