export type InferredSlot =
  | { kind: "image"; token: "{{player.avatarPath}}" }
  | { kind: "flag"; token: "{{player.countryCode}}" }
  | { kind: "mod_strip"; token: "{{score.mods}}" }
  | { kind: "grade_icon"; token: "{{score.grade}}" }
  | { kind: "beatmap_bg"; token: "{{beatmap.backgroundPath}}" }
  | { kind: "text"; token: string };

const SLOT_RULES: ReadonlyArray<{ pattern: RegExp; slot: InferredSlot }> = [
  { pattern: /(^|[^a-z])(avatar|pfp|profil[_\s-]?foto|player[_\s-]?pic)([^a-z]|$)/i, slot: { kind: "image", token: "{{player.avatarPath}}" } },
  { pattern: /(^|[^a-z])(flag|bayrak|country[_\s-]?flag)([^a-z]|$)/i, slot: { kind: "flag", token: "{{player.countryCode}}" } },
  { pattern: /(^|[^a-z])(mod[_\s-]?strip|mods|modlar)([^a-z]|$)/i, slot: { kind: "mod_strip", token: "{{score.mods}}" } },
  { pattern: /(^|[^a-z])(grade|rank[_\s-]?icon|emblem|derece)([^a-z]|$)/i, slot: { kind: "grade_icon", token: "{{score.grade}}" } },
  { pattern: /(^|[^a-z])(beatmap[_\s-]?bg|arka[_\s-]?plan|background|^bg$)([^a-z]|$)/i, slot: { kind: "beatmap_bg", token: "{{beatmap.backgroundPath}}" } },
  { pattern: /(^|[^a-z])(global[_\s-]?rank|dunya[_\s-]?sira)([^a-z]|$)/i, slot: { kind: "text", token: "#{{player.globalRank}}" } },
  { pattern: /(^|[^a-z])(country[_\s-]?rank|ulke[_\s-]?sira)([^a-z]|$)/i, slot: { kind: "text", token: "#{{player.countryRank}}" } },
  { pattern: /(^|[^a-z])(username|player[_\s-]?name|nick|oyuncu)([^a-z]|$)/i, slot: { kind: "text", token: "{{player.username}}" } },
  { pattern: /(^|[^a-z])(artist|sanatci)([^a-z]|$)/i, slot: { kind: "text", token: "{{beatmap.artist}}" } },
  { pattern: /(^|[^a-z])(title|song[_\s-]?title|parca|sarki)([^a-z]|$)/i, slot: { kind: "text", token: "{{beatmap.title}}" } },
  { pattern: /(^|[^a-z])(version|diff|difficulty|zorluk)([^a-z]|$)/i, slot: { kind: "text", token: "[{{beatmap.version}}]" } },
  { pattern: /(^|[^a-z])(creator|mapper)([^a-z]|$)/i, slot: { kind: "text", token: "{{beatmap.creator}}" } },
  { pattern: /(^|[^a-z])(star[_\s-]?rating|stars|^sr$|stat[_\s-]?sr|yildiz)([^a-z]|$)/i, slot: { kind: "text", token: "{{beatmap.starRating}}*" } },
  { pattern: /(^|[^a-z])(stat[_\s-]?pp|^pp$|pp[_\s-]?value|performance)([^a-z]|$)/i, slot: { kind: "text", token: "{{score.pp}}pp" } },
  { pattern: /(^|[^a-z])(accuracy|stat[_\s-]?acc|^acc$|isabet)([^a-z]|$)/i, slot: { kind: "text", token: "{{score.accuracy}}%" } },
  { pattern: /(^|[^a-z])(max[_\s-]?combo|stat[_\s-]?combo|combo|kombo)([^a-z]|$)/i, slot: { kind: "text", token: "{{score.maxCombo}}x" } },
  { pattern: /(^|[^a-z])(custom[_\s-]?message|message|mesaj)([^a-z]|$)/i, slot: { kind: "text", token: "{{custom.message}}" } },
  { pattern: /(^|[^a-z])(total[_\s-]?score|puan)([^a-z]|$)/i, slot: { kind: "text", token: "{{score.totalScore}}" } },
  { pattern: /(^|[^a-z])(n300|hit300)([^a-z]|$)/i, slot: { kind: "text", token: "{{score.n300}}" } },
  { pattern: /(^|[^a-z])(n100|hit100)([^a-z]|$)/i, slot: { kind: "text", token: "{{score.n100}}" } },
  { pattern: /(^|[^a-z])(n50|hit50)([^a-z]|$)/i, slot: { kind: "text", token: "{{score.n50}}" } },
  { pattern: /(^|[^a-z])(nmiss|misses|miss)([^a-z]|$)/i, slot: { kind: "text", token: "{{score.nMiss}}" } }
];

export function inferPlaceholderFromName(rawName: string): InferredSlot | null {
  const cleaned = rawName.trim();
  if (cleaned.length === 0) return null;
  for (const rule of SLOT_RULES) {
    if (rule.pattern.test(cleaned)) {
      return rule.slot;
    }
  }
  return null;
}

function getAttr(tag: string, name: string): string | null {
  const regex = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i");
  const match = tag.match(regex);
  if (!match) return null;
  return match[2] ?? match[3] ?? null;
}

function parseNumericAttr(raw: string | null): number | null {
  if (!raw) return null;
  const num = Number.parseFloat(raw.replace(/px|pt/gi, "").trim());
  return Number.isFinite(num) ? num : null;
}

export function parseSvgDimensions(svgText: string): { width: number; height: number } {
  const openTagMatch = svgText.match(/<svg\b[^>]*>/i);
  if (!openTagMatch) {
    return { width: 1280, height: 720 };
  }
  const tag = openTagMatch[0];
  const viewBox = getAttr(tag, "viewBox");
  let w = parseNumericAttr(getAttr(tag, "width"));
  let h = parseNumericAttr(getAttr(tag, "height"));

  if (viewBox) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number.parseFloat);
    if (parts.length === 4 && parts.every((n) => Number.isFinite(n)) && parts[2] > 0 && parts[3] > 0) {
      if (!w || w <= 0) w = parts[2];
      if (!h || h <= 0) h = parts[3];
    }
  }

  return {
    width: Math.max(16, Math.round(w && w > 0 ? w : 1280)),
    height: Math.max(16, Math.round(h && h > 0 ? h : 720))
  };
}

export interface ExtractedSvgLayer {
  id: string;
  name: string;
  kind: "text" | "svg_fragment";
  textContent?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize?: number;
  fill?: string;
  svgMarkup?: string;
}

function stripXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

function sanitizeLayerId(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * Splits a root <svg> document into top-level logical layers (<g>, <text>, shapes)
 * while preserving <defs> in every vector fragment so gradients and clips keep working.
 */
export function extractSvgTopLevelLayers(svgText: string): {
  canvas: { width: number; height: number };
  layers: ExtractedSvgLayer[];
} {
  const canvas = parseSvgDimensions(svgText);
  const openTagMatch = svgText.match(/<svg\b[^>]*>/i);
  const closeIdx = svgText.toLowerCase().lastIndexOf("</svg>");
  if (!openTagMatch || closeIdx < 0) {
    return { canvas, layers: [] };
  }

  const rootOpen = openTagMatch[0];
  const rootViewBox = getAttr(rootOpen, "viewBox") ?? `0 0 ${canvas.width} ${canvas.height}`;
  const innerStart = (openTagMatch.index ?? 0) + rootOpen.length;
  const inner = svgText.slice(innerStart, closeIdx);

  // Extract <defs> blocks so every fragment stays self-contained.
  const defsMatches = inner.match(/<defs\b[\s\S]*?<\/defs>/gi) ?? [];
  const defsMarkup = defsMatches.join("\n");
  const body = inner.replace(/<defs\b[\s\S]*?<\/defs>/gi, "").replace(/<!--[\s\S]*?-->/g, "");

  const layers: ExtractedSvgLayer[] = [];
  const tagTokenRegex = /<(\/?)([a-zA-Z][\w:-]*)\b([^>]*?)(\/?)>/g;

  let depth = 0;
  let blockStart = -1;
  let blockTag = "";
  let blockOpenAttrs = "";
  let counter = 0;

  let match: RegExpExecArray | null;
  while ((match = tagTokenRegex.exec(body)) !== null) {
    const isClosing = match[1] === "/";
    const tagName = match[2].toLowerCase();
    const attrs = match[3] ?? "";
    const isSelfClosing = match[4] === "/";

    if (tagName === "title" || tagName === "desc" || tagName === "metadata" || tagName === "style") {
      continue;
    }

    if (depth === 0 && !isClosing) {
      if (isSelfClosing) {
        const rawFragment = body.slice(match.index, tagTokenRegex.lastIndex);
        pushFragmentLayer(tagName, `<${tagName}${attrs}/>`, rawFragment);
      } else {
        depth = 1;
        blockStart = match.index;
        blockTag = tagName;
        blockOpenAttrs = `<${tagName}${attrs}>`;
      }
      continue;
    }

    if (depth > 0) {
      if (isClosing) {
        depth -= 1;
        if (depth === 0 && blockStart >= 0) {
          const rawFragment = body.slice(blockStart, tagTokenRegex.lastIndex);
          pushFragmentLayer(blockTag, blockOpenAttrs, rawFragment);
          blockStart = -1;
          blockTag = "";
          blockOpenAttrs = "";
        }
      } else if (!isSelfClosing) {
        depth += 1;
      }
    }
  }

  function pushFragmentLayer(tagName: string, openTag: string, rawFragment: string): void {
    counter += 1;
    const rawName =
      getAttr(openTag, "data-name") ??
      getAttr(openTag, "inkscape:label") ??
      getAttr(openTag, "id") ??
      `${tagName}_${counter}`;
    const id = sanitizeLayerId(rawName, `layer_${counter}`);

    if (tagName === "text") {
      const innerText = stripXmlEntities(rawFragment.replace(/<[^>]+>/g, ""));
      const x = Math.round(parseNumericAttr(getAttr(openTag, "x")) ?? 0);
      const y = Math.round(parseNumericAttr(getAttr(openTag, "y")) ?? 40);
      const fontSize = Math.max(10, Math.round(parseNumericAttr(getAttr(openTag, "font-size")) ?? 28));
      const fill = getAttr(openTag, "fill") ?? "#FFFFFF";
      const approxWidth = Math.max(80, Math.min(canvas.width, Math.round((innerText.length || 6) * fontSize * 0.62)));
      const approxHeight = Math.max(24, Math.round(fontSize * 1.4));
      if (innerText.length > 0) {
        layers.push({
          id,
          name: rawName,
          kind: "text",
          textContent: innerText,
          x,
          y: Math.max(0, y - fontSize),
          width: approxWidth,
          height: approxHeight,
          fontSize,
          fill
        });
        return;
      }
    }

    const wrappedSvg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${canvas.width}" height="${canvas.height}" viewBox="${rootViewBox}">` +
      defsMarkup +
      rawFragment +
      `</svg>`;

    layers.push({
      id,
      name: rawName,
      kind: "svg_fragment",
      x: 0,
      y: 0,
      width: canvas.width,
      height: canvas.height,
      svgMarkup: wrappedSvg
    });
  }

  return { canvas, layers };
}
