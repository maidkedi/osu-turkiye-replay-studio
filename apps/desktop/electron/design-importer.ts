import { spawn } from "node:child_process";
import crypto from "node:crypto";
import dns from "node:dns";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import sharp from "sharp";
import {
  extractSvgTopLevelLayers,
  inferPlaceholderFromName,
  type InferredSlot
} from "@osu-render/composer";
import { TemplateSchema, type Template, type TemplateLayer, type TemplatePurpose } from "@osu-render/contracts";
import { importFigFileOffline } from "./fig-kiwi-reader.js";

try {
  dns.setDefaultResultOrder("ipv4first");
} catch {
  // ignore
}

function sha6(buf: Buffer | string): string {
  return crypto.createHash("sha256").update(buf).digest("hex").slice(0, 6);
}

function safeStem(raw: string): string {
  const cleaned = raw
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  return cleaned.length > 0 ? cleaned : "design";
}

function makeUniqueId(base: string, used: Set<string>): string {
  const root = safeStem(base).toLowerCase();
  if (!used.has(root)) {
    used.add(root);
    return root;
  }
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${root}_${i}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  const fallback = `${root}_${Date.now()}`;
  used.add(fallback);
  return fallback;
}

function buildSlotLayer(
  slot: InferredSlot,
  id: string,
  zIndex: number,
  bounds: { x: number; y: number; width: number; height: number },
  textStyle?: { fontSize?: number; color?: string; bold?: boolean; italic?: boolean; align?: "left" | "center" | "right" }
): TemplateLayer {
  const base = {
    id,
    zIndex,
    visible: true,
    opacity: 1,
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.max(16, Math.round(bounds.width)),
    height: Math.max(16, Math.round(bounds.height)),
    skewX: 0,
    rotation: 0
  };

  switch (slot.kind) {
    case "image":
      return {
        ...base,
        type: "image",
        src: slot.token,
        mask: "circle",
        borderRadius: Math.round(Math.min(base.width, base.height) / 2),
        fit: "cover",
        borderWidth: 0,
        fallbackColor: "#252A40"
      };
    case "flag":
      return {
        ...base,
        type: "flag",
        countryCode: slot.token,
        mask: "rounded",
        borderRadius: 4,
        borderWidth: 0
      };
    case "mod_strip":
      return {
        ...base,
        type: "mod_strip",
        mods: slot.token,
        iconWidth: 56,
        iconHeight: 40,
        gap: 6,
        align: "left",
        hideNoMod: true
      };
    case "grade_icon":
      return {
        ...base,
        type: "grade_icon",
        grade: slot.token,
        fit: "contain"
      };
    case "beatmap_bg":
      return {
        ...base,
        type: "beatmap_bg",
        src: slot.token,
        blurPx: 12,
        dim: 0.45,
        vignette: 0.45,
        fallbackColor: "#141622"
      };
    case "text":
      return {
        ...base,
        type: "text",
        text: slot.token,
        fontFamily: "Segoe UI, Inter, Arial, sans-serif",
        fontSize: Math.max(10, Math.round(textStyle?.fontSize ?? 32)),
        minFontSize: 10,
        color: textStyle?.color ?? "#FFFFFF",
        bold: textStyle?.bold ?? false,
        italic: textStyle?.italic ?? false,
        align: textStyle?.align ?? "left",
        verticalAlign: "middle",
        autoShrink: true,
        hideIfEmpty: slot.token === "{{custom.message}}",
        uppercase: false
      };
  }
}

export type DesignImportResult =
  | {
      status: "imported";
      kind: "svg" | "raster" | "pdf" | "cdr" | "fig";
      layers: TemplateLayer[];
      suggestedCanvas?: { width: number; height: number };
      mappedSlots: number;
      warnings: string[];
    }
  | {
      status: "needs_conversion";
      format: "cdr" | "fig" | "pdf";
      title: string;
      message: string;
      steps: string[];
      embeddedPreview?: {
        extension: ".png" | ".svg";
        dataUrl: string;
        filePath: string;
      } | null;
    };

function runTool(cmd: string, args: string[], timeoutMs = 20_000): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { shell: false, windowsHide: true });
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      resolve(null);
    }, timeoutMs);
    child.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

function firstExistingExecutable(candidates: readonly string[]): string | null {
  for (const cand of candidates) {
    if (path.isAbsolute(cand)) {
      if (existsSync(cand)) return cand;
    } else {
      return cand;
    }
  }
  return null;
}

function getInkscapeCandidates(): string[] {
  return process.platform === "win32"
    ? [
        "C:\\Program Files\\Inkscape\\bin\\inkscape.exe",
        "C:\\Program Files (x86)\\Inkscape\\bin\\inkscape.exe",
        "inkscape"
      ]
    : ["inkscape"];
}

async function tryConvertCdrToSvg(cdrPath: string): Promise<{ svgPath: string; tool: string; tmpDir: string } | null> {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "osu-cdr-conv-"));
  const outSvg = path.join(tmpDir, "converted.svg");

  for (const bin of getInkscapeCandidates()) {
    if (path.isAbsolute(bin) && !existsSync(bin)) continue;
    const code = await runTool(
      bin,
      [cdrPath, "--export-type=svg", "--export-plain-svg", `--export-filename=${outSvg}`],
      30_000
    );
    if (code === 0 && existsSync(outSvg)) {
      return { svgPath: outSvg, tool: "Inkscape", tmpDir };
    }
  }

  const sofficeCandidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
          "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe",
          "soffice"
        ]
      : ["soffice", "libreoffice"];

  for (const bin of sofficeCandidates) {
    if (path.isAbsolute(bin) && !existsSync(bin)) continue;
    const code = await runTool(
      bin,
      ["--headless", "--convert-to", "svg", "--outdir", tmpDir, cdrPath],
      30_000
    );
    if (code === 0) {
      const files = await readdir(tmpDir).catch(() => []);
      const produced = files.find((f) => f.toLowerCase().endsWith(".svg"));
      if (produced) {
        return { svgPath: path.join(tmpDir, produced), tool: "LibreOffice", tmpDir };
      }
    }
  }

  // Optional libcdr CLI fallback
  const cdrBin = firstExistingExecutable(["cdr2xhtml"]);
  if (cdrBin) {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    return null;
  }

  await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  return null;
}

async function tryConvertPdfToPng(pdfPath: string): Promise<Buffer | null> {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "osu-pdf-conv-"));
  try {
    const outPng = path.join(tmpDir, "page.png");
    // 1. Try pdftoppm (Poppler)
    const pdftoppmCode = await runTool("pdftoppm", [
      "-png",
      "-r",
      "200",
      "-f",
      "1",
      "-l",
      "1",
      "-singlefile",
      pdfPath,
      path.join(tmpDir, "page")
    ]);
    if (pdftoppmCode === 0) {
      return await readFile(outPng).catch(() => null);
    }

    // 2. Try Inkscape CLI (check standard Windows install paths + PATH)
    for (const bin of getInkscapeCandidates()) {
      if (path.isAbsolute(bin) && !existsSync(bin)) continue;
      const inkscapeCode = await runTool(
        bin,
        [pdfPath, "--pages=1", "--export-type=png", "--export-dpi=200", `--export-filename=${outPng}`],
        30_000
      );
      if (inkscapeCode === 0) {
        const png = await readFile(outPng).catch(() => null);
        if (png) return png;
      }
    }

    return null;
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function inspectZipEmbeddedPreview(
  filePath: string
): { extension: ".png" | ".svg"; data: Buffer } | null {
  try {
    const zip = new AdmZip(filePath);
    const entries = zip.getEntries();
    const preferredNames = [
      "previews/thumbnail.png",
      "metadata/thumbnails/thumbnail.png",
      "thumbnail.png",
      "preview.png"
    ];

    for (const target of preferredNames) {
      const hit = entries.find((e) => e.entryName.replace(/\\/g, "/").toLowerCase() === target);
      if (hit && !hit.isDirectory) {
        const data = hit.getData();
        if (data.length > 0 && data.length <= 20 * 1024 * 1024) {
          return { extension: ".png", data };
        }
      }
    }

    const svgHit = entries.find(
      (e) => !e.isDirectory && e.entryName.toLowerCase().endsWith(".svg")
    );
    if (svgHit) {
      const data = svgHit.getData();
      if (data.length > 0 && data.length <= 10 * 1024 * 1024) {
        return { extension: ".svg", data };
      }
    }

    const anyPng = entries.find(
      (e) => !e.isDirectory && e.entryName.toLowerCase().endsWith(".png")
    );
    if (anyPng) {
      const data = anyPng.getData();
      if (data.length > 0 && data.length <= 20 * 1024 * 1024) {
        return { extension: ".png", data };
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function importDesignFile(options: {
  filePath: string;
  assetsRoot: string;
  baseZIndex?: number;
  existingLayerIds?: readonly string[];
  flattenSvg?: boolean;
}): Promise<DesignImportResult> {
  const ext = path.extname(options.filePath).toLowerCase();
  const framesDir = path.join(options.assetsRoot, "frames");
  await mkdir(framesDir, { recursive: true });
  const usedIds = new Set(options.existingLayerIds ?? []);
  const startZ = options.baseZIndex ?? 10;

  if (ext === ".cdr") {
    // 1. Try local Inkscape / LibreOffice automatic .cdr -> .svg conversion first.
    const converted = await tryConvertCdrToSvg(options.filePath);
    if (converted) {
      try {
        const svgResult = await importDesignFile({
          filePath: converted.svgPath,
          assetsRoot: options.assetsRoot,
          baseZIndex: startZ,
          existingLayerIds: options.existingLayerIds,
          flattenSvg: options.flattenSvg
        });
        if (svgResult.status === "imported") {
          return {
            ...svgResult,
            kind: "cdr",
            warnings: [
              `CorelDRAW .cdr dosyası yerel ${converted.tool} ile SVG'ye dönüştürülerek içe aktarıldı.`,
              ...svgResult.warnings
            ]
          };
        }
      } finally {
        await rm(converted.tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    // 2. Fallback: guide + optional embedded preview extraction.
    const embedded = inspectZipEmbeddedPreview(options.filePath);
    const mime = embedded?.extension === ".svg" ? "image/svg+xml" : "image/png";
    return {
      status: "needs_conversion",
      format: "cdr",
      title: "CorelDRAW (.cdr) doğrudan dönüştürülemedi",
      message:
        "Sistemde Inkscape veya LibreOffice bulunamadı (kuruluysa .cdr otomatik SVG'ye çevrilir). En iyi kalite için CorelDRAW'dan SVG veya PNG olarak dışa aktarın.",
      steps: [
        "Otomatik dönüştürme için Inkscape veya LibreOffice Draw kurabilirsiniz.",
        "Veya CorelDRAW'da Dosya → Dışa Aktar (Ctrl+E) ile SVG (önerilen) / şeffaf PNG kaydedip buraya yükleyin."
      ],
      embeddedPreview: embedded
        ? {
            extension: embedded.extension,
            dataUrl: `data:${mime};base64,${embedded.data.toString("base64")}`,
            filePath: options.filePath
          }
        : null
    };
  }

  if (ext === ".fig") {
    // 1. Try experimental offline fig-kiwi reader first.
    try {
      const figResult = await importFigFileOffline({
        filePath: options.filePath,
        assetsRoot: options.assetsRoot,
        baseZIndex: startZ,
        existingLayerIds: options.existingLayerIds
      });
      if (figResult.layers.length > 0) {
        return {
          status: "imported",
          kind: "fig",
          suggestedCanvas: figResult.canvas,
          layers: figResult.layers,
          mappedSlots: figResult.mappedSlots,
          warnings: figResult.warnings
        };
      }
    } catch {
      // Fall through cleanly to helpful conversion guidance & embedded thumbnail preview.
    }

    const embedded = inspectZipEmbeddedPreview(options.filePath);
    const mime = embedded?.extension === ".svg" ? "image/svg+xml" : "image/png";
    return {
      status: "needs_conversion",
      format: "fig",
      title: "Figma (.fig) yerel dosyası doğrudan ayrıştırılamadı",
      message:
        "Deneysel çevrimdışı fig-kiwi okuyucu bu dosya sürümünü çözemedi. En doğru katman aktarımı için Figma URL + Token veya SVG dışa aktarma kullanın.",
      steps: [
        "Figma'da frame'i seçip 'Copy link' ile URL alın ve Studio → Figma URL'den Çek aracını kullanın.",
        "Veya çevrimdışı için Sağ Panel → Export → SVG (veya 2x PNG) ile dışa aktarıp buraya bırakın."
      ],
      embeddedPreview: embedded
        ? {
            extension: embedded.extension,
            dataUrl: `data:${mime};base64,${embedded.data.toString("base64")}`,
            filePath: options.filePath
          }
        : null
    };
  }

  if (ext === ".pdf") {
    const convertedPng = await tryConvertPdfToPng(options.filePath);
    if (!convertedPng) {
      return {
        status: "needs_conversion",
        format: "pdf",
        title: "PDF dönüştürücü bulunamadı",
        message:
          "Bu sistemdeki sharp ikilisi yerel PDF okumayı desteklemiyor ve pdftoppm/inkscape kurulu değil.",
        steps: [
          "CorelDRAW veya Figma'dan doğrudan SVG (vektörel, önerilen) veya yüksek çözünürlüklü şeffaf PNG olarak dışa aktarın.",
          "Alternatif olarak pdftoppm (Poppler) veya Inkscape kurarsanız PDF otomatik 200 DPI PNG'ye dönüştürülür."
        ],
        embeddedPreview: null
      };
    }

    const meta = await sharp(convertedPng).metadata();
    const stem = safeStem(path.basename(options.filePath, ext));
    const fileName = `pdf_${stem}_${sha6(convertedPng)}.png`;
    await writeFile(path.join(framesDir, fileName), convertedPng);
    return {
      status: "imported",
      kind: "pdf",
      suggestedCanvas: {
        width: meta.width ?? 1280,
        height: meta.height ?? 720
      },
      mappedSlots: 0,
      warnings: [],
      layers: [
        {
          id: makeUniqueId(`pdf_${stem}`, usedIds),
          type: "static_png",
          zIndex: startZ,
          visible: true,
          opacity: 1,
          x: 0,
          y: 0,
          width: meta.width ?? 1280,
          height: meta.height ?? 720,
          skewX: 0,
          rotation: 0,
          src: `frames/${fileName}`,
          fit: "contain",
          optional: false
        }
      ]
    };
  }

  if (ext === ".svg") {
    const svgBuf = await readFile(options.filePath);
    const svgText = svgBuf.toString("utf8");
    const parsed = extractSvgTopLevelLayers(svgText);
    const stem = safeStem(path.basename(options.filePath, ext));
    const warnings: string[] = [];

    if (options.flattenSvg || parsed.layers.length <= 1) {
      const fileName = `svg_${stem}_${sha6(svgBuf)}.svg`;
      await writeFile(path.join(framesDir, fileName), svgBuf);
      return {
        status: "imported",
        kind: "svg",
        suggestedCanvas: parsed.canvas,
        mappedSlots: 0,
        warnings,
        layers: [
          {
            id: makeUniqueId(`svg_${stem}`, usedIds),
            type: "static_png",
            zIndex: startZ,
            visible: true,
            opacity: 1,
            x: 0,
            y: 0,
            width: parsed.canvas.width,
            height: parsed.canvas.height,
            skewX: 0,
            rotation: 0,
            src: `frames/${fileName}`,
            fit: "fill",
            optional: false
          }
        ]
      };
    }

    const layers: TemplateLayer[] = [];
    let mappedSlots = 0;

    for (let i = 0; i < parsed.layers.length; i += 1) {
      const item = parsed.layers[i];
      const slot = inferPlaceholderFromName(item.name);
      const id = makeUniqueId(item.id, usedIds);
      const zIndex = startZ + i;

      if (slot) {
        mappedSlots += 1;
        layers.push(
          buildSlotLayer(slot, id, zIndex, item, {
            fontSize: item.fontSize,
            color: item.fill
          })
        );
        continue;
      }

      if (item.kind === "text" && item.textContent) {
        layers.push({
          id,
          type: "text",
          zIndex,
          visible: true,
          opacity: 1,
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
          skewX: 0,
          rotation: 0,
          text: item.textContent,
          fontFamily: "Segoe UI, Inter, Arial, sans-serif",
          fontSize: item.fontSize ?? 28,
          minFontSize: 10,
          color: item.fill ?? "#FFFFFF",
          bold: false,
          italic: false,
          align: "left",
          verticalAlign: "middle",
          autoShrink: true,
          hideIfEmpty: false,
          uppercase: false
        });
        continue;
      }

      if (item.svgMarkup) {
        const fragBuf = Buffer.from(item.svgMarkup, "utf8");
        const fragFile = `svg_${stem}_${id}_${sha6(fragBuf)}.svg`;
        await writeFile(path.join(framesDir, fragFile), fragBuf);
        layers.push({
          id,
          type: "static_png",
          zIndex,
          visible: true,
          opacity: 1,
          x: 0,
          y: 0,
          width: parsed.canvas.width,
          height: parsed.canvas.height,
          skewX: 0,
          rotation: 0,
          src: `frames/${fragFile}`,
          fit: "fill",
          optional: false
        });
      }
    }

    return {
      status: "imported",
      kind: "svg",
      suggestedCanvas: parsed.canvas,
      mappedSlots,
      warnings,
      layers
    };
  }

  if ([".png", ".webp", ".jpg", ".jpeg"].includes(ext)) {
    const rawBuf = await readFile(options.filePath);
    const meta = await sharp(rawBuf).metadata();
    const stem = safeStem(path.basename(options.filePath, ext));
    const fileName = `design_${stem}_${sha6(rawBuf)}${ext}`;
    await writeFile(path.join(framesDir, fileName), rawBuf);
    const w = meta.width ?? 1280;
    const h = meta.height ?? 720;
    return {
      status: "imported",
      kind: "raster",
      suggestedCanvas: { width: w, height: h },
      mappedSlots: 0,
      warnings: [],
      layers: [
        {
          id: makeUniqueId(`img_${stem}`, usedIds),
          type: "static_png",
          zIndex: startZ,
          visible: true,
          opacity: 1,
          x: 0,
          y: 0,
          width: w,
          height: h,
          skewX: 0,
          rotation: 0,
          src: `frames/${fileName}`,
          fit: "fill",
          optional: false
        }
      ]
    };
  }

  throw new Error(`Desteklenmeyen tasarım dosya uzantısı: ${ext}`);
}

export async function importEmbeddedPreviewLayer(options: {
  sourceFilePath: string;
  assetsRoot: string;
  zIndex: number;
  existingLayerIds?: readonly string[];
}): Promise<TemplateLayer> {
  const embedded = inspectZipEmbeddedPreview(options.sourceFilePath);
  if (!embedded) {
    throw new Error("Dosya içinde gömülü önizleme görseli bulunamadı.");
  }
  const framesDir = path.join(options.assetsRoot, "frames");
  await mkdir(framesDir, { recursive: true });
  const stem = safeStem(path.basename(options.sourceFilePath, path.extname(options.sourceFilePath)));
  const fileName = `preview_${stem}_${sha6(embedded.data)}${embedded.extension}`;
  await writeFile(path.join(framesDir, fileName), embedded.data);
  const used = new Set(options.existingLayerIds ?? []);
  const meta = await sharp(embedded.data).metadata().catch(() => ({ width: 1280, height: 720 }));
  return {
    id: makeUniqueId(`preview_${stem}`, used),
    type: "static_png",
    zIndex: options.zIndex,
    visible: true,
    opacity: 1,
    x: 0,
    y: 0,
    width: meta.width ?? 1280,
    height: meta.height ?? 720,
    skewX: 0,
    rotation: 0,
    src: `frames/${fileName}`,
    fit: "contain",
    optional: false
  };
}

export function parseFigmaUrl(rawUrl: string): { fileKey: string; nodeId: string | null } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Geçersiz Figma URL'si.");
  }
  if (!/(^|\.)figma\.com$/i.test(parsed.hostname)) {
    throw new Error("URL bir figma.com bağlantısı olmalıdır.");
  }

  const match = parsed.pathname.match(/\/(?:design|file)\/([a-zA-Z0-9]+)/);
  if (!match || !match[1]) {
    throw new Error("Figma URL'sinde fileKey bulunamadı (/design/<key>/... veya /file/<key>/...).");
  }

  const rawNode = parsed.searchParams.get("node-id");
  const nodeId = rawNode ? rawNode.replace(/-/g, ":").trim() : null;
  return { fileKey: match[1], nodeId: nodeId && nodeId.length > 0 ? nodeId : null };
}

interface FigmaColor {
  r: number;
  g: number;
  b: number;
  a?: number;
}

interface FigmaNode {
  id: string;
  name: string;
  type: string;
  visible?: boolean;
  opacity?: number;
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number };
  characters?: string;
  style?: {
    fontSize?: number;
    fontWeight?: number;
    italic?: boolean;
    textAlignHorizontal?: string;
  };
  fills?: Array<{ type?: string; visible?: boolean; color?: FigmaColor }>;
  children?: FigmaNode[];
}

function figmaColorToCss(fills?: FigmaNode["fills"]): string | undefined {
  if (!Array.isArray(fills)) return undefined;
  const solid = fills.find((f) => f.type === "SOLID" && f.visible !== false && f.color);
  if (!solid?.color) return undefined;
  const r = Math.round(Math.min(1, Math.max(0, solid.color.r)) * 255);
  const g = Math.round(Math.min(1, Math.max(0, solid.color.g)) * 255);
  const b = Math.round(Math.min(1, Math.max(0, solid.color.b)) * 255);
  const a = solid.color.a ?? 1;
  if (a >= 0.999) {
    return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
  }
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(2)})`;
}

export async function importFigmaUrl(options: {
  url: string;
  accessToken: string;
  assetsRoot: string;
  purpose: TemplatePurpose;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<{
  template: Template;
  mappedSlots: number;
  exportedSvgs: number;
  warnings: string[];
}> {
  const token = options.accessToken.trim();
  if (!token) {
    throw new Error("Figma Personal Access Token gerekli.");
  }

  const { fileKey, nodeId } = parseFigmaUrl(options.url);
  const fetcher = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const headers = { "X-Figma-Token": token, Accept: "application/json" };

  let rootFrame: FigmaNode | null = null;
  if (nodeId) {
    const res = await fetcher(
      `https://api.figma.com/v1/files/${encodeURIComponent(fileKey)}/nodes?ids=${encodeURIComponent(nodeId)}`,
      { headers, signal: AbortSignal.timeout(timeoutMs) }
    );
    if (!res.ok) {
      throw new Error(`Figma API hatası (${res.status}): Frame alınamadı.`);
    }
    const payload = (await res.json()) as {
      nodes?: Record<string, { document?: FigmaNode }>;
    };
    rootFrame = payload.nodes?.[nodeId]?.document ?? null;
  } else {
    const res = await fetcher(
      `https://api.figma.com/v1/files/${encodeURIComponent(fileKey)}?depth=3`,
      { headers, signal: AbortSignal.timeout(timeoutMs) }
    );
    if (!res.ok) {
      throw new Error(`Figma API hatası (${res.status}): Dosya alınamadı.`);
    }
    const payload = (await res.json()) as { document?: FigmaNode };
    const firstPage = payload.document?.children?.[0];
    rootFrame = firstPage?.children?.[0] ?? null;
  }

  if (!rootFrame) {
    throw new Error("Figma dosyasında içe aktarılacak uygun Frame bulunamadı.");
  }

  const frameBox = rootFrame.absoluteBoundingBox ?? { x: 0, y: 0, width: 1280, height: 720 };
  const canvasWidth = Math.max(64, Math.round(frameBox.width));
  const canvasHeight = Math.max(64, Math.round(frameBox.height));

  const children = (rootFrame.children ?? []).filter((c) => c.visible !== false);
  const usedIds = new Set<string>();
  const layers: TemplateLayer[] = [];
  const vectorNodesToExport: Array<{ node: FigmaNode; id: string; zIndex: number }> = [];
  const warnings: string[] = [];
  let mappedSlots = 0;

  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    const box = child.absoluteBoundingBox;
    if (!box) continue;
    const bounds = {
      x: box.x - frameBox.x,
      y: box.y - frameBox.y,
      width: box.width,
      height: box.height
    };
    const id = makeUniqueId(child.name || child.id, usedIds);
    const slot = inferPlaceholderFromName(child.name);

    if (slot) {
      mappedSlots += 1;
      const alignRaw = child.style?.textAlignHorizontal?.toLowerCase();
      const align = alignRaw === "center" ? "center" : alignRaw === "right" ? "right" : "left";
      layers.push(
        buildSlotLayer(slot, id, i, bounds, {
          fontSize: child.style?.fontSize,
          color: figmaColorToCss(child.fills),
          bold: (child.style?.fontWeight ?? 400) >= 600,
          italic: Boolean(child.style?.italic),
          align
        })
      );
      continue;
    }

    if (child.type === "TEXT" && child.characters && child.characters.trim().length > 0) {
      const alignRaw = child.style?.textAlignHorizontal?.toLowerCase();
      const align = alignRaw === "center" ? "center" : alignRaw === "right" ? "right" : "left";
      layers.push({
        id,
        type: "text",
        zIndex: i,
        visible: true,
        opacity: child.opacity ?? 1,
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.max(16, Math.round(bounds.width)),
        height: Math.max(16, Math.round(bounds.height)),
        skewX: 0,
        rotation: 0,
        text: child.characters,
        fontFamily: "Segoe UI, Inter, Arial, sans-serif",
        fontSize: Math.max(10, Math.round(child.style?.fontSize ?? 28)),
        minFontSize: 10,
        color: figmaColorToCss(child.fills) ?? "#FFFFFF",
        bold: (child.style?.fontWeight ?? 400) >= 600,
        italic: Boolean(child.style?.italic),
        align,
        verticalAlign: "middle",
        autoShrink: true,
        hideIfEmpty: false,
        uppercase: false
      });
      continue;
    }

    vectorNodesToExport.push({ node: child, id, zIndex: i });
  }

  let exportedSvgs = 0;
  if (vectorNodesToExport.length > 0) {
    const idsParam = vectorNodesToExport.map((v) => v.node.id).join(",");
    const framesDir = path.join(options.assetsRoot, "frames");
    await mkdir(framesDir, { recursive: true });

    const imgRes = await fetcher(
      `https://api.figma.com/v1/images/${encodeURIComponent(fileKey)}?ids=${encodeURIComponent(idsParam)}&format=svg`,
      { headers, signal: AbortSignal.timeout(timeoutMs) }
    );
    const imagesMap = imgRes.ok
      ? ((await imgRes.json()) as { images?: Record<string, string | null> }).images ?? {}
      : {};

    for (const item of vectorNodesToExport) {
      const exportUrl = imagesMap[item.node.id];
      const box = item.node.absoluteBoundingBox!;
      if (!exportUrl) {
        warnings.push(`Figma düğümü dışa aktarılamadı: ${item.node.name}`);
        continue;
      }
      try {
        const assetRes = await fetcher(exportUrl, { signal: AbortSignal.timeout(timeoutMs) });
        if (!assetRes.ok) {
          warnings.push(`Figma görseli indirilemedi: ${item.node.name} (${assetRes.status})`);
          continue;
        }
        const buf = Buffer.from(await assetRes.arrayBuffer());
        if (buf.length === 0) continue;
        const isSvg = buf.subarray(0, 200).toString("utf8").includes("<svg");
        const ext = isSvg ? ".svg" : ".png";
        const fileName = `figma_${item.id}_${sha6(buf)}${ext}`;
        await writeFile(path.join(framesDir, fileName), buf);
        exportedSvgs += 1;
        layers.push({
          id: item.id,
          type: "static_png",
          zIndex: item.zIndex,
          visible: true,
          opacity: item.node.opacity ?? 1,
          x: Math.round(box.x - frameBox.x),
          y: Math.round(box.y - frameBox.y),
          width: Math.max(8, Math.round(box.width)),
          height: Math.max(8, Math.round(box.height)),
          skewX: 0,
          rotation: 0,
          src: `frames/${fileName}`,
          fit: "fill",
          optional: false
        });
      } catch {
        warnings.push(`Figma varlığı zaman aşımına uğradı: ${item.node.name}`);
      }
    }
  }

  layers.sort((a, b) => a.zIndex - b.zIndex);

  const templateId = safeStem(`figma_${rootFrame.name}_${fileKey.slice(0, 6)}`).toLowerCase();
  const template = TemplateSchema.parse({
    id: templateId,
    name: rootFrame.name || `Figma ${fileKey.slice(0, 6)}`,
    purpose: options.purpose,
    canvas: { width: canvasWidth, height: canvasHeight },
    referenceResolution: { width: canvasWidth, height: canvasHeight },
    layers
  });

  return { template, mappedSlots, exportedSvgs, warnings };
}
