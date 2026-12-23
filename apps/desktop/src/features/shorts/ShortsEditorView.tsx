import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type JSX } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Film,
  FolderOpen,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  Trash2,
  Undo2,
  Upload
} from "lucide-react";
import type { ShortsExportResult, ShortsOutroConfig } from "@osu-render/contracts";
import type { ShortsProbeResult } from "../../shared/ipc";
import {
  createInitialShortsSegments,
  getShortsTotalDuration,
  reorderShortsSegments,
  rippleDeleteShortsSegment,
  splitShortsSegmentAt,
  timelineToSourcePosition,
  trimShortsSegmentEdge,
  trimShortsToPlayhead,
  type ShortsSegment
} from "./shorts-timeline";

export interface ShortsEditorViewProps {
  initialVideoPath?: string | null;
}

const DEFAULT_OUTRO: ShortsOutroConfig = {
  enabled: true,
  durationSec: 2.5,
  blurSigma: 24,
  fadeAudioSec: 0.8,
  line1: "Kapışmanın devamı",
  accentText: "YouTube",
  line2Suffix: "kanalımızda!"
};

const MAX_HISTORY = 30;
const VIDEO_EXTS = [".mp4", ".mkv", ".mov", ".webm"];

function formatTime(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const whole = Math.floor(rem);
  const tenths = Math.floor((rem - whole) * 10);
  return `${String(mins).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${tenths}`;
}

function dirnameOf(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx > 0 ? filePath.slice(0, idx) : filePath;
}

function buildDefaultOutputPath(inputPath: string): string {
  const dot = inputPath.lastIndexOf(".");
  const slash = Math.max(inputPath.lastIndexOf("/"), inputPath.lastIndexOf("\\"));
  const base = dot > slash ? inputPath.slice(0, dot) : inputPath;
  return `${base}_shorts.mp4`;
}

function segmentDuration(seg: ShortsSegment): number {
  return Math.max(0, seg.sourceOut - seg.sourceIn);
}

function formatRulerTime(sec: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(sec) ? sec : 0));
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function getRulerTickStep(scaleSec: number): number {
  if (scaleSec <= 10) return 1;
  if (scaleSec <= 25) return 2;
  if (scaleSec <= 60) return 5;
  if (scaleSec <= 120) return 10;
  if (scaleSec <= 300) return 30;
  return 60;
}

function segmentStartOnTimeline(segments: readonly ShortsSegment[], index: number): number {
  let acc = 0;
  for (let i = 0; i < index && i < segments.length; i++) {
    acc += segmentDuration(segments[i]);
  }
  return acc;
}

interface TrimDragState {
  segmentId: string;
  edge: "in" | "out";
  startX: number;
  trackWidth: number;
  initialSourceSec: number;
  trackScaleSec: number;
  snapshot: ShortsSegment[];
  didChange: boolean;
}

export function ShortsEditorView({ initialVideoPath }: ShortsEditorViewProps): JSX.Element {
  const [probe, setProbe] = useState<ShortsProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [dropActive, setDropActive] = useState(false);

  const [segments, setSegments] = useState<ShortsSegment[]>([]);
  const [history, setHistory] = useState<ShortsSegment[][]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [playheadSec, setPlayheadSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);

  const [outro, setOutro] = useState<ShortsOutroConfig>(DEFAULT_OUTRO);
  const [preferredEncoder, setPreferredEncoder] = useState<"auto" | "h264_nvenc" | "libx264">("auto");
  const [outputPath, setOutputPath] = useState("");

  const [exporting, setExporting] = useState(false);
  const [exportPercent, setExportPercent] = useState(0);
  const [exportMessage, setExportMessage] = useState("");
  const [exportResult, setExportResult] = useState<ShortsExportResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const playheadLineRef = useRef<HTMLDivElement | null>(null);
  const playheadTimeRef = useRef<HTMLSpanElement | null>(null);
  const lastReactPlayheadSyncRef = useRef<number>(0);
  const scrubbingRef = useRef(false);
  const trimDragRef = useRef<TrimDragState | null>(null);
  const lastInitialPathRef = useRef<string | null>(null);
  const segmentsRef = useRef<ShortsSegment[]>(segments);
  const playheadRef = useRef<number>(playheadSec);
  const activeSegIndexRef = useRef<number>(0);
  const loadRequestIdRef = useRef(0);

  segmentsRef.current = segments;
  playheadRef.current = playheadSec;

  const totalDur = useMemo(() => getShortsTotalDuration(segments), [segments]);
  const trackScaleSec = useMemo(
    () => Math.max(probe?.durationSec ?? 0, totalDur, 0.1),
    [probe?.durationSec, totalDur]
  );
  const trackScaleRef = useRef<number>(trackScaleSec);
  trackScaleRef.current = trackScaleSec;

  const rulerTicks = useMemo(() => {
    const step = getRulerTickStep(trackScaleSec);
    const ticks: number[] = [];
    for (let t = 0; t <= trackScaleSec + 0.001; t += step) {
      ticks.push(Math.min(trackScaleSec, t));
    }
    return ticks;
  }, [trackScaleSec]);

  const selectedIndex = useMemo(
    () => segments.findIndex((s) => s.id === selectedId),
    [segments, selectedId]
  );

  const outroStartSec = useMemo(
    () => (outro.enabled ? Math.max(0, totalDur - outro.durationSec) : totalDur + 1),
    [outro.enabled, outro.durationSec, totalDur]
  );
  const outroStartRef = useRef<number>(outroStartSec);
  outroStartRef.current = outroStartSec;

  const paintPlayheadDom = useCallback((sec: number) => {
    const scale = trackScaleRef.current;
    const pct = scale > 0 ? Math.min(100, Math.max(0, (sec / scale) * 100)) : 0;
    if (playheadLineRef.current) {
      playheadLineRef.current.style.left = `${pct}%`;
    }
    if (playheadTimeRef.current) {
      playheadTimeRef.current.textContent = formatTime(sec);
    }
  }, []);

  const outroAlpha = useMemo(() => {
    if (!outro.enabled || totalDur <= 0 || playheadSec < outroStartSec) return 0;
    const fadeWindow = Math.min(0.6, outro.durationSec * 0.4);
    if (fadeWindow <= 0) return 1;
    return Math.min(1, Math.max(0, (playheadSec - outroStartSec) / fadeWindow));
  }, [outro.enabled, outro.durationSec, outroStartSec, playheadSec, totalDur]);

  const pushHistory = useCallback((prev: ShortsSegment[]) => {
    setHistory((h) => [...h.slice(-(MAX_HISTORY - 1)), prev.map((s) => ({ ...s }))]);
  }, []);

  const loadVideo = useCallback(async (filePath: string) => {
    if (!filePath || !window.osuStudio?.shorts?.probeVideo) return;
    const requestId = ++loadRequestIdRef.current;
    setProbing(true);
    setErrorMessage(null);
    setVideoError(null);
    setVideoReady(false);
    setExportResult(null);
    setIsPlaying(false);
    try {
      const res = await window.osuStudio.shorts.probeVideo(filePath);
      if (loadRequestIdRef.current !== requestId) return;
      const initial = createInitialShortsSegments(res.durationSec);
      setProbe(res);
      setSegments(initial);
      segmentsRef.current = initial;
      activeSegIndexRef.current = 0;
      setHistory([]);
      setSelectedId(initial[0]?.id ?? null);
      setPlayheadSec(0);
      playheadRef.current = 0;
      setOutputPath(buildDefaultOutputPath(res.filePath));
    } catch (err) {
      if (loadRequestIdRef.current !== requestId) return;
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      if (loadRequestIdRef.current === requestId) {
        setProbing(false);
      }
    }
  }, []);

  useEffect(() => {
    if (initialVideoPath && initialVideoPath !== lastInitialPathRef.current) {
      lastInitialPathRef.current = initialVideoPath;
      void loadVideo(initialVideoPath);
    }
  }, [initialVideoPath, loadVideo]);

  useEffect(() => {
    if (!window.osuStudio?.shorts?.onExportProgress) return;
    return window.osuStudio.shorts.onExportProgress((ev) => {
      setExportPercent(ev.percent);
      setExportMessage(ev.message);
    });
  }, []);

  const seekToTimeline = useCallback((targetSec: number) => {
    const segs = segmentsRef.current;
    const total = getShortsTotalDuration(segs);
    if (segs.length === 0 || total <= 0) return;
    const clamped = Math.min(Math.max(0, targetSec), total);
    const hit = timelineToSourcePosition(segs, clamped);
    if (!hit) return;
    activeSegIndexRef.current = hit.segmentIndex;
    playheadRef.current = clamped;
    setPlayheadSec(clamped);
    setSelectedId(hit.segment.id);
    const video = videoRef.current;
    if (video && Math.abs(video.currentTime - hit.sourceSec) > 0.02) {
      try {
        video.currentTime = hit.sourceSec;
      } catch {
        // Ignore seek before metadata ready
      }
    }
  }, []);

  const syncPlaybackFrame = useCallback(() => {
    const video = videoRef.current;
    const segs = segmentsRef.current;
    if (!video || segs.length === 0 || video.seeking) return;

    let idx = activeSegIndexRef.current;
    if (idx < 0 || idx >= segs.length) {
      idx = 0;
      activeSegIndexRef.current = 0;
    }
    const activeSeg = segs[idx];
    const srcTime = video.currentTime;

    if (srcTime >= activeSeg.sourceOut - 0.03) {
      if (idx < segs.length - 1) {
        const nextIdx = idx + 1;
        const nextSeg = segs[nextIdx];
        const nextTimeline = segmentStartOnTimeline(segs, nextIdx);
        activeSegIndexRef.current = nextIdx;
        playheadRef.current = nextTimeline;
        setPlayheadSec(nextTimeline);
        setSelectedId(nextSeg.id);
        try {
          video.currentTime = nextSeg.sourceIn;
        } catch {
          // ignore
        }
      } else {
        const endSec = getShortsTotalDuration(segs);
        video.pause();
        setIsPlaying(false);
        playheadRef.current = endSec;
        setPlayheadSec(endSec);
      }
      return;
    }

    const base = segmentStartOnTimeline(segs, idx);
    const nextPlayhead = Math.min(
      getShortsTotalDuration(segs),
      base + Math.max(0, srcTime - activeSeg.sourceIn)
    );
    if (Math.abs(nextPlayhead - playheadRef.current) > 0.008) {
      playheadRef.current = nextPlayhead;
      paintPlayheadDom(nextPlayhead);
      const now = performance.now();
      const inOutroZone = nextPlayhead >= outroStartRef.current - 0.1;
      if (inOutroZone || now - lastReactPlayheadSyncRef.current >= 250) {
        lastReactPlayheadSyncRef.current = now;
        setPlayheadSec(nextPlayhead);
      }
    }
  }, [paintPlayheadDom]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video || segmentsRef.current.length === 0 || videoError) return;
    if (video.paused) {
      const total = getShortsTotalDuration(segmentsRef.current);
      if (playheadRef.current >= total - 0.05) {
        seekToTimeline(0);
      } else {
        const hit = timelineToSourcePosition(segmentsRef.current, playheadRef.current);
        if (hit) {
          activeSegIndexRef.current = hit.segmentIndex;
          if (Math.abs(video.currentTime - hit.sourceSec) > 0.05) {
            try {
              video.currentTime = hit.sourceSec;
            } catch {
              // ignore
            }
          }
        }
      }
      void video.play().catch((err) => {
        setIsPlaying(false);
        setVideoError(err instanceof Error ? err.message : "Video oynatılamadı.");
      });
    } else {
      video.pause();
      setPlayheadSec(playheadRef.current);
    }
  }, [seekToTimeline, videoError]);

  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    const tick = () => {
      syncPlaybackFrame();
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, syncPlaybackFrame]);

  const handleTimeUpdate = useCallback(() => {
    syncPlaybackFrame();
  }, [syncPlaybackFrame]);

  const handleSplit = useCallback(() => {
    if (segments.length === 0) return;
    const hit = timelineToSourcePosition(segments, playheadSec);
    if (!hit) return;
    const next = splitShortsSegmentAt(segments, playheadSec);
    if (next.length === segments.length) return;
    pushHistory(segments);
    segmentsRef.current = next;
    setSegments(next);
    const rightIdx = Math.min(hit.segmentIndex + 1, next.length - 1);
    activeSegIndexRef.current = rightIdx;
    setSelectedId(next[rightIdx]?.id ?? null);
  }, [playheadSec, pushHistory, segments]);

  const handleTrimPlayhead = useCallback(
    (edge: "in" | "out") => {
      if (segments.length === 0) return;
      const hit = timelineToSourcePosition(segments, playheadSec);
      if (!hit) return;
      const next = trimShortsToPlayhead(segments, playheadSec, edge);
      if (JSON.stringify(next) === JSON.stringify(segments)) return;
      pushHistory(segments);
      segmentsRef.current = next;
      setSegments(next);
      const trimmedSeg = next[hit.segmentIndex];
      if (!trimmedSeg) return;
      const segStart = segmentStartOnTimeline(next, hit.segmentIndex);
      activeSegIndexRef.current = hit.segmentIndex;
      setSelectedId(trimmedSeg.id);
      const nextPlayhead = edge === "in" ? segStart : segStart + segmentDuration(trimmedSeg);
      const nextSource = edge === "in" ? trimmedSeg.sourceIn : trimmedSeg.sourceOut;
      playheadRef.current = nextPlayhead;
      setPlayheadSec(nextPlayhead);
      const video = videoRef.current;
      if (video) {
        try {
          video.currentTime = nextSource;
        } catch {
          // ignore
        }
      }
    },
    [playheadSec, pushHistory, segments]
  );

  const handleDeleteSelected = useCallback(() => {
    if (!selectedId || segments.length <= 1) return;
    const next = rippleDeleteShortsSegment(segments, selectedId);
    if (next.length === segments.length) return;
    pushHistory(segments);
    segmentsRef.current = next;
    setSegments(next);
    const nextIdx = Math.min(Math.max(0, selectedIndex), next.length - 1);
    activeSegIndexRef.current = nextIdx;
    setSelectedId(next[nextIdx]?.id ?? null);
    const nextTotal = getShortsTotalDuration(next);
    const target = Math.min(playheadSec, nextTotal);
    seekToTimeline(target);
  }, [playheadSec, pushHistory, seekToTimeline, segments, selectedId, selectedIndex]);

  const handleMoveSegment = useCallback(
    (delta: -1 | 1) => {
      if (selectedIndex < 0) return;
      const target = selectedIndex + delta;
      if (target < 0 || target >= segments.length) return;
      pushHistory(segments);
      const next = reorderShortsSegments(segments, selectedIndex, target);
      segmentsRef.current = next;
      setSegments(next);
      activeSegIndexRef.current = target;
      const nextStart = segmentStartOnTimeline(next, target);
      seekToTimeline(nextStart);
    },
    [pushHistory, seekToTimeline, segments, selectedIndex]
  );

  const handleUndo = useCallback(() => {
    if (history.length === 0) return;
    const prev = history[history.length - 1];
    setHistory((h) => (h.length === 0 ? h : h.slice(0, -1)));
    segmentsRef.current = prev;
    setSegments(prev);
    if (!prev.some((s) => s.id === selectedId)) {
      setSelectedId(prev[0]?.id ?? null);
    }
    const nextTotal = getShortsTotalDuration(prev);
    if (playheadRef.current > nextTotal) {
      playheadRef.current = nextTotal;
      setPlayheadSec(nextTotal);
    }
    // Re-sync playback position against the restored segment list.
    const hit = timelineToSourcePosition(prev, playheadRef.current);
    if (hit) {
      activeSegIndexRef.current = hit.segmentIndex;
      const video = videoRef.current;
      if (video && Math.abs(video.currentTime - hit.sourceSec) > 0.02) {
        try {
          video.currentTime = hit.sourceSec;
        } catch {
          // Ignore seek before metadata ready
        }
      }
    }
  }, [history, selectedId]);

  const handleReset = useCallback(() => {
    if (!probe) return;
    pushHistory(segments);
    const initial = createInitialShortsSegments(probe.durationSec);
    segmentsRef.current = initial;
    activeSegIndexRef.current = 0;
    setSegments(initial);
    setSelectedId(initial[0]?.id ?? null);
    seekToTimeline(0);
  }, [probe, pushHistory, seekToTimeline, segments]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (!probe) return;

      if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "c" || e.key === "C") {
        e.preventDefault();
        handleSplit();
      } else if (e.key === "i" || e.key === "I") {
        e.preventDefault();
        handleTrimPlayhead("in");
      } else if (e.key === "o" || e.key === "O") {
        e.preventDefault();
        handleTrimPlayhead("out");
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        handleDeleteSelected();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        handleUndo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleDeleteSelected, handleSplit, handleTrimPlayhead, handleUndo, probe, togglePlay]);

  useEffect(() => {
    const scrubFromClientX = (clientX: number) => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      const target = Math.min(
        getShortsTotalDuration(segmentsRef.current),
        ratio * trackScaleRef.current
      );
      seekToTimeline(target);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (trimDragRef.current && probe) {
        const drag = trimDragRef.current;
        const dx = e.clientX - drag.startX;
        const deltaSec = (dx / Math.max(1, drag.trackWidth)) * drag.trackScaleSec;
        const nextSourceSec = drag.initialSourceSec + deltaSec;
        const next = trimShortsSegmentEdge(
          drag.snapshot,
          drag.segmentId,
          drag.edge,
          nextSourceSec,
          probe.durationSec
        );
        const segIdx = next.findIndex((s) => s.id === drag.segmentId);
        const prevSeg = drag.snapshot[segIdx];
        const nextSeg = next[segIdx];
        if (prevSeg && nextSeg && (prevSeg.sourceIn !== nextSeg.sourceIn || prevSeg.sourceOut !== nextSeg.sourceOut)) {
          drag.didChange = true;
        }
        segmentsRef.current = next;
        setSegments(next);
        if (segIdx >= 0 && nextSeg) {
          const segStart = segmentStartOnTimeline(next, segIdx);
          const edgePlayhead = drag.edge === "in" ? segStart : segStart + segmentDuration(nextSeg);
          const edgeSource = drag.edge === "in" ? nextSeg.sourceIn : nextSeg.sourceOut;
          activeSegIndexRef.current = segIdx;
          playheadRef.current = edgePlayhead;
          setPlayheadSec(edgePlayhead);
          const video = videoRef.current;
          if (video && Math.abs(video.currentTime - edgeSource) > 0.02) {
            try {
              video.currentTime = edgeSource;
            } catch {
              // ignore
            }
          }
        }
      } else if (scrubbingRef.current) {
        scrubFromClientX(e.clientX);
      }
    };

    const onPointerUp = () => {
      if (trimDragRef.current?.didChange) {
        pushHistory(trimDragRef.current.snapshot);
      }
      scrubbingRef.current = false;
      trimDragRef.current = null;
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
    };
  }, [probe, pushHistory, seekToTimeline]);

  const handlePickVideo = useCallback(async () => {
    const picked = await window.osuStudio.dialog.openFile({
      title: "Shorts Kaynak Videosu Seç",
      filters: [{ name: "Video", extensions: ["mp4", "mkv", "mov", "webm"] }]
    });
    if (picked) {
      await loadVideo(picked);
    }
  }, [loadVideo]);

  const handlePickOutput = useCallback(async () => {
    const picked = await window.osuStudio.dialog.saveFile({
      title: "Shorts Çıktısını Kaydet",
      defaultPath: outputPath || (probe ? buildDefaultOutputPath(probe.filePath) : "short.mp4"),
      filters: [{ name: "MP4 Video", extensions: ["mp4"] }]
    });
    if (picked) setOutputPath(picked);
  }, [outputPath, probe]);

  const handleDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setDropActive(false);
      const file = e.dataTransfer.files?.[0];
      if (!file) return;
      const filePath = window.osuStudio.getPathForFile(file);
      const lower = filePath.toLowerCase();
      if (!VIDEO_EXTS.some((ext) => lower.endsWith(ext))) {
        setErrorMessage("Desteklenen video formatları: .mp4, .mkv, .mov, .webm");
        return;
      }
      void loadVideo(filePath);
    },
    [loadVideo]
  );

  const handleExport = useCallback(async () => {
    if (!probe || segments.length === 0 || !outputPath.trim()) return;
    setExporting(true);
    setExportPercent(0);
    setExportMessage("Hazırlanıyor...");
    setExportResult(null);
    setErrorMessage(null);
    try {
      const res = await window.osuStudio.shorts.exportCut({
        inputVideoPath: probe.filePath,
        outputVideoPath: outputPath.trim(),
        segments,
        outro,
        preferredEncoder
      });
      setExportResult(res);
      setExportPercent(100);
      setExportMessage("Tamamlandı");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  }, [outro, outputPath, preferredEncoder, probe, segments]);

  const durationTone =
    totalDur <= 59
      ? "border-[#4CC38A]/35 bg-[#4CC38A]/10 text-[#4CC38A]"
      : totalDur > 60
        ? "border-[#E5A93B]/35 bg-[#E5A93B]/10 text-[#E5A93B]"
        : "border-[rgba(233,228,218,0.12)] bg-[#1B1F23] text-[#E9E4DA]";

  const playheadPct = trackScaleSec > 0 ? Math.min(100, Math.max(0, (playheadSec / trackScaleSec) * 100)) : 0;
  const outroLeftPct =
    outro.enabled && trackScaleSec > 0 && totalDur > 0
      ? Math.min(100, Math.max(0, (outroStartSec / trackScaleSec) * 100))
      : 0;
  const outroWidthPct =
    outro.enabled && trackScaleSec > 0 && totalDur > 0
      ? Math.min(100 - outroLeftPct, (Math.max(0, totalDur - outroStartSec) / trackScaleSec) * 100)
      : 0;
  const shortsLimitPct = trackScaleSec > 60 ? (60 / trackScaleSec) * 100 : null;

  return (
    <div className="flex min-h-full flex-col bg-[#141619] text-[#E9E4DA]">
      <header className="sticky top-0 z-20 flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[rgba(233,228,218,0.08)] bg-[#141619]/95 px-6 py-2.5 backdrop-blur-sm">
        <div className="flex items-center gap-3">
          <Scissors className="h-4 w-4 text-[#E41B42]" strokeWidth={1.5} />
          <h1 className="text-[15px] font-semibold text-[#E9E4DA]">Shorts Editör</h1>
          {probe && (
            <span className="hidden font-mono text-[11px] tabular-nums text-[#A6A199] sm:inline">
              {probe.width}×{probe.height} · {probe.fps.toFixed(0)} fps · {formatTime(probe.durationSec)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handlePickVideo()}
            disabled={probing || exporting}
            className="studio-btn-secondary h-8 px-3 text-xs"
          >
            {probing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            <span>Video Seç</span>
          </button>

          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={!probe || exporting || segments.length === 0 || !outputPath.trim()}
            className="studio-btn-primary h-8 px-4 text-xs"
          >
            {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Film className="h-3.5 w-3.5" />}
            <span>Shorts Dışa Aktar (.mp4)</span>
          </button>
        </div>
      </header>

      <div className="grid flex-1 grid-cols-1 xl:grid-cols-12">
        <div className="flex flex-col gap-4 p-5 xl:col-span-8 xl:border-r xl:border-[rgba(233,228,218,0.08)]">
          {!probe ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDropActive(true);
              }}
              onDragLeave={() => setDropActive(false)}
              onDrop={handleDrop}
              className={`flex min-h-[420px] flex-col items-center justify-center gap-3 rounded-xl border border-dashed p-8 text-center transition-colors ${
                dropActive
                  ? "border-[#E41B42] bg-[#E41B42]/10"
                  : "border-[rgba(233,228,218,0.14)] bg-[#101215]"
              }`}
            >
              {probing ? (
                <>
                  <Loader2 className="h-7 w-7 animate-spin text-[#E41B42]" />
                  <p className="text-sm text-[#A6A199]">Video analiz ediliyor...</p>
                </>
              ) : (
                <>
                  <Film className="h-8 w-8 text-[#6F6B64]" strokeWidth={1.5} />
                  <div className="text-sm font-medium text-[#E9E4DA]">
                    1v1 Shorts videosunu buraya bırakın
                  </div>
                  <p className="max-w-sm text-xs text-[#6F6B64]">
                    Render edilmiş .mp4, .mkv, .mov veya .webm videosunu çoklu parçaya bölün, kırpın ve sonuna osu!türkiye YouTube geçişi ekleyin.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handlePickVideo()}
                    className="studio-btn-secondary mt-2 h-8 px-3.5 text-xs"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Dosya Seç
                  </button>
                </>
              )}
            </div>
          ) : (
            <>
              <div className="flex flex-col items-center justify-center rounded-xl border border-[rgba(233,228,218,0.08)] bg-[#101215] p-4">
                <div className="group relative flex aspect-[9/16] max-h-[500px] w-full max-w-[282px] items-center justify-center overflow-hidden rounded-lg border border-[rgba(233,228,218,0.08)] bg-black">
                  <video
                    ref={videoRef}
                    key={probe.mediaUrl}
                    src={probe.mediaUrl}
                    preload="metadata"
                    playsInline
                    onClick={togglePlay}
                    onLoadedMetadata={(e) => {
                      setVideoReady(true);
                      setVideoError(null);
                      const firstIn = segmentsRef.current[0]?.sourceIn ?? 0;
                      const v = e.currentTarget;
                      if (Math.abs(v.currentTime - firstIn) > 0.05) {
                        try {
                          v.currentTime = firstIn;
                        } catch {
                          // ignore
                        }
                      }
                    }}
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                    onTimeUpdate={handleTimeUpdate}
                    onEnded={() => {
                      setIsPlaying(false);
                      const endSec = getShortsTotalDuration(segmentsRef.current);
                      playheadRef.current = endSec;
                      setPlayheadSec(endSec);
                    }}
                    onError={(e) => {
                      const err = e.currentTarget.error;
                      setVideoReady(false);
                      setIsPlaying(false);
                      setVideoError(
                        err?.message ||
                          `Video önizlemesi yüklenemedi (hata kodu: ${err?.code ?? "bilinmiyor"}).`
                      );
                    }}
                    className="h-full w-full cursor-pointer object-contain"
                  />

                  {!videoError && videoReady && !isPlaying && outroAlpha <= 0.01 && (
                    <button
                      type="button"
                      onClick={togglePlay}
                      aria-label="Oynat"
                      className="absolute flex h-12 w-12 items-center justify-center rounded-full border border-[rgba(233,228,218,0.22)] bg-[#101215]/70 text-[#FAF8F5] opacity-85 transition-opacity hover:opacity-100"
                    >
                      <Play className="ml-0.5 h-5 w-5 fill-current" />
                    </button>
                  )}

                  {videoError && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#101215]/95 p-4 text-center">
                      <AlertTriangle className="h-6 w-6 text-[#E5484D]" />
                      <div className="text-xs font-medium text-[#E9E4DA]">Önizleme yüklenemedi</div>
                      <div className="text-[11px] text-[#A6A199]">{videoError}</div>
                    </div>
                  )}

                  {outroAlpha > 0.01 && (
                    <div
                      className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-5 text-center"
                      style={{
                        opacity: outroAlpha,
                        backdropFilter: `blur(${Math.round(outro.blurSigma * 0.45)}px)`,
                        WebkitBackdropFilter: `blur(${Math.round(outro.blurSigma * 0.45)}px)`,
                        backgroundColor: `rgba(10, 12, 15, ${0.38 * outroAlpha})`
                      }}
                    >
                      <div
                        className="text-[19px] font-bold leading-snug tracking-tight"
                        style={{
                          color: "#F3EFE7",
                          textShadow: "0 2px 12px rgba(0,0,0,0.8)"
                        }}
                      >
                        <div>{outro.line1}</div>
                        <div>
                          <span style={{ color: "#E41B42" }}>{outro.accentText}</span>{" "}
                          <span>{outro.line2Suffix}</span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* ClipBlend-style multi-segment timeline */}
              <section className="space-y-3 rounded-xl border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${durationTone}`}
                    >
                      {formatTime(totalDur)}
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-[#A6A199]">
                      <span ref={playheadTimeRef}>{formatTime(playheadSec)}</span> / {formatTime(totalDur)}
                    </span>
                    <span className="rounded bg-[#141619] px-2 py-0.5 text-[11px] text-[#6F6B64]">
                      {segments.length} parça
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={togglePlay}
                      title="Oynat / Duraklat (Space)"
                      className="studio-btn-secondary h-7 px-2.5 text-xs"
                    >
                      {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={handleSplit}
                      title="Böl (C)"
                      className="studio-btn-secondary h-7 px-2.5 text-xs"
                    >
                      <Scissors className="h-3.5 w-3.5 text-[#E41B42]" />
                      <span>Böl</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTrimPlayhead("in")}
                      title="Başı Kırp (I)"
                      className="studio-btn-secondary h-7 px-2 text-xs font-mono"
                    >
                      I
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTrimPlayhead("out")}
                      title="Sonu Kırp (O)"
                      className="studio-btn-secondary h-7 px-2 text-xs font-mono"
                    >
                      O
                    </button>
                    <button
                      type="button"
                      disabled={selectedIndex <= 0}
                      onClick={() => handleMoveSegment(-1)}
                      title="Parçayı sola taşı"
                      className="studio-btn-secondary h-7 w-7 p-0"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={selectedIndex < 0 || selectedIndex >= segments.length - 1}
                      onClick={() => handleMoveSegment(1)}
                      title="Parçayı sağa taşı"
                      className="studio-btn-secondary h-7 w-7 p-0"
                    >
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={segments.length <= 1 || !selectedId}
                      onClick={handleDeleteSelected}
                      title="Seçili parçayı sil (Del)"
                      className="studio-btn-secondary h-7 w-7 p-0 hover:text-[#E5484D]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={history.length === 0}
                      onClick={handleUndo}
                      title="Geri Al (Ctrl+Z)"
                      className="studio-btn-secondary h-7 w-7 p-0"
                    >
                      <Undo2 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={handleReset}
                      title="Tüm kesimleri sıfırla"
                      className="studio-btn-ghost h-7 px-2 text-xs"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Sıfırla</span>
                    </button>
                  </div>
                </div>

                <div className="select-none space-y-1">
                  {/* Time Ruler */}
                  <div
                    onPointerDown={(e) => {
                      const rect = trackRef.current?.getBoundingClientRect();
                      if (!rect || rect.width <= 0) return;
                      scrubbingRef.current = true;
                      const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                      seekToTimeline(Math.min(totalDur, ratio * trackScaleSec));
                    }}
                    className="relative h-5 w-full cursor-pointer"
                  >
                    {rulerTicks.map((t) => {
                      const pct = (t / trackScaleSec) * 100;
                      const isEnd = t >= trackScaleSec - 0.01;
                      const isStart = t <= 0.01;
                      return (
                        <div
                          key={t}
                          style={{ left: `${pct}%` }}
                          className="pointer-events-none absolute bottom-0 top-0 flex flex-col items-start justify-end"
                        >
                          <span
                            className={`font-mono text-[9px] leading-none tabular-nums text-[#6F6B64] ${
                              isEnd ? "-translate-x-full" : isStart ? "" : "-translate-x-1/2"
                            }`}
                          >
                            {formatRulerTime(t)}
                          </span>
                          <div className="mt-0.5 h-1.5 w-px bg-[rgba(233,228,218,0.18)]" />
                        </div>
                      );
                    })}
                  </div>

                  {/* Outer wrapper stays overflow-visible so playhead knob never clips */}
                  <div
                    ref={trackRef}
                    onPointerDown={(e) => {
                      const target = e.target as HTMLElement;
                      if (target.dataset.trimHandle) return;
                      const rect = trackRef.current?.getBoundingClientRect();
                      if (!rect || rect.width <= 0) return;
                      scrubbingRef.current = true;
                      const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                      seekToTimeline(Math.min(totalDur, ratio * trackScaleSec));
                    }}
                    className="relative h-16 w-full cursor-pointer"
                  >
                    <div className="relative flex h-full w-full overflow-hidden rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#101215]">
                      {segments.map((seg, idx) => {
                        const dur = segmentDuration(seg);
                        const widthPct = trackScaleSec > 0 ? (dur / trackScaleSec) * 100 : 0;
                        const isSelected = seg.id === selectedId;
                        return (
                          <div
                            key={seg.id}
                            style={{ width: `${widthPct}%` }}
                            className={`relative flex h-full shrink-0 flex-col justify-center overflow-hidden border-r border-[#101215] px-2.5 transition-colors ${
                              isSelected
                                ? "bg-[#23292E] ring-1 ring-inset ring-[#E41B42]"
                                : "bg-[#1B1F23] hover:bg-[#23292E]/80"
                            }`}
                          >
                            <div className="truncate text-[11px] font-semibold text-[#E9E4DA]">
                              #{idx + 1}
                            </div>
                            <div className="truncate font-mono text-[10px] tabular-nums text-[#A6A199]">
                              {formatTime(seg.sourceIn)}–{formatTime(seg.sourceOut)}
                            </div>

                            <div
                              data-trim-handle="in"
                              title="Sol kenarı sürükle"
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                const rect = trackRef.current?.getBoundingClientRect();
                                if (!rect) return;
                                try {
                                  e.currentTarget.setPointerCapture(e.pointerId);
                                } catch {
                                  // ignore
                                }
                                setSelectedId(seg.id);
                                activeSegIndexRef.current = idx;
                                trimDragRef.current = {
                                  segmentId: seg.id,
                                  edge: "in",
                                  startX: e.clientX,
                                  trackWidth: rect.width,
                                  initialSourceSec: seg.sourceIn,
                                  trackScaleSec,
                                  snapshot: segments.map((s) => ({ ...s })),
                                  didChange: false
                                };
                              }}
                              className="absolute bottom-0 left-0 top-0 z-10 w-2.5 cursor-ew-resize bg-[#E41B42]/45 hover:bg-[#E41B42]"
                            />
                            <div
                              data-trim-handle="out"
                              title="Sağ kenarı sürükle"
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                const rect = trackRef.current?.getBoundingClientRect();
                                if (!rect) return;
                                try {
                                  e.currentTarget.setPointerCapture(e.pointerId);
                                } catch {
                                  // ignore
                                }
                                setSelectedId(seg.id);
                                activeSegIndexRef.current = idx;
                                trimDragRef.current = {
                                  segmentId: seg.id,
                                  edge: "out",
                                  startX: e.clientX,
                                  trackWidth: rect.width,
                                  initialSourceSec: seg.sourceOut,
                                  trackScaleSec,
                                  snapshot: segments.map((s) => ({ ...s })),
                                  didChange: false
                                };
                              }}
                              className="absolute bottom-0 right-0 top-0 z-10 w-2.5 cursor-ew-resize bg-[#E41B42]/45 hover:bg-[#E41B42]"
                            />
                          </div>
                        );
                      })}

                      {outroWidthPct > 0 && (
                        <div
                          style={{ left: `${outroLeftPct}%`, width: `${outroWidthPct}%` }}
                          className="pointer-events-none absolute bottom-0 top-0 border-l border-[#E41B42]/70 bg-[#E41B42]/18"
                        >
                          <span className="absolute right-1.5 top-1 text-[9px] font-medium text-[#FAF8F5]">
                            Outro
                          </span>
                        </div>
                      )}

                      {shortsLimitPct !== null && (
                        <div
                          style={{ left: `${shortsLimitPct}%` }}
                          className="pointer-events-none absolute bottom-0 top-0 border-l border-dashed border-[#E5A93B]/60"
                        >
                          <span className="absolute -left-5 bottom-1 rounded bg-[#141619]/90 px-1 font-mono text-[8px] text-[#E5A93B]">
                            60s
                          </span>
                        </div>
                      )}
                    </div>

                    <div
                      ref={playheadLineRef}
                      style={{ left: `${playheadPct}%` }}
                      className="pointer-events-none absolute -top-1 bottom-0 z-20 w-0.5 -translate-x-1/2 bg-[#FAF8F5]"
                    >
                      <div className="absolute -left-[5px] -top-1 h-3 w-3 rounded-full border border-[#FAF8F5] bg-[#E41B42]" />
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#6F6B64]">
                  <span>Kısayollar: Space Oynat</span>
                  <span>C Böl</span>
                  <span>I Başı Kırp</span>
                  <span>O Sonu Kırp</span>
                  <span>Del Sil</span>
                  <span>Ctrl+Z Geri Al</span>
                </div>
              </section>
            </>
          )}
        </div>

        {/* Right Panel: Outro Transition & Export */}
        <aside className="flex flex-col gap-5 p-5 xl:col-span-4">
          <section className="space-y-3 rounded-xl border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-[13px] font-semibold text-[#E9E4DA]">Bitiş geçişi (Outro)</h2>
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#A6A199]">
                <input
                  type="checkbox"
                  checked={outro.enabled}
                  onChange={(e) => setOutro((o) => ({ ...o, enabled: e.target.checked }))}
                />
                <span>Aktif</span>
              </label>
            </div>

            <label className="block space-y-1 text-[11px] text-[#A6A199]">
              <div className="flex justify-between">
                <span>Süre</span>
                <span className="font-mono tabular-nums text-[#E9E4DA]">{outro.durationSec.toFixed(1)}s</span>
              </div>
              <input
                type="range"
                min={1}
                max={6}
                step={0.1}
                disabled={!outro.enabled}
                value={outro.durationSec}
                onChange={(e) => setOutro((o) => ({ ...o, durationSec: Number(e.target.value) }))}
                className="w-full"
              />
            </label>

            <label className="block space-y-1 text-[11px] text-[#A6A199]">
              <div className="flex justify-between">
                <span>Bulanıklık (gblur)</span>
                <span className="font-mono tabular-nums text-[#E9E4DA]">{outro.blurSigma}</span>
              </div>
              <input
                type="range"
                min={4}
                max={48}
                step={1}
                disabled={!outro.enabled}
                value={outro.blurSigma}
                onChange={(e) => setOutro((o) => ({ ...o, blurSigma: Number(e.target.value) }))}
                className="w-full"
              />
            </label>

            <label className="block space-y-1 text-[11px] text-[#A6A199]">
              <div className="flex justify-between">
                <span>Ses azaltma</span>
                <span className="font-mono tabular-nums text-[#E9E4DA]">{outro.fadeAudioSec.toFixed(1)}s</span>
              </div>
              <input
                type="range"
                min={0}
                max={3}
                step={0.1}
                disabled={!outro.enabled}
                value={outro.fadeAudioSec}
                onChange={(e) => setOutro((o) => ({ ...o, fadeAudioSec: Number(e.target.value) }))}
                className="w-full"
              />
            </label>

            <div className="space-y-2.5 pt-1">
              <label className="block space-y-1 text-[11px] text-[#A6A199]">
                <span>Satır 1</span>
                <input
                  type="text"
                  disabled={!outro.enabled}
                  value={outro.line1}
                  onChange={(e) => setOutro((o) => ({ ...o, line1: e.target.value }))}
                  className="studio-input"
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1 text-[11px] text-[#A6A199]">
                  <span>Vurgu (kırmızı)</span>
                  <input
                    type="text"
                    disabled={!outro.enabled}
                    value={outro.accentText}
                    onChange={(e) => setOutro((o) => ({ ...o, accentText: e.target.value }))}
                    className="studio-input"
                  />
                </label>
                <label className="block space-y-1 text-[11px] text-[#A6A199]">
                  <span>Satır 2 sonu</span>
                  <input
                    type="text"
                    disabled={!outro.enabled}
                    value={outro.line2Suffix}
                    onChange={(e) => setOutro((o) => ({ ...o, line2Suffix: e.target.value }))}
                    className="studio-input"
                  />
                </label>
              </div>
            </div>
          </section>

          <section className="space-y-3 rounded-xl border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] p-4">
            <h2 className="text-[13px] font-semibold text-[#E9E4DA]">Dışa aktarma</h2>

            <label className="block space-y-1 text-[11px] text-[#A6A199]">
              <span>Kodlayıcı</span>
              <select
                value={preferredEncoder}
                onChange={(e) =>
                  setPreferredEncoder(e.target.value as "auto" | "h264_nvenc" | "libx264")
                }
                className="studio-select w-full"
              >
                <option value="auto">Otomatik (NVENC / x264)</option>
                <option value="h264_nvenc">h264_nvenc (GPU)</option>
                <option value="libx264">libx264 (CPU)</option>
              </select>
            </label>

            <label className="block space-y-1 text-[11px] text-[#A6A199]">
              <span>Çıktı dosyası</span>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={outputPath}
                  onChange={(e) => setOutputPath(e.target.value)}
                  placeholder="..._shorts.mp4"
                  className="studio-input flex-1 font-mono text-[11px]"
                />
                <button
                  type="button"
                  onClick={() => void handlePickOutput()}
                  className="studio-btn-secondary h-8 shrink-0 px-2.5 text-xs"
                >
                  Seç
                </button>
              </div>
            </label>

            {exporting && (
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="truncate text-[#A6A199]">{exportMessage || "İşleniyor..."}</span>
                  <span className="font-mono tabular-nums text-[#E9E4DA]">
                    {exportPercent.toFixed(0)}%
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[#141619]">
                  <div
                    className="h-full rounded-full bg-[#E41B42] transition-all duration-150"
                    style={{ width: `${Math.min(100, Math.max(0, exportPercent))}%` }}
                  />
                </div>
              </div>
            )}

            {exportResult && (
              <div className="space-y-2 rounded-lg border border-[#4CC38A]/35 bg-[#4CC38A]/10 p-3 text-xs">
                <div className="flex items-center gap-2 font-medium text-[#4CC38A]">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>Shorts hazır</span>
                </div>
                <div className="font-mono text-[11px] tabular-nums text-[#E9E4DA]">
                  {exportResult.durationSec.toFixed(1)}s ·{" "}
                  {(exportResult.bytes / (1024 * 1024)).toFixed(2)} MB · {exportResult.encoder}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void window.osuStudio.jobs.openOutputDir(dirnameOf(exportResult.outputVideoPath))
                  }
                  className="studio-btn-secondary h-7 w-full text-xs"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-[#E41B42]" />
                  <span>Klasörü Aç</span>
                </button>
              </div>
            )}

            {errorMessage && (
              <div className="flex items-start gap-2 rounded-lg border border-[#E5484D]/35 bg-[#E5484D]/10 p-3 text-xs text-[#E9E4DA]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#E5484D]" />
                <span className="break-words">{errorMessage}</span>
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
