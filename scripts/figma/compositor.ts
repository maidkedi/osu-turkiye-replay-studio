import sharp, { type OverlayOptions } from "sharp";

export interface FrameRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CompositePart {
  id: string;
  name: string;
  renderBounds: FrameRect;
  pngBuffer: Buffer;
}

export interface ComposeStaticFrameOptions {
  frameBox: FrameRect;
  parts: readonly CompositePart[];
  outputScale?: number;
}

export interface AlphaCheckBox {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FrameVerificationResult {
  ok: boolean;
  width: number;
  height: number;
  hasAlpha: boolean;
  channels: number;
  opaquePixelCount: number;
  centerChecks: Array<{
    name: string;
    maxAlpha: number;
    meanAlpha: number;
    isClean: boolean;
  }>;
}

const DEFAULT_SAMPLE_BOXES: readonly AlphaCheckBox[] = [
  { name: "center_mid", x: 0.45, y: 0.35, width: 0.2, height: 0.15 },
];

export async function composeStaticFrame(
  options: ComposeStaticFrameOptions
): Promise<Buffer> {
  const scale = Math.max(1, options.outputScale ?? 2);
  const canvasW = Math.max(1, Math.round(options.frameBox.width * scale));
  const canvasH = Math.max(1, Math.round(options.frameBox.height * scale));

  const ops: OverlayOptions[] = [];

  for (const part of options.parts) {
    const rawLeft = Math.round((part.renderBounds.x - options.frameBox.x) * scale);
    const rawTop = Math.round((part.renderBounds.y - options.frameBox.y) * scale);
    const expectedW = Math.max(1, Math.round(part.renderBounds.width * scale));
    const expectedH = Math.max(1, Math.round(part.renderBounds.height * scale));

    const meta = await sharp(part.pngBuffer).metadata();
    const metaW = meta.width ?? 0;
    const metaH = meta.height ?? 0;
    if (metaW <= 0 || metaH <= 0) continue;

    let workingBuf = part.pngBuffer;
    let curW = metaW;
    let curH = metaH;
    if (Math.abs(metaW - expectedW) > 2 || Math.abs(metaH - expectedH) > 2) {
      workingBuf = await sharp(workingBuf)
        .ensureAlpha()
        .resize(expectedW, expectedH, { fit: "fill" })
        .png()
        .toBuffer();
      curW = expectedW;
      curH = expectedH;
    }

    const cropLeft = Math.max(0, -rawLeft);
    const cropTop = Math.max(0, -rawTop);
    const destLeft = Math.max(0, rawLeft);
    const destTop = Math.max(0, rawTop);
    const visibleW = Math.min(curW - cropLeft, canvasW - destLeft);
    const visibleH = Math.min(curH - cropTop, canvasH - destTop);
    if (visibleW <= 0 || visibleH <= 0) continue;

    let finalPartSharp = sharp(workingBuf).ensureAlpha();
    if (cropLeft > 0 || cropTop > 0 || visibleW < curW || visibleH < curH) {
      finalPartSharp = finalPartSharp.extract({
        left: cropLeft,
        top: cropTop,
        width: visibleW,
        height: visibleH
      });
    }

    const croppedBuf = await finalPartSharp.png().toBuffer();
    ops.push({ input: croppedBuf, left: destLeft, top: destTop, blend: "over" });
  }

  return sharp({
    create: {
      width: canvasW,
      height: canvasH,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(ops)
    .png()
    .toBuffer();
}

function resolveBoxes(
  sampleBoxes: readonly AlphaCheckBox[] | undefined,
  width: number,
  height: number
): AlphaCheckBox[] {
  const boxes = sampleBoxes ?? DEFAULT_SAMPLE_BOXES;
  return boxes.map((box) => {
    const normalized =
      !sampleBoxes ||
      (box.x <= 1 && box.y <= 1 && box.width <= 1 && box.height <= 1);
    if (normalized) {
      return {
        name: box.name,
        x: Math.round(box.x * width),
        y: Math.round(box.y * height),
        width: Math.max(1, Math.round(box.width * width)),
        height: Math.max(1, Math.round(box.height * height)),
      };
    }
    const left = Math.min(Math.max(0, Math.round(box.x)), width - 1);
    const top = Math.min(Math.max(0, Math.round(box.y)), height - 1);
    const w = Math.max(1, Math.min(Math.round(box.width), width - left));
    const h = Math.max(1, Math.min(Math.round(box.height), height - top));
    return { name: box.name, x: left, y: top, width: w, height: h };
  });
}

export async function verifyTransparentFrame(
  pngBuffer: Buffer,
  sampleBoxes?: readonly AlphaCheckBox[]
): Promise<FrameVerificationResult> {
  const meta = await sharp(pngBuffer).metadata();
  const { data, info } = await sharp(pngBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const stride = info.channels;
  let opaquePixelCount = 0;
  for (let i = 3; i < data.length; i += stride) {
    if (data[i] > 0) opaquePixelCount += 1;
  }

  const boxes = resolveBoxes(sampleBoxes, info.width, info.height);
  const centerChecks = boxes.map((box) => {
    let maxAlpha = 0;
    let sum = 0;
    let count = 0;
    for (let y = box.y; y < box.y + box.height; y++) {
      for (let x = box.x; x < box.x + box.width; x++) {
        const alpha = data[(y * info.width + x) * stride + 3]!;
        if (alpha > maxAlpha) maxAlpha = alpha;
        sum += alpha;
        count += 1;
      }
    }
    return {
      name: box.name,
      maxAlpha,
      meanAlpha: count > 0 ? sum / count : 0,
      isClean: maxAlpha === 0,
    };
  });

  const ok =
    Boolean(meta.hasAlpha) &&
    info.width > 0 &&
    info.height > 0 &&
    opaquePixelCount > 0 &&
    centerChecks.every((c) => c.isClean);

  return {
    ok,
    width: info.width,
    height: info.height,
    hasAlpha: Boolean(meta.hasAlpha),
    channels: info.channels,
    opaquePixelCount,
    centerChecks,
  };
}

export async function hasVisiblePixels(pngBuffer: Buffer): Promise<boolean> {
  const stats = await sharp(pngBuffer).ensureAlpha().stats();
  return (stats.channels[3]?.max ?? 0) > 0;
}
