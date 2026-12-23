import crypto from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import AdmZip from "adm-zip";
import {
  TemplateBundleManifestSchema,
  TemplateSchema,
  type Template,
  type TemplateBundleManifest
} from "@osu-render/contracts";

const ALLOWED_ASSET_EXTENSIONS = new Set([
  ".png",
  ".webp",
  ".jpg",
  ".jpeg",
  ".svg",
  ".ttf",
  ".otf",
  ".woff",
  ".woff2"
]);

const MAX_ENTRY_BYTES = 30 * 1024 * 1024;
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;

function sha256Hex(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function isInside(targetPath: string, rootDir: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(rootDir);
  if (process.platform === "win32") {
    const t = resolvedTarget.toLowerCase();
    const r = resolvedRoot.toLowerCase();
    return t === r || t.startsWith(r + path.sep);
  }
  return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + path.sep);
}

function sanitizeZipRelative(raw: string): string | null {
  const normalized = raw.replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!normalized || normalized.includes("\0")) return null;
  const segments = normalized.split("/").filter((s) => s.length > 0 && s !== ".");
  if (segments.length === 0 || segments.some((s) => s === "..")) return null;
  return segments.join("/");
}

function sanitizeId(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned.length > 0 ? cleaned : "imported_template";
}

function resolveTemplateAssetOnDisk(
  rawSrc: string,
  assetsRoot: string,
  workspaceRoot: string
): { diskPath: string; bundleRel: string } | null {
  const trimmed = rawSrc.trim();
  if (!trimmed || trimmed.includes("{{")) {
    return null;
  }

  const ext = path.extname(trimmed).toLowerCase();
  if (!ALLOWED_ASSET_EXTENSIONS.has(ext)) {
    return null;
  }

  const candidates = path.isAbsolute(trimmed)
    ? [trimmed]
    : [path.resolve(workspaceRoot, trimmed), path.resolve(assetsRoot, trimmed)];

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    if (isInside(candidate, assetsRoot)) {
      const rel = path.relative(assetsRoot, candidate).replace(/\\/g, "/");
      const safeRel = sanitizeZipRelative(rel);
      if (safeRel) {
        return { diskPath: candidate, bundleRel: safeRel };
      }
    }
  }
  return null;
}

export interface ExportBundleOptions {
  template: Template;
  assetsRoot: string;
  workspaceRoot: string;
  outputPath: string;
  author?: string;
  version?: string;
  description?: string;
  previewPngBuffer?: Buffer | null;
}

export interface ExportBundleResult {
  filePath: string;
  bytes: number;
  assetCount: number;
  manifest: TemplateBundleManifest;
}

export async function exportTemplateBundle(
  options: ExportBundleOptions
): Promise<ExportBundleResult> {
  const template = TemplateSchema.parse(options.template);
  const zip = new AdmZip();
  const assetChecksums: Record<string, string> = {};
  const addedPaths = new Set<string>();

  const rewrittenLayers = [];
  const bundleIconDirIfNeeded = async (iconDir: string | undefined): Promise<void> => {
    if (!iconDir) return;
    const safeDir = sanitizeZipRelative(iconDir);
    if (!safeDir) return;
    const absDir = path.resolve(options.assetsRoot, safeDir);
    if (!existsSync(absDir) || !isInside(absDir, options.assetsRoot)) return;
    const { readdir } = await import("node:fs/promises");
    const entries = await readdir(absDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (path.extname(entry.name).toLowerCase() !== ".png") continue;
      const rel = sanitizeZipRelative(`${safeDir}/${entry.name}`);
      if (!rel || addedPaths.has(rel)) continue;
      const buf = await readFile(path.join(absDir, entry.name));
      if (buf.length > MAX_ENTRY_BYTES) continue;
      zip.addFile(`assets/${rel}`, buf);
      assetChecksums[rel] = sha256Hex(buf);
      addedPaths.add(rel);
    }
  };

  for (const layer of template.layers) {
    if (layer.type === "static_png" && layer.src.includes("{{score.gameModeSlug}}")) {
      const slugs = ["osu", "taiko", "catch", "mania"];
      let relPattern: string | null = null;
      for (const slug of slugs) {
        const expanded = layer.src.replaceAll("{{score.gameModeSlug}}", slug);
        const resolved = resolveTemplateAssetOnDisk(
          expanded,
          options.assetsRoot,
          options.workspaceRoot
        );
        if (resolved) {
          if (!addedPaths.has(resolved.bundleRel)) {
            const buf = await readFile(resolved.diskPath);
            if (buf.length <= MAX_ENTRY_BYTES) {
              zip.addFile(`assets/${resolved.bundleRel}`, buf);
              assetChecksums[resolved.bundleRel] = sha256Hex(buf);
              addedPaths.add(resolved.bundleRel);
            }
          }
          if (!relPattern) {
            relPattern = resolved.bundleRel.replace(
              new RegExp(`${slug}(\\.[^./]+)$`),
              "{{score.gameModeSlug}}$1"
            );
          }
        }
      }
      rewrittenLayers.push(relPattern ? { ...layer, src: relPattern } : layer);
      continue;
    }

    if (layer.type === "mod_strip" || layer.type === "grade_icon") {
      await bundleIconDirIfNeeded(layer.iconDir);
      rewrittenLayers.push(layer);
      continue;
    }

    if (layer.type === "static_png" || layer.type === "image") {
      const resolved = resolveTemplateAssetOnDisk(
        layer.src,
        options.assetsRoot,
        options.workspaceRoot
      );
      if (resolved) {
        if (!addedPaths.has(resolved.bundleRel)) {
          const buf = await readFile(resolved.diskPath);
          if (buf.length > MAX_ENTRY_BYTES) {
            throw new Error(`Asset çok büyük (>30MB): ${resolved.bundleRel}`);
          }
          zip.addFile(`assets/${resolved.bundleRel}`, buf);
          assetChecksums[resolved.bundleRel] = sha256Hex(buf);
          addedPaths.add(resolved.bundleRel);
        }
        rewrittenLayers.push({ ...layer, src: resolved.bundleRel });
        continue;
      }
    }
    rewrittenLayers.push(layer);
  }

  // Bundle any matching custom font files referenced in text layers (never bundle secrets/configs).
  const fontsDir = path.join(options.assetsRoot, "fonts");
  if (existsSync(fontsDir)) {
    const requestedFamilies = new Set(
      template.layers
        .filter((l): l is Template["layers"][number] & { type: "text" } => l.type === "text")
        .flatMap((l) => l.fontFamily.split(",").map((f) => f.replace(/["']/g, "").trim().toLowerCase()))
        .filter(Boolean)
    );
    const { readdir } = await import("node:fs/promises");
    const fontEntries = await readdir(fontsDir, { withFileTypes: true }).catch(() => []);
    for (const entry of fontEntries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (![".ttf", ".otf", ".woff", ".woff2"].includes(ext)) continue;
      const stem = path.basename(entry.name, ext).toLowerCase().replace(/[-_]/g, " ");
      const matches = [...requestedFamilies].some(
        (fam) => fam.length > 2 && (stem.includes(fam) || fam.includes(stem))
      );
      if (!matches) continue;
      const rel = `fonts/${entry.name}`;
      if (!addedPaths.has(rel)) {
        const buf = await readFile(path.join(fontsDir, entry.name));
        if (buf.length <= MAX_ENTRY_BYTES) {
          zip.addFile(`assets/${rel}`, buf);
          assetChecksums[rel] = sha256Hex(buf);
          addedPaths.add(rel);
        }
      }
    }
  }

  const cleanTemplate: Template = TemplateSchema.parse({
    ...template,
    layers: rewrittenLayers
  });

  const hasPreview = Boolean(options.previewPngBuffer && options.previewPngBuffer.length > 0);
  if (hasPreview && options.previewPngBuffer) {
    zip.addFile("preview.png", options.previewPngBuffer);
  }

  const manifest = TemplateBundleManifestSchema.parse({
    format: "osutpl",
    schemaVersion: 1,
    templateId: cleanTemplate.id,
    name: cleanTemplate.name ?? cleanTemplate.id,
    purpose: cleanTemplate.purpose,
    author: options.author?.trim() ?? "",
    version: options.version?.trim() || "1.0.0",
    description: options.description?.trim() ?? "",
    createdAt: new Date().toISOString(),
    hasPreview,
    assets: assetChecksums
  });

  zip.addFile("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2), "utf8"));
  zip.addFile("template.json", Buffer.from(JSON.stringify(cleanTemplate, null, 2), "utf8"));

  await mkdir(path.dirname(options.outputPath), { recursive: true });
  const zipBuf = zip.toBuffer();
  await writeFile(options.outputPath, zipBuf);

  return {
    filePath: options.outputPath,
    bytes: zipBuf.length,
    assetCount: addedPaths.size,
    manifest
  };
}

export interface InspectedBundleInfo {
  manifest: TemplateBundleManifest;
  template: Template;
  previewDataUrl: string | null;
  conflict: boolean;
  isBuiltInConflict: boolean;
  suggestedId: string;
}

function nextUniqueTemplateId(baseId: string, templatesDir: string): string {
  const sanitized = sanitizeId(baseId);
  if (!existsSync(path.join(templatesDir, `${sanitized}.json`))) {
    return sanitized;
  }
  const importBase = `${sanitized}_import`;
  if (!existsSync(path.join(templatesDir, `${importBase}.json`))) {
    return importBase;
  }
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${importBase}_${i}`;
    if (!existsSync(path.join(templatesDir, `${candidate}.json`))) {
      return candidate;
    }
  }
  return `${importBase}_${Date.now()}`;
}

function readBundleCore(bundlePath: string): {
  zip: AdmZip;
  manifest: TemplateBundleManifest;
  template: Template;
  previewBuf: Buffer | null;
} {
  const zip = new AdmZip(bundlePath);
  const templateEntry = zip.getEntry("template.json");
  if (!templateEntry) {
    throw new Error(".osutpl paketinde template.json bulunamadı.");
  }
  if (templateEntry.header && templateEntry.header.size > MAX_ENTRY_BYTES) {
    throw new Error(".osutpl içindeki template.json boyut sınırını aşıyor.");
  }

  const templateBuf = templateEntry.getData();
  if (templateBuf.length > MAX_ENTRY_BYTES) {
    throw new Error(".osutpl içindeki template.json boyut sınırını aşıyor.");
  }
  const templateRaw = templateBuf.toString("utf8");
  const template = TemplateSchema.parse(JSON.parse(templateRaw));

  const manifestEntry = zip.getEntry("manifest.json");
  let manifest: TemplateBundleManifest;
  if (manifestEntry) {
    if (manifestEntry.header && manifestEntry.header.size > MAX_ENTRY_BYTES) {
      throw new Error(".osutpl içindeki manifest.json boyut sınırını aşıyor.");
    }
    const manifestBuf = manifestEntry.getData();
    if (manifestBuf.length > MAX_ENTRY_BYTES) {
      throw new Error(".osutpl içindeki manifest.json boyut sınırını aşıyor.");
    }
    manifest = TemplateBundleManifestSchema.parse(JSON.parse(manifestBuf.toString("utf8")));
  } else {
    manifest = TemplateBundleManifestSchema.parse({
      format: "osutpl",
      schemaVersion: 1,
      templateId: template.id,
      name: template.name ?? template.id,
      purpose: template.purpose,
      createdAt: new Date().toISOString(),
      hasPreview: false,
      assets: {}
    });
  }

  const previewEntry = zip.getEntry("preview.png");
  let previewBuf: Buffer | null = null;
  if (previewEntry && (!previewEntry.header || previewEntry.header.size <= MAX_ENTRY_BYTES)) {
    const candidate = previewEntry.getData();
    if (candidate.length <= MAX_ENTRY_BYTES) {
      previewBuf = candidate;
    }
  }

  return { zip, manifest, template, previewBuf };
}

export async function inspectTemplateBundle(
  bundlePath: string,
  templatesDir: string,
  builtInIds: ReadonlySet<string>
): Promise<InspectedBundleInfo> {
  const info = await stat(bundlePath);
  if (info.size > MAX_TOTAL_BYTES) {
    throw new Error(".osutpl paketi 100 MB boyut sınırını aşıyor.");
  }

  const { manifest, template, previewBuf } = readBundleCore(bundlePath);
  const safeId = sanitizeId(template.id);
  const conflict = existsSync(path.join(templatesDir, `${safeId}.json`));
  const isBuiltInConflict = builtInIds.has(safeId);
  const suggestedId = conflict ? nextUniqueTemplateId(safeId, templatesDir) : safeId;

  return {
    manifest,
    template,
    previewDataUrl: previewBuf ? `data:image/png;base64,${previewBuf.toString("base64")}` : null,
    conflict,
    isBuiltInConflict,
    suggestedId
  };
}

export interface ImportBundleOptions {
  bundlePath: string;
  assetsRoot: string;
  templatesDir: string;
  builtInIds: ReadonlySet<string>;
  conflictMode?: "clone" | "overwrite";
  targetId?: string;
}

export interface ImportBundleResult {
  template: Template;
  manifest: TemplateBundleManifest;
  filePath: string;
  importedAssets: number;
  clonedFromConflict: boolean;
}

export async function importTemplateBundle(
  options: ImportBundleOptions
): Promise<ImportBundleResult> {
  const bundleStat = await stat(options.bundlePath);
  if (bundleStat.size > MAX_TOTAL_BYTES) {
    throw new Error(".osutpl paketi 100 MB boyut sınırını aşıyor.");
  }

  const { zip, manifest, template } = readBundleCore(options.bundlePath);
  const baseId = sanitizeId(options.targetId ?? template.id);
  const existingPath = path.join(options.templatesDir, `${baseId}.json`);
  const hasConflict = existsSync(existingPath);
  const isBuiltIn = options.builtInIds.has(baseId);

  let finalId = baseId;
  let clonedFromConflict = false;
  if (isBuiltIn || (hasConflict && options.conflictMode !== "overwrite")) {
    finalId = nextUniqueTemplateId(baseId, options.templatesDir);
    clonedFromConflict = hasConflict || isBuiltIn;
  }

  const assetRelMap = new Map<string, string>();
  let totalUncompressed = 0;
  let importedAssets = 0;

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const rawName = entry.entryName.replace(/\\/g, "/");
    if (rawName.includes("..") || rawName.startsWith("/") || /^[a-zA-Z]:/.test(rawName)) {
      throw new Error(`Güvensiz ZIP yolu reddedildi: ${entry.entryName}`);
    }
    if (!rawName.startsWith("assets/")) continue;

    const rel = sanitizeZipRelative(rawName.slice("assets/".length));
    if (!rel) {
      throw new Error(`Güvensiz ZIP yolu reddedildi: ${entry.entryName}`);
    }

    const ext = path.extname(rel).toLowerCase();
    if (!ALLOWED_ASSET_EXTENSIONS.has(ext)) {
      continue;
    }

    const data = entry.getData();
    if (data.length > MAX_ENTRY_BYTES) {
      throw new Error(`ZIP girdisi çok büyük (>30MB): ${rel}`);
    }
    totalUncompressed += data.length;
    if (totalUncompressed > MAX_TOTAL_BYTES) {
      throw new Error("Açılmış .osutpl içeriği 100 MB sınırını aşıyor.");
    }

    let destPath = path.resolve(options.assetsRoot, ...rel.split("/"));
    if (!isInside(destPath, options.assetsRoot)) {
      throw new Error(`Güvensiz hedef asset yolu reddedildi: ${rel}`);
    }

    let finalRel = rel;
    if (existsSync(destPath)) {
      const existingBuf = await readFile(destPath);
      if (sha256Hex(existingBuf) !== sha256Hex(data)) {
        // Rename colliding asset deterministically so existing templates remain untouched.
        const hash6 = sha256Hex(data).slice(0, 6);
        const dirName = path.posix.dirname(rel);
        const stem = path.posix.basename(rel, ext);
        finalRel = dirName === "." ? `${stem}_${hash6}${ext}` : `${dirName}/${stem}_${hash6}${ext}`;
        destPath = path.resolve(options.assetsRoot, ...finalRel.split("/"));
      }
    }

    await mkdir(path.dirname(destPath), { recursive: true });
    if (!existsSync(destPath)) {
      await writeFile(destPath, data);
      importedAssets += 1;
    }
    assetRelMap.set(rel, finalRel);
  }

  const rewrittenLayers = template.layers.map((layer) => {
    if (layer.type === "static_png" || layer.type === "image") {
      const mapped = assetRelMap.get(layer.src.replace(/\\/g, "/"));
      if (mapped) {
        return { ...layer, src: mapped };
      }
    }
    return layer;
  });

  const finalTemplate: Template = TemplateSchema.parse({
    ...template,
    id: finalId,
    name: clonedFromConflict
      ? `${template.name ?? template.id} (${finalId})`
      : template.name ?? finalId,
    layers: rewrittenLayers
  });

  await mkdir(options.templatesDir, { recursive: true });
  const targetFilePath = path.join(options.templatesDir, `${finalId}.json`);
  if (!isInside(targetFilePath, options.templatesDir)) {
    throw new Error("Geçersiz hedef şablon yolu.");
  }
  await writeFile(targetFilePath, JSON.stringify(finalTemplate, null, 2), "utf8");

  return {
    template: finalTemplate,
    manifest,
    filePath: targetFilePath,
    importedAssets,
    clonedFromConflict
  };
}
