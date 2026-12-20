import { copyFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TemplateSchema } from "@osu-render/contracts";
import {
  classifyThumbnailFrame,
  findNodeById,
  scanDocumentIcons,
  selectTargetFrames,
  type ClassificationResult
} from "./figma/classifier.js";
import {
  composeStaticFrame,
  hasVisiblePixels,
  verifyTransparentFrame,
  type CompositePart
} from "./figma/compositor.js";
import {
  collectImageRefs,
  registerLocalFonts,
  renderGradeTextLocally,
  renderStaticNodesLocally
} from "./figma/local-renderer.js";
import {
  downloadPngBuffer,
  fetchFigmaFile,
  fetchFigmaFileImages,
  fetchFigmaImages,
  fetchFigmaNodesWithGeometry,
  FigmaRateLimitError,
  loadEnvFile,
  parseFigmaUrl,
  pruneFigmaNode,
  type FigmaNode
} from "./figma/parser.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function resolveAndCopyFonts(
  fontFamilies: readonly string[],
  assetsFontsDir: string
): Promise<{ found: Array<{ family: string; files: string[] }>; missing: string[] }> {
  await mkdir(assetsFontsDir, { recursive: true });

  const searchDirs: string[] = [assetsFontsDir];
  if (process.platform === "win32") {
    searchDirs.push("C:\\Windows\\Fonts");
    if (process.env.LOCALAPPDATA) {
      searchDirs.push(path.join(process.env.LOCALAPPDATA, "Microsoft", "Windows", "Fonts"));
    }
  } else {
    searchDirs.push("/usr/share/fonts", "/usr/local/share/fonts");
  }

  const availableFiles: Array<{ dir: string; file: string; norm: string }> = [];
  for (const dir of searchDirs) {
    if (!(await pathExists(dir))) continue;
    const entries = await readdir(dir).catch(() => []);
    for (const file of entries) {
      if (!/\.(ttf|otf)$/i.test(file)) continue;
      availableFiles.push({
        dir,
        file,
        norm: file.toLowerCase().replace(/[^a-z0-9]/g, "")
      });
    }
  }

  const found: Array<{ family: string; files: string[] }> = [];
  const missing: string[] = [];

  for (const family of fontFamilies) {
    const normFamily = family.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!normFamily) continue;

    const matches = availableFiles.filter((f) => f.norm.startsWith(normFamily));
    if (matches.length === 0) {
      missing.push(family);
      continue;
    }

    const copied: string[] = [];
    for (const match of matches) {
      const src = path.join(match.dir, match.file);
      const dest = path.join(assetsFontsDir, match.file);
      if (path.resolve(src) !== path.resolve(dest) && !(await pathExists(dest))) {
        await copyFile(src, dest);
      }
      copied.push(match.file);
    }
    found.push({ family, files: Array.from(new Set(copied)) });
  }

  return { found, missing };
}

async function backupExistingAsset(srcPath: string, backupPath: string): Promise<void> {
  if (!(await pathExists(srcPath))) return;
  if (await pathExists(backupPath)) return; // preserve original placeholders on re-runs
  await mkdir(path.dirname(backupPath), { recursive: true });
  await copyFile(srcPath, backupPath);
}

async function buildStaticFramePng(options: {
  fileKey: string;
  token: string;
  classification: ClassificationResult;
  prefetchedRenderUrls: Record<string, string | null> | null;
  geometryNodes: Record<string, FigmaNode>;
  fileImageMap: Record<string, string>;
}): Promise<{ buffer: Buffer; source: "figma_images_api" | "figma_geometry_local" }> {
  const { fileKey, token, classification, prefetchedRenderUrls, geometryNodes, fileImageMap } =
    options;

  if (prefetchedRenderUrls) {
    const parts: CompositePart[] = [];
    let allPresent = true;
    for (const node of classification.staticNodes) {
      const url = prefetchedRenderUrls[node.id];
      if (!url) {
        allPresent = false;
        break;
      }
      const pngBuffer = await downloadPngBuffer(url);
      parts.push({
        id: node.id,
        name: node.name,
        renderBounds: node.renderBounds,
        pngBuffer
      });
    }
    if (allPresent && parts.length > 0) {
      const buf = await composeStaticFrame({
        frameBox: classification.frameBox,
        parts,
        outputScale: 2
      });
      return { buffer: buf, source: "figma_images_api" };
    }
  }

  // Geometry + image-fills local render path (zero /v1/images render quota needed)
  let frameWithGeom = geometryNodes[classification.frame.id];
  if (!frameWithGeom) {
    const fetched = await fetchFigmaNodesWithGeometry(fileKey, [classification.frame.id], token);
    frameWithGeom = fetched[classification.frame.id];
  }
  if (!frameWithGeom) {
    throw new Error(`Could not fetch vector geometry for frame ${classification.frame.id}.`);
  }

  const neededImageRefs = new Set<string>();
  for (const sNode of classification.staticNodes) {
    const fullNode = findNodeById(frameWithGeom, sNode.id);
    if (fullNode) collectImageRefs(fullNode, neededImageRefs);
  }

  const imageFillBuffers = new Map<string, Buffer>();
  for (const ref of neededImageRefs) {
    const cachedFillPath = path.join(REPO_ROOT, "workspace", "figma-image-fills", `${ref}.png`);
    const url = fileImageMap[ref];
    if (url) {
      const buf = await downloadPngBuffer(url);
      await mkdir(path.dirname(cachedFillPath), { recursive: true });
      await writeFile(cachedFillPath, buf);
      imageFillBuffers.set(ref, buf);
    } else if (await pathExists(cachedFillPath)) {
      imageFillBuffers.set(ref, await readFile(cachedFillPath));
    }
  }

  const buf = await renderStaticNodesLocally({
    frameNodeWithGeometry: frameWithGeom,
    staticNodeIds: classification.staticNodes.map((n) => n.id),
    frameBox: classification.frameBox,
    imageFillBuffers,
    outputScale: 2
  });
  return { buffer: buf, source: "figma_geometry_local" };
}

async function main(): Promise<void> {
  const envFromFile = loadEnvFile(path.join(REPO_ROOT, ".env"));
  const token = process.env.FIGMA_TOKEN ?? envFromFile.FIGMA_TOKEN ?? "";
  const figmaUrl = process.env.FIGMA_URL ?? envFromFile.FIGMA_URL ?? "";

  if (!token.trim()) {
    throw new Error("Missing FIGMA_TOKEN in .env or environment.");
  }
  if (!figmaUrl.trim()) {
    throw new Error("Missing FIGMA_URL in .env or environment.");
  }

  const { fileKey, nodeId } = parseFigmaUrl(figmaUrl);
  const workspaceDir = path.join(REPO_ROOT, "workspace");
  await mkdir(workspaceDir, { recursive: true });
  const inspectPath = path.join(workspaceDir, "figma-inspect.json");
  const geomCachePath = path.join(workspaceDir, "figma-target-geometry.json");
  const imageFillCacheDir = path.join(workspaceDir, "figma-image-fills");
  await mkdir(imageFillCacheDir, { recursive: true });

  console.log(`[import-figma] Fetching Figma file ${fileKey} (node-id=${nodeId ?? "root"})...`);

  let fileName = "Figma Design";
  let prunedDoc: FigmaNode;
  try {
    const fileData = await fetchFigmaFile(fileKey, token);
    fileName = fileData.name;
    prunedDoc = pruneFigmaNode(fileData.document);
    await writeFile(
      inspectPath,
      JSON.stringify(
        {
          fetchedAt: new Date().toISOString(),
          fileKey,
          targetNodeId: nodeId,
          name: fileData.name,
          lastModified: fileData.lastModified,
          version: fileData.version,
          document: prunedDoc
        },
        null,
        2
      ),
      "utf8"
    );
    console.log(`[import-figma] Saved node tree inspect: ${inspectPath}`);
  } catch (err: unknown) {
    if (err instanceof FigmaRateLimitError && (await pathExists(inspectPath))) {
      const cached = JSON.parse(await readFile(inspectPath, "utf8")) as {
        fileKey?: string;
        name?: string;
        document?: FigmaNode;
      };
      if (cached.fileKey === fileKey && cached.document) {
        fileName = cached.name ?? fileName;
        prunedDoc = cached.document;
        console.warn(
          `[import-figma] /v1/files rate limited (${err.message}); reusing cached ${inspectPath}.`
        );
      } else {
        throw err;
      }
    } else {
      throw err;
    }
  }

  const { thumbnailFrame, hudFrame } = selectTargetFrames(prunedDoc, nodeId);
  if (!thumbnailFrame) {
    throw new Error("Could not locate a suitable Thumbnail FRAME in the Figma document.");
  }
  console.log(
    `[import-figma] Selected Thumbnail frame: ${thumbnailFrame.id} (${thumbnailFrame.name})`
  );

  // Load local project fonts (e.g. assets/fonts/Metropolis-*.otf) BEFORE any local canvas rendering!
  const assetsFontsDir = path.join(REPO_ROOT, "assets", "fonts");
  registerLocalFonts(assetsFontsDir);

  // Classify Thumbnail (+ optional HUD) and scan Mod/Grade icons
  const thumbClassified = classifyThumbnailFrame(thumbnailFrame, {
    templateId: "thumbnail_figma",
    templateName: `${fileName} Thumbnail (Figma)`,
    purpose: "thumbnail",
    staticFrameAssetSrc: "assets/frames/thumbnail_figma_frame.png",
    ambientFrameAssetSrc: "assets/frames/thumbnail_figma_ambient.png"
  });

  const hudClassified = hudFrame
    ? classifyThumbnailFrame(hudFrame, {
        templateId: "hud_figma",
        templateName: `${fileName} HUD (Figma)`,
        purpose: "video_overlay",
        staticFrameAssetSrc: "assets/frames/hud_figma_frame.png"
      })
    : null;

  const iconCandidates = scanDocumentIcons(prunedDoc);

  // Fetch /v1/files/:key/images once (lossless original image fills for mods & masks, high rate-limit tier)
  let fileImageMap: Record<string, string> = {};
  try {
    fileImageMap = await fetchFigmaFileImages(fileKey, token);
    console.log(
      `[import-figma] Loaded ${Object.keys(fileImageMap).length} embedded image fills from /v1/files/:key/images`
    );
  } catch (err: unknown) {
    if (err instanceof FigmaRateLimitError) {
      console.warn(
        `[import-figma] /v1/files/:key/images rate limited (${err.message}); using cached fills/assets.`
      );
    } else {
      throw err;
    }
  }

  // Try /v1/images render endpoint once for static nodes + visible grades; gracefully fall back on Starter 429
  const renderIds = [
    ...thumbClassified.result.staticNodes.map((n) => n.id),
    ...(hudClassified ? hudClassified.result.staticNodes.map((n) => n.id) : []),
    ...iconCandidates
      .filter((c) => c.visible && (c.kind === "grade" || !c.imageRef))
      .map((c) => c.id)
  ];

  let batchedRenderUrls: Record<string, string | null> | null = null;
  let rateLimitNote: string | null = null;

  if (renderIds.length > 0) {
    try {
      batchedRenderUrls = await fetchFigmaImages(fileKey, renderIds, token, {
        scale: 2,
        useAbsoluteBounds: false,
        contentsOnly: true
      });
    } catch (err: unknown) {
      if (err instanceof FigmaRateLimitError) {
        rateLimitNote = err.message;
        console.warn(
          `[import-figma] /v1/images rate limited (${err.message}); switching to exact Figma geometry=paths + image-fills renderer.`
        );
      } else {
        throw err;
      }
    }
  }

  const geometryNodes: Record<string, FigmaNode> = {};
  if (!batchedRenderUrls || thumbClassified.result.ambientNodes.length > 0) {
    const targetIds = [thumbnailFrame.id, ...(hudFrame ? [hudFrame.id] : [])];
    try {
      const fetched = await fetchFigmaNodesWithGeometry(fileKey, targetIds, token);
      Object.assign(geometryNodes, fetched);
      if (fetched[thumbnailFrame.id]) {
        await writeFile(geomCachePath, JSON.stringify(fetched[thumbnailFrame.id], null, 2), "utf8");
      }
    } catch (err: unknown) {
      if (err instanceof FigmaRateLimitError && (await pathExists(geomCachePath))) {
        const cachedGeom = JSON.parse(await readFile(geomCachePath, "utf8")) as FigmaNode;
        if (cachedGeom.id === thumbnailFrame.id) {
          geometryNodes[thumbnailFrame.id] = cachedGeom;
          console.warn(
            `[import-figma] /v1/files/:key/nodes rate limited (${err.message}); reusing cached ${geomCachePath}.`
          );
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }
  }

  // 1. Build & verify Thumbnail static transparent PNG + optional ambient overlay + write template
  const thumbFramePath = path.join(REPO_ROOT, "assets", "frames", "thumbnail_figma_frame.png");
  const thumbAmbientPath = path.join(REPO_ROOT, "assets", "frames", "thumbnail_figma_ambient.png");
  const thumbTemplatePath = path.join(REPO_ROOT, "assets", "templates", "thumbnail_figma.json");
  const refPngPath = path.join(workspaceDir, "figma_original_ref.png");

  if (thumbClassified.result.ambientNodes.length > 0 && geometryNodes[thumbnailFrame.id]) {
    const ambientBuf = await renderStaticNodesLocally({
      frameNodeWithGeometry: geometryNodes[thumbnailFrame.id]!,
      staticNodeIds: thumbClassified.result.ambientNodes.map((n) => n.id),
      frameBox: thumbClassified.result.frameBox,
      imageFillBuffers: new Map(),
      outputScale: 2
    });
    await mkdir(path.dirname(thumbAmbientPath), { recursive: true });
    await writeFile(thumbAmbientPath, ambientBuf);
    console.log(
      `[import-figma] Rendered ambient atmosphere layer (${thumbClassified.result.ambientNodes.length} nodes): ${thumbAmbientPath}`
    );
  }

  const thumbRendered = await buildStaticFramePng({
    fileKey,
    token,
    classification: thumbClassified.result,
    prefetchedRenderUrls: batchedRenderUrls,
    geometryNodes,
    fileImageMap
  });

  const thumbVerification = await verifyTransparentFrame(thumbRendered.buffer, [
    { name: "center_mid", x: 0.45, y: 0.35, width: 0.2, height: 0.15 },
    { name: "center_upper", x: 0.38, y: 0.2, width: 0.22, height: 0.12 }
  ]);
  if (!thumbVerification.ok) {
    throw new Error(
      `Static frame alpha verification failed: ${JSON.stringify(thumbVerification)}`
    );
  }

  await mkdir(path.dirname(thumbFramePath), { recursive: true });
  await writeFile(thumbFramePath, thumbRendered.buffer);

  const validatedThumb = TemplateSchema.parse(thumbClassified.template);
  await mkdir(path.dirname(thumbTemplatePath), { recursive: true });
  await writeFile(thumbTemplatePath, `${JSON.stringify(validatedThumb, null, 2)}\n`, "utf8");

  // Download reference PNG if /v1/images is available; otherwise preserve existing cached reference
  let refStatus = "preserved_cached";
  if (batchedRenderUrls) {
    try {
      const refMap = await fetchFigmaImages(fileKey, [thumbnailFrame.id], token, {
        scale: 1,
        useAbsoluteBounds: true,
        contentsOnly: true
      });
      const refUrl = refMap[thumbnailFrame.id];
      if (refUrl) {
        await writeFile(refPngPath, await downloadPngBuffer(refUrl));
        refStatus = "downloaded_live";
      }
    } catch (err: unknown) {
      if (!(err instanceof FigmaRateLimitError)) throw err;
    }
  } else if (!(await pathExists(refPngPath))) {
    refStatus = "skipped_rate_limit";
  }

  console.log(
    `[import-figma] Thumbnail static PNG verified (${thumbRendered.source}): ${thumbVerification.width}x${thumbVerification.height}, hasAlpha=${thumbVerification.hasAlpha}, centerClean=${thumbVerification.centerChecks.every((c) => c.isClean)}`
  );

  // 2. Optional HUD frame
  let hudSummary: { frameId: string; frameName: string; templatePath: string; framePath: string } | null = null;
  if (hudFrame && hudClassified) {
    const hudFramePath = path.join(REPO_ROOT, "assets", "frames", "hud_figma_frame.png");
    const hudTemplatePath = path.join(REPO_ROOT, "assets", "templates", "hud_figma.json");
    const hudRendered = await buildStaticFramePng({
      fileKey,
      token,
      classification: hudClassified.result,
      prefetchedRenderUrls: batchedRenderUrls,
      geometryNodes,
      fileImageMap
    });
    const hudVerify = await verifyTransparentFrame(hudRendered.buffer);
    if (!hudVerify.ok) {
      throw new Error(`HUD static frame alpha verification failed: ${JSON.stringify(hudVerify)}`);
    }
    await mkdir(path.dirname(hudFramePath), { recursive: true });
    await writeFile(hudFramePath, hudRendered.buffer);
    await writeFile(
      hudTemplatePath,
      `${JSON.stringify(TemplateSchema.parse(hudClassified.template), null, 2)}\n`,
      "utf8"
    );
    hudSummary = {
      frameId: hudFrame.id,
      frameName: hudFrame.name,
      templatePath: hudTemplatePath,
      framePath: hudFramePath
    };
  }

  // 3. Export Mod & Grade icons (backing up existing placeholders first)
  const backupBase = path.join(workspaceDir, "backups", "assets-placeholders");
  const exportedMods: string[] = [];
  const exportedGrades: string[] = [];
  const skippedIcons: string[] = [];

  const unifiedGradeSpec = thumbClassified.result.ranksBox
    ? {
        ranksBox: thumbClassified.result.ranksBox,
        gradeRelBoxes: thumbClassified.result.ranksChildRelBoxes,
        shadowPad: thumbClassified.result.ranksShadowPad,
        frameBox: thumbClassified.result.frameBox
      }
    : undefined;

  for (const cand of iconCandidates) {
    let buf: Buffer | null = null;

    if (cand.kind === "mod" && cand.imageRef && fileImageMap[cand.imageRef]) {
      // Lossless native PNG directly from Figma image fills
      buf = await downloadPngBuffer(fileImageMap[cand.imageRef]!);
    } else if (batchedRenderUrls?.[cand.id] && cand.visible && cand.kind !== "grade") {
      buf = await downloadPngBuffer(batchedRenderUrls[cand.id]!);
    } else if (cand.kind === "grade") {
      // Unified pixel-aligned Metropolis 400px grade PNGs (covers all 8 grades D..SSH with identical baseline/position)
      buf = renderGradeTextLocally(cand.node, 2, unifiedGradeSpec, cand.key);
    }

    if (!buf || !(await hasVisiblePixels(buf))) {
      skippedIcons.push(`${cand.kind}:${cand.key}`);
      continue;
    }

    const subDir = cand.kind === "mod" ? "mods" : "grades";
    const targetPath = path.join(REPO_ROOT, "assets", subDir, `${cand.key}.png`);
    const backupPath = path.join(backupBase, subDir, `${cand.key}.png`);
    await backupExistingAsset(targetPath, backupPath);
    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(targetPath, buf);

    if (cand.kind === "mod") exportedMods.push(cand.key);
    else exportedGrades.push(cand.key);
  }

  // 4. Resolve fonts
  const allFontFamilies = Array.from(new Set(thumbClassified.result.fontFamilies));
  const fonts = await resolveAndCopyFonts(allFontFamilies, path.join(REPO_ROOT, "assets", "fonts"));

  const report = {
    importedAt: new Date().toISOString(),
    fileKey,
    fileName,
    renderSource: thumbRendered.source,
    rateLimitNote,
    refStatus,
    thumbnail: {
      frameId: thumbnailFrame.id,
      frameName: thumbnailFrame.name,
      templatePath: thumbTemplatePath,
      staticFramePath: thumbFramePath,
      refPngPath,
      verification: thumbVerification,
      classificationTable: thumbClassified.result.table
    },
    hud: hudSummary,
    icons: {
      exportedMods: exportedMods.sort(),
      exportedGrades: exportedGrades.sort(),
      skippedIcons
    },
    fonts
  };

  const reportPath = path.join(workspaceDir, "figma-import-report.json");
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log(`[import-figma] Exported mods (${exportedMods.length}): ${exportedMods.sort().join(", ") || "none"}`);
  console.log(`[import-figma] Exported grades (${exportedGrades.length}): ${exportedGrades.sort().join(", ") || "none"}`);
  console.log(`[import-figma] Fonts found: ${fonts.found.map((f) => f.family).join(", ") || "none"}`);
  console.log(`[import-figma] Fonts missing: ${fonts.missing.join(", ") || "none"}`);
  console.log(`[import-figma] Reference PNG: ${refPngPath} (${refStatus})`);
  console.log(`[import-figma] Report written: ${reportPath}`);
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`[import-figma] FAILED: ${msg}`);
  process.exit(1);
});
