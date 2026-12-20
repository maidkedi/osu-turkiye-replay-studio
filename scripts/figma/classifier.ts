import {
  TemplateSchema,
  type BeatmapBgLayer,
  type GradeIconLayer,
  type ImageLayer,
  type ModStripLayer,
  type StaticPngLayer,
  type Template,
  type TemplateLayer,
  type TextLayer
} from "@osu-render/contracts";
import {
  extractBackgroundBlur,
  extractDropShadow,
  extractLinearGradient,
  extractSolidFillColor,
  extractTransformAngles,
  mapTextAlignHorizontal,
  mapTextAlignVertical,
  type FigmaNode,
  type FigmaRect
} from "./parser.js";

export type NodeClassification =
  | "beatmap_bg"
  | "dynamic_slot"
  | "dynamic_icon"
  | "static_design"
  | "ignored_hidden";

export interface ClassifiedNodeEntry {
  id: string;
  name: string;
  type: string;
  classification: NodeClassification;
  target: string;
  visible: boolean;
}

export interface StaticExportNode {
  id: string;
  name: string;
  renderBounds: FigmaRect;
}

export interface IconExportCandidate {
  key: string;
  kind: "mod" | "grade";
  id: string;
  name: string;
  height: number;
  visible: boolean;
  imageRef?: string;
  node: FigmaNode;
}

export interface ClassificationResult {
  frame: FigmaNode;
  frameBox: FigmaRect;
  staticNodes: StaticExportNode[];
  ambientNodes: StaticExportNode[];
  ranksBox: FigmaRect | null;
  ranksChildRelBoxes: Record<string, FigmaRect>;
  ranksShadowPad: number;
  layers: TemplateLayer[];
  table: ClassifiedNodeEntry[];
  fontFamilies: string[];
}

export interface TargetFrameSelection {
  thumbnailFrame: FigmaNode | null;
  hudFrame: FigmaNode | null;
}

export function findNodeById(root: FigmaNode, targetId: string): FigmaNode | null {
  if (root.id === targetId) return root;
  for (const child of root.children ?? []) {
    const found = findNodeById(child, targetId);
    if (found) return found;
  }
  return null;
}

function collectFrames(root: FigmaNode, out: FigmaNode[] = []): FigmaNode[] {
  if (root.type === "FRAME") {
    out.push(root);
  }
  for (const child of root.children ?? []) {
    collectFrames(child, out);
  }
  return out;
}

function hasChildNamed(node: FigmaNode, re: RegExp): boolean {
  return (node.children ?? []).some((c) => re.test(c.name));
}

function scoreThumbnailCandidate(frame: FigmaNode): number {
  const bb = frame.absoluteBoundingBox;
  if (!bb || bb.width < 960 || bb.height < 540) return -1;
  if (frame.visible === false) return -1;

  const name = frame.name.trim();
  if (/multi\s*(thumbnail|template)|beatmap\s*showcase|owc/i.test(name)) return -1;

  let score = 0;
  if (Math.round(bb.width) === 1280 && Math.round(bb.height) === 720) score += 30;
  if (/solo\s*thumbnail/i.test(name)) score += 40;
  else if (/solo\s*template/i.test(name)) score += 25;
  else if (/thumbnail/i.test(name)) score += 15;
  else return -1;

  if (hasChildNamed(frame, /^frame\b/i)) score += 20;
  if (hasChildNamed(frame, /^middle\s*details$/i)) score += 20;
  if (hasChildNamed(frame, /^map\s*details$/i)) score += 20;
  if (hasChildNamed(frame, /^ranks$/i)) score += 15;
  if (hasChildNamed(frame, /^title$/i)) score += 10;

  // Prefer the canonical 4-pill layout (LIVE hidden) over 5-pill LIVE layout
  const mapDetails = (frame.children ?? []).find((c) => /^map\s*details$/i.test(c.name));
  if (mapDetails) {
    const live = (mapDetails.children ?? []).find((c) => /^live$/i.test(c.name));
    if (!live || live.visible === false) score += 25;
  }

  // Prefer a frame with visible custom middle text & >= 2 visible mods (gives accurate mod gap & message coords)
  const middle = (frame.children ?? []).find((c) => /^middle\s*details$/i.test(c.name));
  const modsFrame = (middle?.children ?? []).find((c) => /^mods$/i.test(c.name));
  const visibleMods = (modsFrame?.children ?? []).filter((c) => c.visible !== false).length;
  if (visibleMods >= 2) score += 20;
  else if (visibleMods === 1) score += 5;

  const visibleCustomText = (frame.children ?? []).some(
    (c) =>
      c.type === "TEXT" &&
      c.visible !== false &&
      c.absoluteBoundingBox != null &&
      c.absoluteBoundingBox.y - bb.y >= bb.height * 0.65 &&
      c.absoluteBoundingBox.y - bb.y <= bb.height * 0.88
  );
  if (visibleCustomText) score += 15;

  // Penalize frames with extra one-off decorative stickers/layers beyond the canonical structure
  const canonicalRe =
    /^(bg\b|don'?t\s*touch$|middle\s*details$|map\s*details$|ranks$|title$|time\s*don'?t\s*move$|youtube\s*thumbnail\s*time$|frame\b)/i;
  const extraVisibleChildren = (frame.children ?? []).filter(
    (c) => c.visible !== false && c.type !== "TEXT" && !canonicalRe.test(c.name)
  ).length;
  score -= extraVisibleChildren * 30;

  // Tie-break slightly toward richer real example frames with non-placeholder player/stats
  const playerGroup = (middle?.children ?? []).find((c) => /^player$/i.test(c.name));
  const playerText = (playerGroup?.children ?? []).find((c) => c.type === "TEXT");
  if (playerText?.characters && playerText.characters.toLowerCase() !== "player") {
    score += 5;
  }

  return score;
}

function isHudCandidate(frame: FigmaNode): boolean {
  const bb = frame.absoluteBoundingBox;
  if (!bb || frame.visible === false) return false;
  if (!/\bhud\b|video\s*overlay|score\s*overlay|ingame\s*overlay/i.test(frame.name)) {
    return false;
  }
  return bb.width >= 300 && bb.width <= 1920 && bb.height >= 80 && bb.height <= 600;
}

export function selectTargetFrames(
  documentRoot: FigmaNode,
  targetNodeId: string | null
): TargetFrameSelection {
  const scope = (targetNodeId ? findNodeById(documentRoot, targetNodeId) : null) ?? documentRoot;

  let thumbnailFrame: FigmaNode | null = null;
  if (scope.type === "FRAME" && scope.absoluteBoundingBox && scope.absoluteBoundingBox.width >= 960) {
    thumbnailFrame = scope;
  } else {
    const frames = collectFrames(scope);
    let bestScore = -1;
    for (const frame of frames) {
      const s = scoreThumbnailCandidate(frame);
      if (s > bestScore) {
        bestScore = s;
        thumbnailFrame = frame;
      }
    }
  }

  const allFrames = collectFrames(documentRoot);
  const hudFrame = allFrames.find((f) => f.id !== thumbnailFrame?.id && isHudCandidate(f)) ?? null;

  return { thumbnailFrame, hudFrame };
}

const MOD_NAME_MAP: Record<string, string> = {
  NM: "NM",
  NF: "NF",
  NOFAIL: "NF",
  EZ: "EZ",
  EASY: "EZ",
  TD: "TD",
  HD: "HD",
  HIDDEN: "HD",
  HR: "HR",
  HARDROCK: "HR",
  SD: "SD",
  SUDDENDEATH: "SD",
  DT: "DT",
  DOUBLETIME: "DT",
  RX: "RX",
  RELAX: "RX",
  HT: "HT",
  HALFTIME: "HT",
  NC: "NC",
  NIGHTCORE: "NC",
  FL: "FL",
  FLASHLIGHT: "FL",
  AT: "AT",
  AUTO: "AT",
  SO: "SO",
  SPUNOUT: "SO",
  AP: "AP",
  AUTOPILOT: "AP",
  PF: "PF",
  PERFECT: "PF",
  V2: "V2"
};

function normalizeModName(rawName: string): string | null {
  const cleaned = rawName
    .trim()
    .replace(/\s+\d+$/, "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .toUpperCase();
  return MOD_NAME_MAP[cleaned] ?? null;
}

function inferGradeKey(node: FigmaNode): string | null {
  if (node.type !== "TEXT") return null;
  const raw = (node.characters ?? node.name ?? "").trim().toUpperCase();
  if (!["D", "C", "B", "A", "S", "SS", "SH", "SSH"].includes(raw)) return null;

  const fill = (node.fills ?? []).find((f) => f.type === "SOLID" && f.visible !== false)?.color;
  const isSilver =
    fill != null &&
    Math.abs(fill.r - fill.g) < 0.06 &&
    Math.abs(fill.g - fill.b) < 0.06 &&
    fill.r > 0.55;

  if (raw === "S" && isSilver) return "SH";
  if (raw === "SS" && isSilver) return "SSH";
  return raw;
}

export function scanDocumentIcons(documentRoot: FigmaNode): IconExportCandidate[] {
  const mods = new Map<string, IconExportCandidate>();
  const grades = new Map<string, IconExportCandidate>();

  function walk(node: FigmaNode, parentName: string, ancestorHidden: boolean): void {
    const isVisible = !ancestorHidden && node.visible !== false;

    if (/^mods$/i.test(parentName) && node.type === "RECTANGLE") {
      const modKey = normalizeModName(node.name);
      const imgPaint = (node.fills ?? []).find((f) => f.type === "IMAGE" && f.visible !== false);
      const height = Math.round(node.absoluteBoundingBox?.height ?? 0);
      if (modKey && imgPaint && height >= 40) {
        const existing = mods.get(modKey);
        const better =
          !existing ||
          (isVisible && !existing.visible) ||
          (isVisible === existing.visible && height > existing.height);
        if (better) {
          mods.set(modKey, {
            key: modKey,
            kind: "mod",
            id: node.id,
            name: node.name,
            height,
            visible: isVisible,
            imageRef: imgPaint.imageRef,
            node
          });
        }
      }
    }

    if (/^ranks$/i.test(parentName) && node.type === "TEXT") {
      const gradeKey = inferGradeKey(node);
      const height = Math.round(node.absoluteBoundingBox?.height ?? 0);
      if (gradeKey && height >= 100) {
        const existing = grades.get(gradeKey);
        const better =
          !existing ||
          (isVisible && !existing.visible) ||
          (isVisible === existing.visible && height > existing.height);
        if (better) {
          grades.set(gradeKey, {
            key: gradeKey,
            kind: "grade",
            id: node.id,
            name: node.name,
            height,
            visible: isVisible,
            node
          });
        }
      }
    }

    for (const child of node.children ?? []) {
      walk(child, node.name, !isVisible);
    }
  }

  walk(documentRoot, "", false);
  return [...mods.values(), ...grades.values()];
}

function relBox(node: FigmaNode, frameBox: FigmaRect): FigmaRect {
  const bb = node.absoluteBoundingBox ?? frameBox;
  return {
    x: Number((bb.x - frameBox.x).toFixed(1)),
    y: Number((bb.y - frameBox.y).toFixed(1)),
    width: Math.max(1, Number(bb.width.toFixed(1))),
    height: Math.max(1, Number(bb.height.toFixed(1)))
  };
}

function buildFontStack(fontFamily?: string, fontPostScriptName?: string): string {
  const parts: string[] = [];
  const ps = fontPostScriptName?.trim();
  const fam = fontFamily?.trim();
  if (ps && ps !== fam) parts.push(ps);
  if (fam) parts.push(fam);
  if (!fam || !/segoe ui|inter|arial/i.test(fam)) {
    parts.push("Segoe UI", "Inter", "Arial", "sans-serif");
  }
  return parts.join(", ");
}

function collectFontFamilies(node: FigmaNode, out: Set<string>): void {
  if (node.visible === false) return;
  if (node.style?.fontFamily) {
    out.add(node.style.fontFamily.trim());
  }
  for (const child of node.children ?? []) {
    collectFontFamilies(child, out);
  }
}

function toTextLayer(
  id: string,
  zIndex: number,
  bindingText: string,
  node: FigmaNode,
  frameBox: FigmaRect,
  overrides?: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    maxWidth?: number;
    autoShrink?: boolean;
    align?: "left" | "center" | "right";
    verticalAlign?: "top" | "middle" | "bottom";
    hideIfEmpty?: boolean;
    shadow?: ReturnType<typeof extractDropShadow>;
    fadeRight?: { startX: number; endX: number };
  }
): TextLayer {
  const box = relBox(node, frameBox);
  const angles = extractTransformAngles(node.relativeTransform);
  const style = node.style;
  const fontSize = Math.max(10, Math.round(style?.fontSize ?? 32));
  const width = Math.max(16, Math.round(overrides?.width ?? box.width));
  const height = Math.max(16, Math.round(overrides?.height ?? box.height));
  const color = extractSolidFillColor(node.fills) ?? "#FFFFFF";
  const shadow = overrides?.shadow ?? extractDropShadow(node.effects);
  const rawWeight = style?.fontWeight ? Math.round(style.fontWeight) : undefined;
  const clampedWeight =
    rawWeight != null ? Math.max(100, Math.min(900, rawWeight)) : undefined;

  return {
    id,
    type: "text",
    zIndex,
    visible: true,
    opacity: Number((node.opacity ?? 1).toFixed(3)),
    x: Math.round(overrides?.x ?? box.x),
    y: Math.round(overrides?.y ?? box.y),
    width,
    height,
    skewX: angles.skewX,
    rotation: angles.rotation,
    text: bindingText,
    fontFamily: buildFontStack(style?.fontFamily, style?.fontPostScriptName),
    fontSize,
    minFontSize: Math.max(10, Math.round(fontSize * 0.45)),
    color,
    bold: (clampedWeight ?? 400) >= 600,
    ...(clampedWeight ? { fontWeight: clampedWeight } : {}),
    italic: Boolean(style?.italic),
    align: overrides?.align ?? mapTextAlignHorizontal(style?.textAlignHorizontal),
    verticalAlign: overrides?.verticalAlign ?? mapTextAlignVertical(style?.textAlignVertical),
    maxWidth: Math.max(16, Math.round(overrides?.maxWidth ?? width - 8)),
    autoShrink: overrides?.autoShrink ?? true,
    hideIfEmpty: overrides?.hideIfEmpty ?? false,
    uppercase: style?.textCase === "UPPER",
    ...(shadow ? { shadow } : {}),
    ...(overrides?.fadeRight ? { fadeRight: overrides.fadeRight } : {})
  };
}

function coversFullFrame(node: FigmaNode, frameBox: FigmaRect): boolean {
  const bb = node.absoluteBoundingBox;
  if (!bb) return false;
  return bb.width >= frameBox.width * 0.9 && bb.height >= frameBox.height * 0.9;
}

function isHelperTimeNode(node: FigmaNode): boolean {
  return /time\s*don'?t\s*move|youtube\s*thumbnail\s*time/i.test(node.name);
}

function isStatGroupKey(name: string): "star" | "pp" | "acc" | "combo" | "live" | null {
  const n = name.trim().toUpperCase();
  if (n === "STAR" || n === "SR" || n === "STARS") return "star";
  if (n === "PP") return "pp";
  if (n === "ACC" || n === "ACCURACY") return "acc";
  if (n === "COMBO" || n === "MAXCOMBO") return "combo";
  if (n === "LIVE") return "live";
  return null;
}

function inferStatBindingFromText(text: string): "star" | "pp" | "acc" | "combo" | null {
  const t = text.trim();
  if (/\*$|★$/.test(t)) return "star";
  if (/pp$/i.test(t)) return "pp";
  if (/%$/.test(t)) return "acc";
  if (/x$/i.test(t) && /\d/.test(t)) return "combo";
  return null;
}

export function classifyThumbnailFrame(
  frame: FigmaNode,
  options: {
    templateId: string;
    templateName: string;
    purpose: "thumbnail" | "video_overlay";
    staticFrameAssetSrc: string;
    ambientFrameAssetSrc?: string;
  }
): { template: Template; result: ClassificationResult } {
  const frameBox = frame.absoluteBoundingBox ?? { x: 0, y: 0, width: 1280, height: 720 };
  const canvasW = Math.max(1, Math.round(frameBox.width));
  const canvasH = Math.max(1, Math.round(frameBox.height));

  const staticNodes: StaticExportNode[] = [];
  const ambientNodes: StaticExportNode[] = [];
  const dynamicLayers: TemplateLayer[] = [];
  const table: ClassifiedNodeEntry[] = [];
  const fontSet = new Set<string>();

  let bgBlurPx = 5;
  let bgDim = 0;
  let bgVignette = 0;
  let bgGradient: BeatmapBgLayer["gradient"] | undefined;
  let hasBeatmapBg = false;
  let ranksBox: FigmaRect | null = null;
  const ranksChildRelBoxes: Record<string, FigmaRect> = {};
  const ranksShadowPad = 60;

  // Determine safe right edge for left-aligned text so it stops before the Ranks emblem
  const ranksNode = (frame.children ?? []).find((c) => /^ranks$/i.test(c.name) && c.visible !== false);
  const safeTextRight = ranksNode?.absoluteBoundingBox
    ? Math.min(canvasW - 40, Math.round(ranksNode.absoluteBoundingBox.x - frameBox.x) - 24)
    : Math.round(canvasW * 0.72);

  for (const child of frame.children ?? []) {
    if (child.visible === false || isHelperTimeNode(child)) {
      table.push({
        id: child.id,
        name: child.name,
        type: child.type,
        classification: "ignored_hidden",
        target: "skipped (hidden/helper)",
        visible: child.visible !== false
      });
      continue;
    }

    // 1. Beatmap Background image
    if (
      /^bg\b|background|map\s*bg/i.test(child.name) ||
      (child.type === "RECTANGLE" &&
        coversFullFrame(child, frameBox) &&
        (child.fills ?? []).some((f) => f.type === "IMAGE" && f.visible !== false))
    ) {
      hasBeatmapBg = true;
      table.push({
        id: child.id,
        name: child.name,
        type: child.type,
        classification: "beatmap_bg",
        target: "beatmap_bg (image source)",
        visible: true
      });
      continue;
    }

    // 1b. Background blur/dim/ambient overlay group ("DON'T TOUCH" without "Frame")
    if (/^don'?t\s*touch$/i.test(child.name) || /^bg\s*(overlay|dim|blur)$/i.test(child.name)) {
      hasBeatmapBg = true;
      for (const sub of child.children ?? []) {
        if (sub.visible === false) continue;
        const blur = extractBackgroundBlur(sub.effects);
        if (blur !== undefined) {
          // Figma BACKGROUND_BLUR radius ~= 2 * Gaussian sigma used by sharp.blur()
          bgBlurPx = Math.max(1, Number((blur / 2).toFixed(1)));
          const grad = extractLinearGradient(sub.fills);
          if (grad && !bgGradient) bgGradient = grad;
          continue;
        }
        // Ambient watermark vector + corner radial glow ellipses -> separate ambient overlay layer (zIndex: 1)
        ambientNodes.push({
          id: sub.id,
          name: `${child.name}/${sub.name}`,
          renderBounds: sub.absoluteRenderBounds ?? sub.absoluteBoundingBox ?? frameBox
        });
      }
      bgDim = bgGradient ? 0 : 0.2;
      bgVignette = ambientNodes.length > 0 ? 0 : 0.35;
      table.push({
        id: child.id,
        name: child.name,
        type: child.type,
        classification: "beatmap_bg",
        target: `beatmap_bg (blur=${bgBlurPx}px, gradient) + ambient_overlay (${ambientNodes.length} nodes)`,
        visible: true
      });
      continue;
    }

    // 2a. Middle Details (Mods + Map Info + Player)
    if (/^middle\s*details$/i.test(child.name)) {
      for (const section of child.children ?? []) {
        if (section.visible === false) {
          table.push({
            id: section.id,
            name: section.name,
            type: section.type,
            classification: "ignored_hidden",
            target: "skipped (hidden)",
            visible: false
          });
          continue;
        }

        if (/^mods$/i.test(section.name)) {
          const box = relBox(section, frameBox);
          const modChildren = section.children ?? [];
          const visibleMods = modChildren.filter((c) => c.visible !== false);
          const sampleMod = visibleMods[0] ?? modChildren[0];
          const iconWidth = Math.max(24, Math.round(sampleMod?.absoluteBoundingBox?.width ?? 100));
          const iconHeight = Math.max(24, Math.round(sampleMod?.absoluteBoundingBox?.height ?? 100));

          let gap = -40;
          if (visibleMods.length >= 2) {
            const sorted = visibleMods
              .slice()
              .sort(
                (a, b) =>
                  (a.absoluteBoundingBox?.x ?? 0) - (b.absoluteBoundingBox?.x ?? 0)
              );
            const dx =
              (sorted[1]!.absoluteBoundingBox?.x ?? 0) -
              (sorted[0]!.absoluteBoundingBox?.x ?? 0);
            gap = Math.round(dx - iconWidth);
          }

          const modShadow = extractDropShadow(sampleMod?.effects);
          const modLayer: ModStripLayer = {
            id: "mods_row",
            type: "mod_strip",
            zIndex: 6,
            visible: true,
            opacity: 1,
            x: Math.round(box.x),
            y: Math.round(box.y),
            width: Math.max(Math.round(box.width), Math.round(safeTextRight - box.x)),
            height: Math.max(iconHeight, Math.round(box.height)),
            skewX: 0,
            rotation: 0,
            mods: "{{score.mods}}",
            iconWidth,
            iconHeight,
            gap,
            align: "left",
            hideNoMod: true,
            ...(modShadow ? { shadow: modShadow } : {})
          };
          dynamicLayers.push(modLayer);
          table.push({
            id: section.id,
            name: section.name,
            type: section.type,
            classification: "dynamic_slot",
            target: `mod_strip ({{score.mods}}, ${iconWidth}x${iconHeight}, gap=${gap})`,
            visible: true
          });
          continue;
        }

        if (/^map\s*info$/i.test(section.name)) {
          const groupShadow = extractDropShadow(section.effects);
          const maskNode = (section.children ?? []).find(
            (c) => c.visible !== false && c.isMask
          );
          const maskGrad = maskNode
            ? (maskNode.fills ?? []).find(
                (f) => f.type === "GRADIENT_LINEAR" && f.visible !== false && f.gradientStops
              )
            : undefined;
          const maskBox = maskNode ? relBox(maskNode, frameBox) : null;

          const textNodes: FigmaNode[] = [];
          const collectTexts = (n: FigmaNode): void => {
            if (n.visible === false) return;
            if (n.type === "TEXT") textNodes.push(n);
            for (const c of n.children ?? []) collectTexts(c);
          };
          collectTexts(section);
          textNodes.sort(
            (a, b) => (a.absoluteBoundingBox?.y ?? 0) - (b.absoluteBoundingBox?.y ?? 0)
          );

          const mapSpecs = [
            { id: "beatmap_artist", binding: "{{beatmap.artist}}" },
            { id: "beatmap_title", binding: "{{beatmap.title}}" },
            { id: "beatmap_version", binding: "[{{beatmap.version}}]" }
          ];

          for (let i = 0; i < textNodes.length && i < mapSpecs.length; i += 1) {
            const tn = textNodes[i]!;
            const spec = mapSpecs[i]!;
            collectFontFamilies(tn, fontSet);
            const tbox = relBox(tn, frameBox);
            const fullW = Math.max(Math.round(tbox.width), Math.round(canvasW - tbox.x));

            // Map Figma's horizontal [MASK] gradient (e.g. 0.50 -> 1.00 across 0..1280) into layer-local fadeRight
            let fadeRight: { startX: number; endX: number } | undefined;
            if (maskBox && maskGrad?.gradientStops && maskGrad.gradientStops.length >= 2) {
              const stops = maskGrad.gradientStops;
              const startPos = stops[0]!.position;
              const endPos = stops[stops.length - 1]!.position;
              const absStart = maskBox.x + maskBox.width * startPos;
              const absEnd = maskBox.x + maskBox.width * endPos;
              const localStart = Math.max(0, Math.min(1, (absStart - tbox.x) / fullW));
              const localEnd = Math.max(localStart + 0.05, Math.min(1, (absEnd - tbox.x) / fullW));
              fadeRight = {
                startX: Number(localStart.toFixed(3)),
                endX: Number(localEnd.toFixed(3))
              };
            }

            dynamicLayers.push(
              toTextLayer(spec.id, 5, spec.binding, tn, frameBox, {
                width: fadeRight ? fullW : Math.max(Math.round(tbox.width), Math.round(safeTextRight - tbox.x)),
                maxWidth: fadeRight ? fullW : Math.max(Math.round(tbox.width), Math.round(safeTextRight - tbox.x)),
                autoShrink: !fadeRight,
                align: "left",
                verticalAlign: "middle",
                shadow: groupShadow ?? extractDropShadow(tn.effects),
                fadeRight
              })
            );
            table.push({
              id: tn.id,
              name: tn.name,
              type: tn.type,
              classification: "dynamic_slot",
              target: `text (${spec.id}: ${spec.binding})`,
              visible: true
            });
          }
          continue;
        }

        if (/^player$/i.test(section.name)) {
          for (const pc of section.children ?? []) {
            if (pc.visible === false) continue;
            if (pc.type === "ELLIPSE" || (pc.fills ?? []).some((f) => f.type === "IMAGE")) {
              const pbox = relBox(pc, frameBox);
              const shadow = extractDropShadow(pc.effects);
              const imgLayer: ImageLayer = {
                id: "player_avatar",
                type: "image",
                zIndex: 5,
                visible: true,
                opacity: Number((pc.opacity ?? 1).toFixed(3)),
                x: Math.round(pbox.x),
                y: Math.round(pbox.y),
                width: Math.round(pbox.width),
                height: Math.round(pbox.height),
                skewX: 0,
                rotation: 0,
                src: "{{player.avatarPath}}",
                mask: pc.type === "ELLIPSE" ? "circle" : "rounded",
                borderRadius:
                  pc.type === "ELLIPSE"
                    ? Math.round(Math.min(pbox.width, pbox.height) / 2)
                    : Math.round(pc.cornerRadius ?? 8),
                fit: "cover",
                borderWidth: 0,
                fallbackColor: "#252A40",
                fallbackText: "osu!",
                ...(shadow ? { shadow } : {})
              };
              dynamicLayers.push(imgLayer);
              table.push({
                id: pc.id,
                name: pc.name,
                type: pc.type,
                classification: "dynamic_slot",
                target: "image (player_avatar: {{player.avatarPath}}, mask=circle)",
                visible: true
              });
            } else if (pc.type === "TEXT") {
              collectFontFamilies(pc, fontSet);
              const pbox = relBox(pc, frameBox);
              const expandedW = Math.max(
                Math.round(pbox.width),
                Math.round(safeTextRight - pbox.x)
              );
              dynamicLayers.push(
                toTextLayer("player_nick", 5, "{{player.username}}", pc, frameBox, {
                  width: expandedW,
                  maxWidth: expandedW,
                  align: "left",
                  verticalAlign: "middle"
                })
              );
              table.push({
                id: pc.id,
                name: pc.name,
                type: pc.type,
                classification: "dynamic_slot",
                target: "text (player_nick: {{player.username}})",
                visible: true
              });
            }
          }
          continue;
        }
      }
      continue;
    }

    // 2b. Map Details (Stat pills: static pill shape -> static PNG, dynamic stat text -> TextLayer)
    if (/^map\s*details$/i.test(child.name)) {
      for (const pillGroup of child.children ?? []) {
        if (pillGroup.visible === false) {
          table.push({
            id: pillGroup.id,
            name: pillGroup.name,
            type: pillGroup.type,
            classification: "ignored_hidden",
            target: "skipped (hidden pill)",
            visible: false
          });
          continue;
        }

        const pillBox = relBox(pillGroup, frameBox);
        const shapeNode = (pillGroup.children ?? []).find(
          (c) => c.visible !== false && c.type !== "TEXT"
        );
        const textNode = (pillGroup.children ?? []).find(
          (c) => c.visible !== false && c.type === "TEXT"
        );

        let statKey = isStatGroupKey(pillGroup.name);
        if (!statKey && textNode?.characters) {
          statKey = inferStatBindingFromText(textNode.characters);
        }

        if (shapeNode) {
          staticNodes.push({
            id: shapeNode.id,
            name: `${pillGroup.name}/${shapeNode.name}`,
            renderBounds:
              shapeNode.absoluteRenderBounds ?? shapeNode.absoluteBoundingBox ?? frameBox
          });
          table.push({
            id: shapeNode.id,
            name: `${pillGroup.name}/${shapeNode.name}`,
            type: shapeNode.type,
            classification: "static_design",
            target: `static PNG (${options.staticFrameAssetSrc})`,
            visible: true
          });
        }

        if (textNode && statKey && statKey !== "live") {
          collectFontFamilies(textNode, fontSet);
          const bindingMap: Record<"star" | "pp" | "acc" | "combo", { id: string; text: string }> = {
            star: { id: "stat_sr", text: "{{beatmap.starRating}}*" },
            pp: { id: "stat_pp", text: "{{score.pp}}pp" },
            acc: { id: "stat_acc", text: "{{score.accuracy}}%" },
            combo: { id: "stat_combo", text: "{{score.maxCombo}}x" }
          };
          const spec = bindingMap[statKey];
          const innerPadX = 14;
          dynamicLayers.push(
            toTextLayer(spec.id, 6, spec.text, textNode, frameBox, {
              x: Math.round(pillBox.x + innerPadX),
              y: Math.round(pillBox.y + 4),
              width: Math.max(40, Math.round(pillBox.width - innerPadX * 2)),
              height: Math.max(24, Math.round(pillBox.height - 8)),
              maxWidth: Math.max(40, Math.round(pillBox.width - innerPadX * 2 - 4)),
              align: "center",
              verticalAlign: "middle"
            })
          );
          table.push({
            id: textNode.id,
            name: `${pillGroup.name}/${textNode.name}`,
            type: textNode.type,
            classification: "dynamic_slot",
            target: `text (${spec.id}: ${spec.text})`,
            visible: true
          });
        } else if (textNode && statKey === "live") {
          // LIVE badge is static decorative text if visible
          staticNodes.push({
            id: textNode.id,
            name: `${pillGroup.name}/${textNode.name}`,
            renderBounds: textNode.absoluteRenderBounds ?? textNode.absoluteBoundingBox ?? frameBox
          });
          table.push({
            id: textNode.id,
            name: `${pillGroup.name}/${textNode.name}`,
            type: textNode.type,
            classification: "static_design",
            target: `static PNG (${options.staticFrameAssetSrc})`,
            visible: true
          });
        }
      }
      continue;
    }

    // 2c. Ranks (Grade icon slot — sized with shadowPad so unified 400px grade PNGs align to the exact Figma pixel)
    if (/^ranks$/i.test(child.name)) {
      const rankChildren = child.children ?? [];
      const boxes = rankChildren
        .map((c) => c.absoluteBoundingBox)
        .filter((b): b is FigmaRect => Boolean(b));
      let minX = (child.absoluteBoundingBox?.x ?? frameBox.x + 864) - frameBox.x;
      let minY = (child.absoluteBoundingBox?.y ?? frameBox.y + 30) - frameBox.y;
      let maxX = minX + (child.absoluteBoundingBox?.width ?? 360);
      let maxY = minY + (child.absoluteBoundingBox?.height ?? 400);
      for (const b of boxes) {
        minX = Math.min(minX, b.x - frameBox.x);
        minY = Math.min(minY, b.y - frameBox.y);
        maxX = Math.max(maxX, b.x + b.width - frameBox.x);
        maxY = Math.max(maxY, b.y + b.height - frameBox.y);
      }

      ranksBox = {
        x: Math.round(minX),
        y: Math.round(minY),
        width: Math.max(64, Math.round(maxX - minX)),
        height: Math.max(64, Math.round(maxY - minY))
      };

      for (const rc of rankChildren) {
        const gKey = inferGradeKey(rc);
        if (gKey && rc.absoluteBoundingBox) {
          ranksChildRelBoxes[gKey] = relBox(rc, frameBox);
        }
      }

      const gradeLayer: GradeIconLayer = {
        id: "grade_emblem",
        type: "grade_icon",
        zIndex: 6,
        visible: true,
        opacity: 1,
        x: ranksBox.x - ranksShadowPad,
        y: ranksBox.y - ranksShadowPad,
        width: ranksBox.width + ranksShadowPad * 2,
        height: ranksBox.height + ranksShadowPad * 2,
        skewX: 0,
        rotation: 0,
        grade: "{{score.grade}}",
        fit: "fill"
      };
      dynamicLayers.push(gradeLayer);
      table.push({
        id: child.id,
        name: child.name,
        type: child.type,
        classification: "dynamic_slot",
        target: "grade_icon ({{score.grade}}) + unified 400px grade PNG export",
        visible: true
      });
      continue;
    }

    // 2d. Custom middle message text
    if (
      child.type === "TEXT" &&
      (/insert\s*text|message|caption|headline/i.test(child.name) ||
        (child.absoluteBoundingBox != null &&
          child.absoluteBoundingBox.width >= canvasW * 0.5 &&
          child.absoluteBoundingBox.y - frameBox.y >= canvasH * 0.65 &&
          child.absoluteBoundingBox.y - frameBox.y <= canvasH * 0.9))
    ) {
      collectFontFamilies(child, fontSet);
      const box = relBox(child, frameBox);
      const lineHeight = child.style?.lineHeightPx ?? child.style?.fontSize ?? box.height;
      const topAlignedSingleLine =
        (child.style?.textAlignVertical ?? "TOP").toUpperCase() === "TOP" &&
        lineHeight > 0 &&
        lineHeight < box.height;
      dynamicLayers.push(
        toTextLayer("custom_message", 7, "{{custom.message}}", child, frameBox, {
          ...(topAlignedSingleLine ? { height: Math.round(lineHeight) } : {}),
          align: "center",
          verticalAlign: "middle",
          hideIfEmpty: true
        })
      );
      table.push({
        id: child.id,
        name: child.name,
        type: child.type,
        classification: "dynamic_slot",
        target: "text (custom_message: {{custom.message}}, hideIfEmpty=true)",
        visible: true
      });
      continue;
    }

    // 4. Pure static decorative containers (Title osu! badge, Frame DON'T TOUCH outer border, etc.)
    staticNodes.push({
      id: child.id,
      name: child.name,
      renderBounds: child.absoluteRenderBounds ?? child.absoluteBoundingBox ?? frameBox
    });
    table.push({
      id: child.id,
      name: child.name,
      type: child.type,
      classification: "static_design",
      target: `static PNG (${options.staticFrameAssetSrc})`,
      visible: true
    });
  }

  const layers: TemplateLayer[] = [];

  if (hasBeatmapBg || options.purpose === "thumbnail") {
    const bgLayer: BeatmapBgLayer = {
      id: "bg",
      type: "beatmap_bg",
      zIndex: 0,
      visible: true,
      opacity: 1,
      x: 0,
      y: 0,
      width: canvasW,
      height: canvasH,
      skewX: 0,
      rotation: 0,
      src: "{{beatmap.backgroundPath}}",
      blurPx: bgBlurPx,
      dim: bgDim,
      vignette: bgVignette,
      ...(bgGradient ? { gradient: bgGradient } : {}),
      fallbackColor: "#181C24"
    };
    layers.push(bgLayer);
  }

  if (ambientNodes.length > 0 && options.ambientFrameAssetSrc) {
    const ambientLayer: StaticPngLayer = {
      id: "figma_ambient_overlay",
      type: "static_png",
      zIndex: 1,
      visible: true,
      opacity: 1,
      x: 0,
      y: 0,
      width: canvasW,
      height: canvasH,
      skewX: 0,
      rotation: 0,
      src: options.ambientFrameAssetSrc,
      fit: "fill",
      optional: true
    };
    layers.push(ambientLayer);
  }

  if (staticNodes.length > 0) {
    const staticLayer: StaticPngLayer = {
      id: "figma_static_frame",
      type: "static_png",
      zIndex: 2,
      visible: true,
      opacity: 1,
      x: 0,
      y: 0,
      width: canvasW,
      height: canvasH,
      skewX: 0,
      rotation: 0,
      src: options.staticFrameAssetSrc,
      fit: "fill",
      optional: false
    };
    layers.push(staticLayer);
  }

  layers.push(...dynamicLayers);

  const template = TemplateSchema.parse({
    id: options.templateId,
    name: options.templateName,
    purpose: options.purpose,
    canvas: { width: canvasW, height: canvasH },
    referenceResolution: { width: canvasW, height: canvasH },
    placement: {
      anchor: "top-left",
      offsetX: 0,
      offsetY: 0,
      scaleWithVideo: options.purpose === "video_overlay"
    },
    layers
  });

  return {
    template,
    result: {
      frame,
      frameBox,
      staticNodes,
      ambientNodes,
      ranksBox,
      ranksChildRelBoxes,
      ranksShadowPad,
      layers: template.layers,
      table,
      fontFamilies: [...fontSet].sort()
    }
  };
}
