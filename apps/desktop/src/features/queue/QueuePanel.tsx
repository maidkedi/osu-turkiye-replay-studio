import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  FolderOpen,
  Layers,
  ListChecks,
  Loader2,
  OctagonX,
  Scissors,
  Terminal,
  Trash2,
  XCircle
} from "lucide-react";
import type { RenderJobStage } from "@osu-render/contracts";
import type { JobLogEntry, JobRecord } from "../../shared/ipc";

export interface QueuePanelProps {
  compact?: boolean;
  onOpenShortsEditor?: (videoPath: string) => void;
}

interface StageStep {
  key: RenderJobStage;
  label: string;
}

const PIPELINE_STEPS: readonly StageStep[] = [
  { key: "resolving_data", label: "Veri" },
  { key: "unpacking_skin", label: "Skin" },
  { key: "danser_pass1", label: "Danser" },
  { key: "composing_assets", label: "PNG" },
  { key: "ffmpeg_pass2", label: "NVENC Birleştirme" }
] as const;

const STAGE_ORDER: Record<RenderJobStage, number> = {
  queued: -1,
  resolving_data: 0,
  unpacking_skin: 1,
  danser_pass1: 2,
  composing_assets: 3,
  ffmpeg_pass2: 4,
  completed: 5,
  cancelled: -2,
  failed: -3
};

const STAGE_LABELS: Record<RenderJobStage, string> = {
  queued: "Sırada",
  resolving_data: "Veri",
  unpacking_skin: "Skin",
  danser_pass1: "Danser",
  composing_assets: "PNG",
  ffmpeg_pass2: "NVENC",
  completed: "Tamamlandı",
  cancelled: "İptal Edildi",
  failed: "Hata"
};

function isActiveStatus(status: RenderJobStage): boolean {
  return (
    status === "queued" ||
    status === "resolving_data" ||
    status === "unpacking_skin" ||
    status === "danser_pass1" ||
    status === "composing_assets" ||
    status === "ffmpeg_pass2"
  );
}

function isFinishedStatus(status: RenderJobStage): boolean {
  return status === "completed" || status === "cancelled" || status === "failed";
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleTimeString("tr-TR", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
  } catch {
    return iso;
  }
}

function getStatusBadgeClass(status: RenderJobStage): string {
  switch (status) {
    case "completed":
      return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
    case "failed":
      return "border-rose-500/40 bg-rose-500/15 text-rose-300";
    case "cancelled":
      return "border-amber-500/40 bg-amber-500/15 text-amber-300";
    case "queued":
      return "border-[rgba(233,228,218,0.12)] bg-[#23292E] text-[#A6A199]";
    default:
      return "border-[#E41B42]/40 bg-[#E41B42]/15 text-[#E9E4DA]";
  }
}

function getLogLevelClass(level: JobLogEntry["level"]): string {
  switch (level) {
    case "error":
      return "text-rose-400";
    case "warn":
      return "text-amber-300";
    default:
      return "text-[#A6A199]";
  }
}

function upsertJob(list: JobRecord[], incoming: JobRecord): JobRecord[] {
  const index = list.findIndex((item) => item.jobId === incoming.jobId);
  if (index === -1) {
    return [incoming, ...list];
  }
  const next = [...list];
  // Preserve already-streamed logs if incoming snapshot has fewer
  const existingLogs = next[index].logs;
  const mergedLogs = incoming.logs.length >= existingLogs.length ? incoming.logs : existingLogs;
  next[index] = { ...incoming, logs: mergedLogs };
  return next;
}

interface StageBarProps {
  job: JobRecord;
}

function StageProgressBar({ job }: StageBarProps): ReactElement {
  const currentIdx = STAGE_ORDER[job.status];
  const isCompleted = job.status === "completed";
  const isFailed = job.status === "failed";
  const isCancelled = job.status === "cancelled";

  // Infer last reached step if failed/cancelled from logs
  const lastLoggedStepIdx = useMemo(() => {
    if (!isFailed && !isCancelled) return currentIdx;
    for (let i = job.logs.length - 1; i >= 0; i--) {
      const idx = STAGE_ORDER[job.logs[i].stage];
      if (idx >= 0 && idx < PIPELINE_STEPS.length) {
        return idx;
      }
    }
    return 0;
  }, [isFailed, isCancelled, currentIdx, job.logs]);

  return (
    <div className="grid grid-cols-5 gap-1.5">
      {PIPELINE_STEPS.map((step, index) => {
        const stepDone = isCompleted || (currentIdx > index && currentIdx >= 0);
        const stepRunning = !isCompleted && !isFailed && !isCancelled && currentIdx === index;
        const stepError = (isFailed || isCancelled) && lastLoggedStepIdx === index;
        const stepReachedBeforeError = (isFailed || isCancelled) && index < lastLoggedStepIdx;

        return (
          <div
            key={step.key}
            className={[
              "flex flex-col gap-1 rounded-lg border px-2 py-1.5 transition-colors",
              stepRunning
                ? "border-[#E41B42]/60 bg-[#E41B42]/10"
                : stepDone || stepReachedBeforeError
                  ? "border-emerald-500/35 bg-emerald-500/10"
                  : stepError
                    ? "border-rose-500/45 bg-rose-500/10"
                    : "border-[rgba(233,228,218,0.08)] bg-[#141619]"
            ].join(" ")}
          >
            <div className="flex items-center justify-between gap-1">
              <span className="font-mono text-[10px] text-[#6F6B64] tabular-nums">
                {index + 1}
              </span>
              {stepRunning ? (
                <Loader2 className="h-3 w-3 animate-spin text-[#E41B42]" />
              ) : stepDone || stepReachedBeforeError ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : stepError ? (
                <XCircle className="h-3 w-3 text-rose-400" />
              ) : (
                <span className="h-2 w-2 rounded-full bg-[rgba(233,228,218,0.08)]" />
              )}
            </div>
            <div
              className={[
                "truncate text-[11px] font-medium",
                stepRunning
                  ? "text-white"
                  : stepDone || stepReachedBeforeError
                    ? "text-emerald-200"
                    : stepError
                      ? "text-rose-200"
                      : "text-[#6F6B64]"
              ].join(" ")}
            >
              {step.label}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function QueuePanel({ compact = false, onOpenShortsEditor }: QueuePanelProps): ReactElement {
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [logs, setLogs] = useState<JobLogEntry[]>([]);
  const [levelFilter, setLevelFilter] = useState<"all" | JobLogEntry["level"]>("all");
  const [stageFilter, setStageFilter] = useState<"all" | RenderJobStage>("all");
  const [autoScroll, setAutoScroll] = useState(true);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [clearingFinished, setClearingFinished] = useState(false);

  const consoleEndRef = useRef<HTMLDivElement | null>(null);

  // Load initial jobs & subscribe to real-time updates + logs
  useEffect(() => {
    if (!window.osuStudio) {
      setLoading(false);
      return;
    }
    let mounted = true;

    window.osuStudio.jobs
      .list()
      .then((initial) => {
        if (!mounted) return;
        setJobs(initial);
        const collected: JobLogEntry[] = [];
        for (const job of initial) {
          collected.push(...job.logs);
        }
        collected.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
        setLogs(collected.slice(-500));
        if (initial.length > 0) {
          setSelectedJobId((prev) => prev ?? initial[0].jobId);
        }
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    const unsubUpdate = window.osuStudio.jobs.onUpdate((updatedJob) => {
      if (!mounted) return;
      setJobs((prev) => upsertJob(prev, updatedJob));
      setSelectedJobId((prev) => prev ?? updatedJob.jobId);
    });

    const unsubLog = window.osuStudio.jobs.onLog((entry) => {
      if (!mounted) return;
      setLogs((prev) => [...prev.slice(-999), entry]);
      setJobs((prev) =>
        prev.map((job) =>
          job.jobId === entry.jobId
            ? { ...job, logs: [...job.logs.slice(-499), entry] }
            : job
        )
      );
    });

    return () => {
      mounted = false;
      unsubUpdate();
      unsubLog();
    };
  }, []);

  const filteredLogs = useMemo(() => {
    return logs.filter((entry) => {
      if (selectedJobId && entry.jobId !== selectedJobId) return false;
      if (levelFilter !== "all" && entry.level !== levelFilter) return false;
      if (stageFilter !== "all" && entry.stage !== stageFilter) return false;
      return true;
    });
  }, [logs, selectedJobId, levelFilter, stageFilter]);

  useEffect(() => {
    if (!autoScroll) return;
    consoleEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [filteredLogs.length, autoScroll]);

  const handleCancelJob = useCallback(async (jobId: string): Promise<void> => {
    setActionBusyId(jobId);
    try {
      await window.osuStudio.jobs.cancel(jobId);
    } finally {
      setActionBusyId(null);
    }
  }, []);

  const handleOpenOutput = useCallback(async (dirPath?: string): Promise<void> => {
    await window.osuStudio.jobs.openOutputDir(dirPath);
  }, []);

  const handleClearFinished = useCallback(async (): Promise<void> => {
    setClearingFinished(true);
    try {
      await window.osuStudio.jobs.clearFinished();
      const refreshed = await window.osuStudio.jobs.list();
      setJobs(refreshed);
      const remainingIds = new Set(refreshed.map((j) => j.jobId));
      setLogs((prev) => prev.filter((l) => remainingIds.has(l.jobId)));
      setSelectedJobId((prev) =>
        prev && remainingIds.has(prev) ? prev : (refreshed[0]?.jobId ?? null)
      );
    } finally {
      setClearingFinished(false);
    }
  }, []);

  const activeCount = useMemo(
    () => jobs.filter((job) => isActiveStatus(job.status)).length,
    [jobs]
  );
  const finishedCount = useMemo(
    () => jobs.filter((job) => isFinishedStatus(job.status)).length,
    [jobs]
  );

  return (
    <div
      className={
        compact
          ? "flex flex-col gap-3 text-[#E9E4DA]"
          : "flex flex-col gap-4 p-5 lg:p-6 text-[#E9E4DA]"
      }
    >
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] px-4 py-3">
        <div className="flex items-center gap-2.5">
          <ListChecks className="h-4 w-4 text-[#E41B42]" />
          <h2 className="text-sm font-semibold text-[#E9E4DA]">Render Kuyruğu</h2>
          <span className="rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-0.5 font-mono text-[11px] text-[#A6A199] tabular-nums">
            Aktif: {activeCount}
          </span>
          <span className="rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-0.5 font-mono text-[11px] text-[#A6A199] tabular-nums">
            Toplam: {jobs.length}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleOpenOutput()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] px-3 text-xs font-medium text-[#E9E4DA] transition-colors hover:border-[rgba(233,228,218,0.16)] hover:text-white"
          >
            <FolderOpen className="h-3.5 w-3.5 text-[#E41B42]" />
            Çıktı Klasörünü Aç
          </button>

          <button
            type="button"
            onClick={() => void handleClearFinished()}
            disabled={finishedCount === 0 || clearingFinished}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] px-3 text-xs font-medium text-[#A6A199] transition-colors hover:border-rose-500/40 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {clearingFinished ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" />
            )}
            Tamamlananları Temizle
          </button>
        </div>
      </div>

      {/* Jobs List */}
      <div className="space-y-3">
        {loading ? (
          <div className="flex items-center justify-center gap-2 rounded-xl border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] py-10 text-xs text-[#A6A199]">
            <Loader2 className="h-4 w-4 animate-spin text-[#E41B42]" />
            Kuyruk yükleniyor...
          </div>
        ) : jobs.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[rgba(233,228,218,0.08)] bg-[#1B1F23]/60 py-12 text-center">
            <Layers className="h-7 w-7 text-[#6F6B64]" />
            <div className="text-sm font-medium text-[#A6A199]">Kuyrukta render işi yok</div>
            <div className="text-xs text-[#6F6B64]">
              Dashboard üzerinden bir .osr seçip "Tam Video + Thumbnail Renderla" ile iş başlatın.
            </div>
          </div>
        ) : (
          jobs.map((job) => {
            const active = isActiveStatus(job.status);
            const selected = selectedJobId === job.jobId;
            const overallPct = Math.min(100, Math.max(0, job.percent));
            const stagePct = Math.min(100, Math.max(0, job.stagePercent));

            return (
              <div
                key={job.jobId}
                onClick={() => setSelectedJobId(job.jobId)}
                className={[
                  "cursor-pointer rounded-xl border p-4 transition-colors",
                  selected
                    ? "border-[#E41B42]/55 bg-[#1B1F23]"
                    : "border-[rgba(233,228,218,0.08)] bg-[#1B1F23] hover:border-[rgba(233,228,218,0.16)]"
                ].join(" ")}
              >
                {/* Top info row */}
                <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={[
                          "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold",
                          getStatusBadgeClass(job.status)
                        ].join(" ")}
                      >
                        {active && job.status !== "queued" && (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        )}
                        {job.status === "completed" && <CheckCircle2 className="h-3 w-3" />}
                        {job.status === "failed" && <AlertCircle className="h-3 w-3" />}
                        {job.status === "queued" && <Clock className="h-3 w-3" />}
                        {STAGE_LABELS[job.status]}
                      </span>
                      <span className="truncate text-sm font-semibold text-white">
                        {job.playerName}
                      </span>
                      <span className="text-[#6F6B64]">·</span>
                      <span className="truncate text-xs text-[#A6A199]">{job.beatmapTitle}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-[#6F6B64]">
                      <span>#{job.jobId.slice(0, 8)}</span>
                      <span>·</span>
                      <span className="tabular-nums">{formatTime(job.createdAt)}</span>
                      {job.message && (
                        <>
                          <span>·</span>
                          <span className="truncate font-sans text-[#A6A199]">{job.message}</span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Per-job action buttons */}
                  <div
                    className="flex items-center gap-2"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {active && (
                      <button
                        type="button"
                        onClick={() => void handleCancelJob(job.jobId)}
                        disabled={actionBusyId === job.jobId}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 text-xs font-medium text-rose-300 transition-colors hover:bg-rose-500/20 disabled:opacity-50"
                      >
                        {actionBusyId === job.jobId ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <OctagonX className="h-3.5 w-3.5" />
                        )}
                        İptal Et
                      </button>
                    )}

                    {job.status === "completed" && job.manifest?.outputs?.finalVideoPath && onOpenShortsEditor && (
                      <button
                        type="button"
                        onClick={() => onOpenShortsEditor(job.manifest!.outputs.finalVideoPath)}
                        title="Videoyu Shorts Editör'de aç"
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#E41B42]/40 bg-[#E41B42]/10 px-2.5 text-xs font-medium text-[#E9E4DA] transition-colors hover:bg-[#E41B42]/20"
                      >
                        <Scissors className="h-3.5 w-3.5 text-[#E41B42]" />
                        Shorts Editör'de Aç
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void handleOpenOutput(job.outputDir)}
                      title="Bu işin çıktı klasörünü aç"
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 text-xs font-medium text-[#A6A199] transition-colors hover:border-[rgba(233,228,218,0.16)] hover:text-white"
                    >
                      <FolderOpen className="h-3.5 w-3.5 text-[#E41B42]" />
                      Klasör
                    </button>
                  </div>
                </div>

                {/* 5-step stage bar */}
                <div className="mb-3">
                  <StageProgressBar job={job} />
                </div>

                {/* Overall + Stage Progress Bars */}
                <div className="space-y-2">
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[11px]">
                      <span className="text-[#A6A199]">Genel İlerleme</span>
                      <span className="font-mono font-semibold text-[#E9E4DA] tabular-nums">
                        {overallPct.toFixed(1)}%
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-[#141619]">
                      <div
                        className={[
                          "h-full rounded-full transition-colors duration-150 duration-300",
                          job.status === "failed"
                            ? "bg-rose-500"
                            : job.status === "cancelled"
                              ? "bg-amber-500"
                              : job.status === "completed"
                                ? "bg-emerald-500"
                                : "bg-[#E41B42]"
                        ].join(" ")}
                        style={{ width: `${overallPct}%` }}
                      />
                    </div>
                  </div>

                  {active && job.status !== "queued" && (
                    <div>
                      <div className="mb-1 flex items-center justify-between text-[11px]">
                        <span className="text-[#6F6B64]">
                          Aktif Aşama ({STAGE_LABELS[job.status]})
                        </span>
                        <span className="font-mono text-[#A6A199] tabular-nums">
                          {stagePct.toFixed(1)}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#141619]">
                        <div
                          className="h-full rounded-full bg-[#E9E4DA] transition-colors duration-150"
                          style={{ width: `${stagePct}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Error details if failed */}
                {job.error && (
                  <div className="mt-3 flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                    <span className="break-all font-mono text-[11px]">{job.error}</span>
                  </div>
                )}

                {/* Manifest summary if completed */}
                {job.manifest && (
                  <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-emerald-500/25 bg-emerald-950/20 px-3 py-2 font-mono text-[11px] text-emerald-200 tabular-nums">
                    <span>
                      {job.manifest.resolution.width}×{job.manifest.resolution.height} @{" "}
                      {job.manifest.resolution.fps}fps
                    </span>
                    <span>·</span>
                    <span>{job.manifest.encoder}</span>
                    <span>·</span>
                    <span>{(job.manifest.durationMs / 1000).toFixed(1)}s render</span>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Live Terminal Log Console */}
      {!compact && (
        <section className="flex flex-col overflow-hidden rounded-xl border border-[rgba(233,228,218,0.08)] bg-[#141619]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(233,228,218,0.08)] bg-[#1B1F23] px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-[#E41B42]" />
              <span className="text-xs font-semibold text-[#E9E4DA]">Canlı Render Konsolu</span>
              <span className="rounded bg-[#141619] px-1.5 py-0.5 font-mono text-[10px] text-[#A6A199] tabular-nums border border-[rgba(233,228,218,0.08)]">
                {filteredLogs.length} satır
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={selectedJobId ?? ""}
                onChange={(e) => setSelectedJobId(e.target.value || null)}
                aria-label="İş filtresi"
                className="h-7 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
              >
                <option value="">Tüm İşler</option>
                {jobs.map((job) => (
                  <option key={job.jobId} value={job.jobId}>
                    #{job.jobId.slice(0, 8)} — {job.playerName}
                  </option>
                ))}
              </select>

              <select
                value={stageFilter}
                onChange={(e) => setStageFilter(e.target.value as "all" | RenderJobStage)}
                aria-label="Aşama filtresi"
                className="h-7 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
              >
                <option value="all">Tüm Aşamalar</option>
                {PIPELINE_STEPS.map((step) => (
                  <option key={step.key} value={step.key}>
                    {step.label}
                  </option>
                ))}
              </select>

              <select
                value={levelFilter}
                onChange={(e) => setLevelFilter(e.target.value as "all" | JobLogEntry["level"])}
                aria-label="Seviye filtresi"
                className="h-7 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
              >
                <option value="all">Tüm Seviyeler</option>
                <option value="info">Bilgi</option>
                <option value="warn">Uyarı</option>
                <option value="error">Hata</option>
              </select>

              <button
                type="button"
                onClick={() => setAutoScroll((v) => !v)}
                className={[
                  "h-7 rounded-lg border px-2.5 text-xs font-medium transition-colors",
                  autoScroll
                    ? "border-[#E41B42]/40 bg-[#E41B42]/15 text-[#E9E4DA]"
                    : "border-[rgba(233,228,218,0.08)] bg-[#141619] text-[#A6A199] hover:text-[#E9E4DA]"
                ].join(" ")}
              >
                Oto-Kaydır
              </button>

              <button
                type="button"
                onClick={() => setLogs([])}
                className="h-7 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 text-xs font-medium text-[#A6A199] transition-colors hover:border-[rgba(233,228,218,0.16)] hover:text-white"
              >
                Konsolu Temizle
              </button>
            </div>
          </div>

          <div className="h-[260px] overflow-y-auto p-3 font-mono text-[11px] leading-relaxed">
            {filteredLogs.length === 0 ? (
              <div className="flex h-full items-center justify-center text-[#6F6B64]">
                Henüz log kaydı yok.
              </div>
            ) : (
              <div className="space-y-1">
                {filteredLogs.map((entry, idx) => (
                  <div
                    key={`${entry.jobId}-${entry.timestamp}-${idx}`}
                    className="flex items-start gap-2 rounded px-1.5 py-0.5 hover:bg-white/[0.03]"
                  >
                    <span className="shrink-0 text-[#6F6B64] tabular-nums">
                      {formatTime(entry.timestamp)}
                    </span>
                    <span className="shrink-0 rounded bg-[#1B1F23] px-1.5 py-0 text-[10px] text-[#A6A199] border border-[rgba(233,228,218,0.08)]">
                      {STAGE_LABELS[entry.stage]}
                    </span>
                    <span className={["break-all", getLogLevelClass(entry.level)].join(" ")}>
                      {entry.text}
                    </span>
                  </div>
                ))}
                <div ref={consoleEndRef} />
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
