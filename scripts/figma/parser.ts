import dns from "node:dns";
import { readFileSync } from "node:fs";
import type { LayerShadow } from "@osu-render/contracts";

try {
  dns.setDefaultResultOrder("ipv4first");
} catch {
  // Some environments disallow overriding the DNS result order; ignore.
}

export interface FigmaColor {
  r: number;
  g: number;
  b: number;
  a?: number;
}

export interface FigmaRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FigmaGradientStop {
  position: number;
  color: FigmaColor;
}

export interface FigmaPaint {
  type: string;
  visible?: boolean;
  opacity?: number;
  color?: FigmaColor;
  gradientHandlePositions?: Array<{ x: number; y: number }>;
  gradientStops?: FigmaGradientStop[];
  imageRef?: string;
}

export interface FigmaEffect {
  type: string;
  visible?: boolean;
  radius?: number;
  color?: FigmaColor;
  offset?: { x: number; y: number };
  spread?: number;
}

export interface FigmaTypeStyle {
  fontFamily?: string;
  fontPostScriptName?: string;
  fontSize?: number;
  fontWeight?: number;
  italic?: boolean;
  textAlignHorizontal?: string;
  textAlignVertical?: string;
  letterSpacing?: number;
  lineHeightPx?: number;
  textCase?: string;
}

export interface FigmaPathGeometry {
  path: string;
  windingRule?: string;
}

export interface FigmaNode {
  id: string;
  name: string;
  type: string;
  visible?: boolean;
  opacity?: number;
  blendMode?: string;
  size?: { x: number; y: number } | null;
  absoluteBoundingBox?: FigmaRect | null;
  absoluteRenderBounds?: FigmaRect | null;
  relativeTransform?: [[number, number, number], [number, number, number]] | null;
  rotation?: number | null;
  cornerRadius?: number | null;
  clipsContent?: boolean | null;
  isMask?: boolean;
  characters?: string | null;
  style?: FigmaTypeStyle | null;
  fills?: FigmaPaint[];
  strokes?: FigmaPaint[];
  strokeWeight?: number | null;
  effects?: FigmaEffect[];
  fillGeometry?: FigmaPathGeometry[];
  strokeGeometry?: FigmaPathGeometry[];
  children?: FigmaNode[];
}

export interface FigmaFileResponse {
  name: string;
  lastModified: string;
  version: string;
  document: FigmaNode;
}

export interface ParsedFigmaUrl {
  fileKey: string;
  nodeId: string | null;
}

const FIGMA_DESIGN_PREFIXES = ["design", "file", "board", "proto", "slides"];

export function parseFigmaUrl(rawUrl: string): ParsedFigmaUrl {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw new Error("Figma URL is empty.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Figma URL: "${rawUrl}".`);
  }

  if (parsed.protocol !== "https:") {
    throw new Error(`Figma URL must use https protocol, got "${parsed.protocol}".`);
  }

  const host = parsed.hostname.toLowerCase();
  const hostOk =
    host === "figma.com" ||
    host === "www.figma.com" ||
    host === "draft.figma.com" ||
    host.endsWith(".figma.com");
  if (!hostOk) {
    throw new Error(`Not a Figma host: "${parsed.hostname}".`);
  }

  const segments = parsed.pathname.split("/").filter((segment) => segment.length > 0);
  if (segments.length < 2) {
    throw new Error(`Figma URL is missing a file type and key: "${rawUrl}".`);
  }

  const maybeType = segments[0]!.toLowerCase();
  const keyIndex = FIGMA_DESIGN_PREFIXES.includes(maybeType) ? 1 : 0;
  const fileKey = segments[keyIndex];
  if (!fileKey) {
    throw new Error(`Figma URL is missing a file key: "${rawUrl}".`);
  }

  const rawNodeId = parsed.searchParams.get("node-id");
  const nodeId = rawNodeId && rawNodeId.trim().length > 0 ? rawNodeId.trim().replace(/-/g, ":") : null;

  return { fileKey, nodeId };
}

export function loadEnvFile(envPath: string): Record<string, string> {
  const result: Record<string, string> = {};

  let content: string;
  try {
    content = readFileSync(envPath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return {};
    }
    throw error;
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;

    const separatorIndex = line.indexOf("=");
    if (separatorIndex <= 0) continue;

    const key = line.slice(0, separatorIndex).trim();
    if (key.length === 0) continue;

    let value = line.slice(separatorIndex + 1).trim();
    const first = value.charAt(0);
    if (value.length >= 2 && (first === '"' || first === "'") && value.endsWith(first)) {
      value = value.slice(1, -1);
    }

    result[key] = value;
  }

  return result;
}

export class FigmaRateLimitError extends Error {
  readonly retryAfterSeconds: number;
  readonly planTier: string | null;

  constructor(url: string, retryAfterSeconds: number, planTier: string | null) {
    super(
      `Rate limited by ${redact(url)} (HTTP 429, Retry-After=${retryAfterSeconds}s${planTier ? `, tier=${planTier}` : ""}).`
    );
    this.name = "FigmaRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
    this.planTier = planTier;
  }
}

export interface FigmaFetchOptions {
  token?: string;
  timeoutMs?: number;
  maxRetries?: number;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export async function figmaFetchWithRetry(url: string, options: FigmaFetchOptions = {}): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxRetries = options.maxRetries ?? 3;

  const headers: Record<string, string> = {};
  if (options.token && options.token.length > 0) {
    headers["X-Figma-Token"] = options.token;
  }

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    let response: Response;
    try {
      response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (error) {
      lastError = new Error(`Request to ${redact(url)} failed: ${describeError(error)}`);
      if (attempt < maxRetries) {
        await sleep(2 ** attempt * 500);
        continue;
      }
      throw lastError;
    }

    if (response.ok) {
      return response;
    }

    if (response.status === 403) {
      throw new Error(
        "Figma API returned 403 Forbidden (check token scope or file export permissions)."
      );
    }

    if (response.status === 429) {
      const rawRetry = response.headers.get("retry-after");
      const retrySec = rawRetry ? Number.parseFloat(rawRetry.trim()) : 5;
      const safeRetrySec = Number.isFinite(retrySec) && retrySec >= 0 ? Math.ceil(retrySec) : 5;
      const planTier = response.headers.get("x-figma-plan-tier");
      const rateErr = new FigmaRateLimitError(url, safeRetrySec, planTier);

      // Starter/paywall multi-hour limits cannot be waited out in a CLI run; surface immediately for fallback.
      if (safeRetrySec > 60 || attempt >= maxRetries) {
        throw rateErr;
      }

      const waitMs = Math.min((safeRetrySec + 1) * 1000, 65_000);
      console.warn(
        `[figma] HTTP 429 on ${redact(url)}; waiting ${Math.ceil(waitMs / 1000)}s before retry ${attempt + 1}/${maxRetries}...`
      );
      await sleep(waitMs);
      continue;
    }

    throw new Error(`Request to ${redact(url)} failed with HTTP ${response.status} ${response.statusText}.`);
  }

  throw lastError ?? new Error(`Request to ${redact(url)} failed.`);
}

function redact(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "<url>";
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function fetchFigmaFile(fileKey: string, token: string): Promise<FigmaFileResponse> {
  const response = await figmaFetchWithRetry(
    `https://api.figma.com/v1/files/${encodeURIComponent(fileKey)}`,
    { token }
  );
  return (await response.json()) as FigmaFileResponse;
}

export async function fetchFigmaFileImages(
  fileKey: string,
  token: string
): Promise<Record<string, string>> {
  const response = await figmaFetchWithRetry(
    `https://api.figma.com/v1/files/${encodeURIComponent(fileKey)}/images`,
    { token }
  );
  const json = (await response.json()) as { meta?: { images?: Record<string, string> } };
  return json.meta?.images ?? {};
}

export async function fetchFigmaNodesWithGeometry(
  fileKey: string,
  nodeIds: readonly string[],
  token: string
): Promise<Record<string, FigmaNode>> {
  const unique = Array.from(new Set(nodeIds.filter((id) => id && id.length > 0)));
  if (unique.length === 0) return {};
  const query = new URLSearchParams({
    ids: unique.join(","),
    geometry: "paths"
  });
  const response = await figmaFetchWithRetry(
    `https://api.figma.com/v1/files/${encodeURIComponent(fileKey)}/nodes?${query.toString()}`,
    { token }
  );
  const json = (await response.json()) as {
    nodes?: Record<string, { document?: FigmaNode } | null>;
  };
  const out: Record<string, FigmaNode> = {};
  for (const [id, entry] of Object.entries(json.nodes ?? {})) {
    if (entry?.document) out[id] = entry.document;
  }
  return out;
}

export interface FigmaImageOptions {
  scale?: number;
  useAbsoluteBounds?: boolean;
  contentsOnly?: boolean;
  batchSize?: number;
}

export async function fetchFigmaImages(
  fileKey: string,
  nodeIds: readonly string[],
  token: string,
  opts: FigmaImageOptions = {}
): Promise<Record<string, string | null>> {
  const scale = opts.scale ?? 2;
  const useAbsoluteBounds = opts.useAbsoluteBounds ?? false;
  const contentsOnly = opts.contentsOnly ?? true;
  const batchSize = opts.batchSize ?? 40;

  const unique = Array.from(new Set(nodeIds.filter((id) => id && id.length > 0)));
  const merged: Record<string, string | null> = {};

  for (let start = 0; start < unique.length; start += batchSize) {
    const batch = unique.slice(start, start + batchSize);
    if (batch.length === 0) continue;

    const query = new URLSearchParams({
      ids: batch.join(","),
      format: "png",
      scale: String(scale),
      use_absolute_bounds: String(useAbsoluteBounds),
      contents_only: String(contentsOnly)
    });

    const response = await figmaFetchWithRetry(
      `https://api.figma.com/v1/images/${encodeURIComponent(fileKey)}?${query.toString()}`,
      { token }
    );
    const json = (await response.json()) as { err?: string | null; images?: Record<string, string | null> };

    if (json.images) {
      for (const [nodeId, url] of Object.entries(json.images)) {
        merged[nodeId] = url ?? null;
      }
    }
  }

  return merged;
}

export async function downloadPngBuffer(imageUrl: string, timeoutMs?: number): Promise<Buffer> {
  const response = await figmaFetchWithRetry(imageUrl, { timeoutMs: timeoutMs ?? 30_000 });
  return Buffer.from(await response.arrayBuffer());
}

export function pruneFigmaNode(node: FigmaNode): FigmaNode {
  const pruned: FigmaNode = {
    id: node.id,
    name: node.name,
    type: node.type,
    visible: node.visible ?? true,
    opacity: node.opacity ?? 1
  };

  if (node.blendMode != null) pruned.blendMode = node.blendMode;
  if (node.size != null) pruned.size = node.size;
  if (node.absoluteBoundingBox != null) pruned.absoluteBoundingBox = node.absoluteBoundingBox;
  if (node.absoluteRenderBounds != null) pruned.absoluteRenderBounds = node.absoluteRenderBounds;
  if (node.relativeTransform != null) pruned.relativeTransform = node.relativeTransform;
  if (node.rotation != null) pruned.rotation = node.rotation;
  if (node.cornerRadius != null) pruned.cornerRadius = node.cornerRadius;
  if (node.clipsContent != null) pruned.clipsContent = node.clipsContent;
  if (node.isMask) pruned.isMask = true;
  if (node.characters != null) pruned.characters = node.characters;

  if (node.style) pruned.style = pruneTypeStyle(node.style);

  if (node.fills && node.fills.length > 0) pruned.fills = node.fills.map(prunePaint);
  if (node.strokes && node.strokes.length > 0) pruned.strokes = node.strokes.map(prunePaint);
  if (node.strokeWeight != null) pruned.strokeWeight = node.strokeWeight;
  if (node.effects && node.effects.length > 0) pruned.effects = node.effects.map(pruneEffect);

  if (node.children && node.children.length > 0) {
    pruned.children = node.children.map(pruneFigmaNode);
  }

  return pruned;
}

function pruneTypeStyle(style: FigmaTypeStyle): FigmaTypeStyle {
  const pruned: FigmaTypeStyle = {};
  if (style.fontFamily !== undefined) pruned.fontFamily = style.fontFamily;
  if (style.fontPostScriptName !== undefined) pruned.fontPostScriptName = style.fontPostScriptName;
  if (style.fontSize !== undefined) pruned.fontSize = style.fontSize;
  if (style.fontWeight !== undefined) pruned.fontWeight = style.fontWeight;
  if (style.italic !== undefined) pruned.italic = style.italic;
  if (style.textAlignHorizontal !== undefined) pruned.textAlignHorizontal = style.textAlignHorizontal;
  if (style.textAlignVertical !== undefined) pruned.textAlignVertical = style.textAlignVertical;
  if (style.letterSpacing !== undefined) pruned.letterSpacing = style.letterSpacing;
  if (style.lineHeightPx !== undefined) pruned.lineHeightPx = style.lineHeightPx;
  if (style.textCase !== undefined) pruned.textCase = style.textCase;
  return pruned;
}

function prunePaint(paint: FigmaPaint): FigmaPaint {
  const pruned: FigmaPaint = { type: paint.type };
  if (paint.visible !== undefined) pruned.visible = paint.visible;
  if (paint.opacity !== undefined) pruned.opacity = paint.opacity;
  if (paint.color !== undefined) pruned.color = paint.color;
  if (paint.gradientHandlePositions !== undefined) pruned.gradientHandlePositions = paint.gradientHandlePositions;
  if (paint.gradientStops !== undefined) pruned.gradientStops = paint.gradientStops;
  if (paint.imageRef !== undefined) pruned.imageRef = paint.imageRef;
  return pruned;
}

function pruneEffect(effect: FigmaEffect): FigmaEffect {
  const pruned: FigmaEffect = { type: effect.type };
  if (effect.visible !== undefined) pruned.visible = effect.visible;
  if (effect.radius !== undefined) pruned.radius = effect.radius;
  if (effect.color !== undefined) pruned.color = effect.color;
  if (effect.offset !== undefined) pruned.offset = effect.offset;
  if (effect.spread !== undefined) pruned.spread = effect.spread;
  return pruned;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function toHexByte(channel01: number): string {
  return Math.round(clamp01(channel01) * 255)
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();
}

export function figmaColorToHex(color: FigmaColor): string {
  return `#${toHexByte(color.r)}${toHexByte(color.g)}${toHexByte(color.b)}`;
}

export function figmaColorToRgba(color: FigmaColor, extraOpacity = 1): string {
  const alpha = clamp01((color.a ?? 1) * extraOpacity);
  if (alpha >= 0.995) {
    return figmaColorToHex(color);
  }
  const r = Math.round(clamp01(color.r) * 255);
  const g = Math.round(clamp01(color.g) * 255);
  const b = Math.round(clamp01(color.b) * 255);
  return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`;
}

export function extractSolidFillColor(fills?: readonly FigmaPaint[]): string | undefined {
  if (!Array.isArray(fills)) return undefined;
  const solid = fills.find((f) => f.type === "SOLID" && f.visible !== false && f.color);
  if (!solid?.color) return undefined;
  return figmaColorToRgba(solid.color, solid.opacity ?? 1);
}

export function extractDropShadow(effects?: readonly FigmaEffect[]): LayerShadow | undefined {
  if (!Array.isArray(effects)) return undefined;
  const shadows = effects.filter(
    (e) => e.type === "DROP_SHADOW" && e.visible !== false && (e.radius ?? 0) >= 0
  );
  if (shadows.length === 0) return undefined;

  // Prefer the strongest visible drop shadow (largest radius, tie-broken by alpha).
  const best = shadows.slice().sort((a, b) => {
    const rDiff = (b.radius ?? 0) - (a.radius ?? 0);
    if (rDiff !== 0) return rDiff;
    return (b.color?.a ?? 1) - (a.color?.a ?? 1);
  })[0]!;

  return {
    color: best.color ? figmaColorToRgba(best.color) : "rgba(0, 0, 0, 0.55)",
    blur: Math.max(0, Math.round(best.radius ?? 8)),
    offsetX: Math.round(best.offset?.x ?? 0),
    offsetY: Math.round(best.offset?.y ?? 0)
  };
}

export function extractBackgroundBlur(effects?: readonly FigmaEffect[]): number | undefined {
  if (!Array.isArray(effects)) return undefined;
  const blur = effects.find((e) => e.type === "BACKGROUND_BLUR" && e.visible !== false);
  if (!blur || typeof blur.radius !== "number" || !Number.isFinite(blur.radius)) {
    return undefined;
  }
  return Math.max(0, blur.radius);
}

export function extractLinearGradient(
  fills?: readonly FigmaPaint[]
): { angleDeg: number; stops: Array<{ offset: number; color: string }> } | undefined {
  if (!Array.isArray(fills)) return undefined;
  const grad = fills.find(
    (f) =>
      f.type === "GRADIENT_LINEAR" &&
      f.visible !== false &&
      Array.isArray(f.gradientStops) &&
      f.gradientStops.length >= 2
  );
  if (!grad?.gradientStops) return undefined;

  let angleDeg = 180;
  if (grad.gradientHandlePositions && grad.gradientHandlePositions.length >= 2) {
    const p0 = grad.gradientHandlePositions[0]!;
    const p1 = grad.gradientHandlePositions[1]!;
    const deg = (Math.atan2(p1.y - p0.y, p1.x - p0.x) * 180) / Math.PI;
    if (Number.isFinite(deg)) {
      angleDeg = Math.round(deg);
    }
  }

  const paintOpacity = grad.opacity ?? 1;
  return {
    angleDeg,
    stops: grad.gradientStops.map((s: FigmaGradientStop) => ({
      offset: clamp01(s.position),
      color: figmaColorToRgba(s.color, paintOpacity)
    }))
  };
}

export function extractTransformAngles(
  relativeTransform?: [[number, number, number], [number, number, number]] | null
): { rotation: number; skewX: number } {
  if (!relativeTransform) return { rotation: 0, skewX: 0 };
  const a = relativeTransform[0]?.[0] ?? 1;
  const c = relativeTransform[0]?.[1] ?? 0;
  const b = relativeTransform[1]?.[0] ?? 0;
  const d = relativeTransform[1]?.[1] ?? 1;

  const rotRad = Math.atan2(b, a);
  const skewRad = Math.atan2(a * c + b * d, a * a + b * b);

  const norm = (deg: number): number => {
    if (!Number.isFinite(deg) || Math.abs(deg) < 0.05) return 0;
    return Number(deg.toFixed(2));
  };

  return {
    rotation: norm((rotRad * 180) / Math.PI),
    skewX: norm((skewRad * 180) / Math.PI)
  };
}

export function mapTextAlignHorizontal(align?: string): "left" | "center" | "right" {
  switch ((align ?? "").toUpperCase()) {
    case "CENTER":
      return "center";
    case "RIGHT":
      return "right";
    default:
      return "left";
  }
}

export function mapTextAlignVertical(align?: string): "top" | "middle" | "bottom" {
  switch ((align ?? "").toUpperCase()) {
    case "TOP":
      return "top";
    case "BOTTOM":
      return "bottom";
    default:
      return "middle";
  }
}
