export interface ShortsSegment {
  id: string;
  sourceIn: number;
  sourceOut: number;
}

export interface TimelineSourceHit {
  segmentIndex: number;
  segment: ShortsSegment;
  sourceSec: number;
  localOffsetSec: number;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function segmentDuration(s: ShortsSegment): number {
  return Math.max(0, s.sourceOut - s.sourceIn);
}

function nextSegmentId(segments: readonly ShortsSegment[]): string {
  let maxNum = 0;
  for (const seg of segments) {
    const match = seg.id.match(/^seg_(\d+)$/);
    if (match) {
      const num = parseInt(match[1], 10);
      if (num > maxNum) maxNum = num;
    }
  }
  return `seg_${maxNum + 1}`;
}

export function createInitialShortsSegments(durationSec: number): ShortsSegment[] {
  const out = Math.max(0.1, durationSec);
  return [{ id: "seg_1", sourceIn: 0, sourceOut: round3(out) }];
}

export function getShortsTotalDuration(segments: readonly ShortsSegment[]): number {
  let total = 0;
  for (const s of segments) {
    total += segmentDuration(s);
  }
  return round3(total);
}

export function timelineToSourcePosition(
  segments: readonly ShortsSegment[],
  timelineSec: number,
): TimelineSourceHit | null {
  if (segments.length === 0) return null;

  const total = getShortsTotalDuration(segments);
  const clamped = Math.min(Math.max(0, timelineSec), total);

  let accumulated = 0;
  for (let i = 0; i < segments.length; i++) {
    const dur = segmentDuration(segments[i]);
    if (clamped < accumulated + dur || i === segments.length - 1) {
      const localOffsetSec = round3(clamped - accumulated);
      const sourceSec = round3(segments[i].sourceIn + localOffsetSec);
      return {
        segmentIndex: i,
        segment: segments[i],
        sourceSec,
        localOffsetSec,
      };
    }
    accumulated += dur;
  }

  // Fallback (should not reach here)
  const last = segments[segments.length - 1];
  return {
    segmentIndex: segments.length - 1,
    segment: last,
    sourceSec: round3(last.sourceOut),
    localOffsetSec: round3(segmentDuration(last)),
  };
}

export function splitShortsSegmentAt(
  segments: readonly ShortsSegment[],
  timelineSec: number,
  minLen = 0.25,
): ShortsSegment[] {
  const hit = timelineToSourcePosition(segments, timelineSec);
  if (!hit) return [...segments];

  const splitSrc = round3(hit.segment.sourceIn + hit.localOffsetSec);
  const leftDur = round3(splitSrc - hit.segment.sourceIn);
  const rightDur = round3(hit.segment.sourceOut - splitSrc);

  if (leftDur < minLen || rightDur < minLen) {
    return [...segments];
  }

  const newId = nextSegmentId(segments);
  const result: ShortsSegment[] = [];

  for (let i = 0; i < segments.length; i++) {
    if (i === hit.segmentIndex) {
      result.push({ id: segments[i].id, sourceIn: segments[i].sourceIn, sourceOut: splitSrc });
      result.push({ id: newId, sourceIn: splitSrc, sourceOut: segments[i].sourceOut });
    } else {
      result.push({ ...segments[i] });
    }
  }

  return result;
}

export function rippleDeleteShortsSegment(
  segments: readonly ShortsSegment[],
  segmentId: string,
): ShortsSegment[] {
  if (segments.length <= 1) return [...segments];

  const idx = segments.findIndex((s) => s.id === segmentId);
  if (idx === -1) return [...segments];

  const result: ShortsSegment[] = [];
  for (let i = 0; i < segments.length; i++) {
    if (i !== idx) {
      result.push({ ...segments[i] });
    }
  }
  return result;
}

export function trimShortsSegmentEdge(
  segments: readonly ShortsSegment[],
  segmentId: string,
  edge: "in" | "out",
  newSourceSec: number,
  srcDuration: number,
  minLen = 0.25,
): ShortsSegment[] {
  const idx = segments.findIndex((s) => s.id === segmentId);
  if (idx === -1) return [...segments];

  const seg = segments[idx];
  let updatedSourceIn = seg.sourceIn;
  let updatedSourceOut = seg.sourceOut;

  if (edge === "in") {
    const clamped = Math.min(Math.max(0, newSourceSec), round3(seg.sourceOut - minLen));
    updatedSourceIn = round3(clamped);
  } else {
    const clamped = Math.min(Math.max(round3(seg.sourceIn + minLen), newSourceSec), srcDuration);
    updatedSourceOut = round3(clamped);
  }

  // Enforce minimum length
  if (round3(updatedSourceOut - updatedSourceIn) < minLen) {
    return [...segments];
  }

  const result: ShortsSegment[] = [];
  for (let i = 0; i < segments.length; i++) {
    if (i === idx) {
      result.push({ id: seg.id, sourceIn: updatedSourceIn, sourceOut: updatedSourceOut });
    } else {
      result.push({ ...segments[i] });
    }
  }
  return result;
}

export function trimShortsToPlayhead(
  segments: readonly ShortsSegment[],
  playheadSec: number,
  edge: "in" | "out",
  minLen = 0.25,
): ShortsSegment[] {
  const hit = timelineToSourcePosition(segments, playheadSec);
  if (!hit) return [...segments];

  const srcDuration = Infinity; // We don't know the actual source duration here, so use segment bounds as guide
  // For "in" trim: set sourceIn to sourceSec at playhead
  // For "out" trim: set sourceOut to sourceSec at playhead
  if (edge === "in") {
    return trimShortsSegmentEdge(segments, hit.segment.id, "in", hit.sourceSec, Infinity, minLen);
  } else {
    return trimShortsSegmentEdge(segments, hit.segment.id, "out", hit.sourceSec, Infinity, minLen);
  }
}

export function reorderShortsSegments(
  segments: readonly ShortsSegment[],
  fromIndex: number,
  toIndex: number,
): ShortsSegment[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= segments.length ||
    toIndex >= segments.length ||
    fromIndex === toIndex
  ) {
    return [...segments];
  }

  const result = segments.map((s) => ({ ...s }));
  const [moved] = result.splice(fromIndex, 1);
  result.splice(toIndex, 0, moved);
  return result;
}
