import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Clock,
  Disc,
  Download,
  FileAudio,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  MessageSquare,
  Minus,
  Music2,
  Palette,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sliders,
  Sparkles,
  User,
  X
} from "lucide-react";
import type { OsuGrade, PlayerCardOptions, PpRulesetMode, RenderContext, Template } from "@osu-render/contracts";
import type { TemplateSummary, TimingOverrides } from "../../shared/ipc";
import {
  COMMON_MODS,
  DEFAULT_TIMING,
  OSU_GRADES,
  buildExportSlug,
  computeModsBitmask,
  createInitialRenderContext,
  formatBytes
} from "./defaults";
import { DropZoneCard } from "./DropZoneCard";
import { LivePreviewPanel } from "./LivePreviewPanel";
import { PlayerCardPanel } from "./PlayerCardPanel";
import { DanserSettingsModal } from "../danser/DanserSettingsModal";
import { countOverrideLeaves } from "../danser/danser-helpers";

export interface DashboardViewProps {
  onNavigateToQueue?: () => void;
  onNavigateToStudio?: (templateId?: string) => void;
}

interface ToastMessage {
  id: number;
  kind: "success" | "error" | "info";
  title: string;
  detail?: string;
  actionLabel?: string;
  onAction?: () => void;
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function clampMin(value: number, min: number): number {
  return Number.isFinite(value) ? Math.max(min, value) : min;
}

function parseNullablePositiveInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function parseNonNegativeNumber(raw: string, fallback = 0): number {
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return parsed;
}

function inferExportFormat(filePath: string): "png" | "webp" | "jpeg" {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".webp")) return "webp";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "jpeg";
  return "png";
}

interface TimingStepperProps {
  label: string;
  hint?: string;
  value: number;
  step: number;
  min?: number;
  max?: number;
  disabled?: boolean;
  onChange: (next: number) => void;
}

function TimingStepper({
  label,
  hint,
  value,
  step,
  min = 0,
  max = 120,
  disabled = false,
  onChange
}: TimingStepperProps): ReactElement {
  const decimals = step < 0.1 ? 2 : 1;

  const applyValue = (raw: number): void => {
    const clamped = Math.min(max, Math.max(min, roundTo(raw, decimals)));
    onChange(clamped);
  };

  return (
    <div className={disabled ? "opacity-50" : undefined}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <label className="text-[11px] font-medium text-slate-300">{label}</label>
        {hint && <span className="text-[10px] text-slate-500">{hint}</span>}
      </div>
      <div className="flex items-center rounded-lg border border-[#1F2937] bg-[#0B0E14] overflow-hidden">
        <button
          type="button"
          disabled={disabled}
          onClick={() => applyValue(value - step)}
          aria-label={`${label} azalt`}
          className="flex h-8 w-8 shrink-0 items-center justify-center border-r border-[#1F2937] text-slate-400 transition-colors hover:bg-[#161D2B] hover:text-white disabled:pointer-events-none"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <input
          type="number"
          step={step}
          min={min}
          max={max}
          disabled={disabled}
          value={value}
          onChange={(e) => {
            const parsed = Number.parseFloat(e.target.value);
            if (Number.isFinite(parsed)) {
              applyValue(parsed);
            }
          }}
          className="h-8 w-full bg-transparent px-2 text-center font-mono text-xs text-slate-100 tabular-nums focus:outline-none"
        />
        <span className="pr-2 font-mono text-[10px] text-slate-500 select-none">sn</span>
        <button
          type="button"
          disabled={disabled}
          onClick={() => applyValue(value + step)}
          aria-label={`${label} artır`}
          className="flex h-8 w-8 shrink-0 items-center justify-center border-l border-[#1F2937] text-slate-400 transition-colors hover:bg-[#161D2B] hover:text-white disabled:pointer-events-none"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

export function DashboardView({
  onNavigateToQueue,
  onNavigateToStudio
}: DashboardViewProps): ReactElement {
  // Source files
  const [replayPath, setReplayPath] = useState<string | null>(null);
  const [oszPath, setOszPath] = useState<string | null>(null);
  const [extractedOsuPath, setExtractedOsuPath] = useState<string | null>(null);
  const [oskFilePath, setOskFilePath] = useState<string | null>(null);
  const [availableSkins, setAvailableSkins] = useState<string[]>([]);
  const [selectedSkinName, setSelectedSkinName] = useState<string>("");
  const [loadingSkins, setLoadingSkins] = useState(false);

  // Editable RenderContext & timing
  const [context, setContext] = useState<RenderContext>(() => createInitialRenderContext());
  const [profileQuery, setProfileQuery] = useState<string>("");
  const [customModInput, setCustomModInput] = useState<string>("");
  const [ppRulesetMode, setPpRulesetMode] = useState<PpRulesetMode>("auto");
  const [timing, setTiming] = useState<TimingOverrides>(() => ({ ...DEFAULT_TIMING }));

  // Templates
  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [hudTemplateId, setHudTemplateId] = useState<string>("hud_default");
  const [thumbnailTemplateId, setThumbnailTemplateId] = useState<string>("thumbnail_default");
  const [hudTemplate, setHudTemplate] = useState<Template | null>(null);
  const [thumbnailTemplate, setThumbnailTemplate] = useState<Template | null>(null);

  // Busy & feedback states
  const [resolvingReplay, setResolvingReplay] = useState(false);
  const [resolveStageMessage, setResolveStageMessage] = useState<string>(".osr ayrıştırılıyor...");
  const [resolvingProfile, setResolvingProfile] = useState(false);
  const [exportingThumb, setExportingThumb] = useState(false);
  const [exportingHud, setExportingHud] = useState(false);
  const [enqueuingJob, setEnqueuingJob] = useState(false);
  const [resolveWarnings, setResolveWarnings] = useState<string[]>([]);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [danserModalOpen, setDanserModalOpen] = useState(false);
  const [danserOverrides, setDanserOverrides] = useState<Record<string, unknown>>({});
  const [playerCard, setPlayerCard] = useState<PlayerCardOptions | null>(null);

  const toastCounterRef = useRef(0);
  const activeResolveRequestIdRef = useRef<string | null>(null);
  const activeResolveTimerRef = useRef<number | null>(null);
  const activeSkinPath = oskFilePath ?? (selectedSkinName || null);

  const pushToast = useCallback((toast: Omit<ToastMessage, "id">): void => {
    const id = ++toastCounterRef.current;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 6500);
  }, []);

  const dismissToast = useCallback((id: number): void => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  // Load skins and templates on mount
  const loadSkins = useCallback(async (): Promise<void> => {
    if (!window.osuStudio) return;
    setLoadingSkins(true);
    try {
      const list = await window.osuStudio.osu.listSkins();
      setAvailableSkins(list);
    } catch (err: unknown) {
      pushToast({
        kind: "error",
        title: "Skin listesi okunamadı",
        detail: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setLoadingSkins(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadSkins();
  }, [loadSkins]);

  useEffect(() => {
    if (!window.osuStudio?.settings?.get) return;
    void window.osuStudio.settings
      .get()
      .then((s) => {
        setDanserOverrides(s.danserProfiles?.solo ?? {});
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!window.osuStudio) return;
    let active = true;
    window.osuStudio.templates
      .list()
      .then((list) => {
        if (!active) return;
        setTemplates(list);
        const huds = list.filter((t) => t.purpose === "video_overlay");
        const thumbs = list.filter((t) => t.purpose === "thumbnail");
        if (huds.some((t) => t.id === "osuturkiye_hud")) {
          setHudTemplateId("osuturkiye_hud");
        } else if (huds.length > 0 && !huds.some((t) => t.id === "hud_default")) {
          setHudTemplateId(huds[0].id);
        }
        if (thumbs.some((t) => t.id === "osuturkiye_thumbnail")) {
          setThumbnailTemplateId("osuturkiye_thumbnail");
        } else if (thumbs.length > 0 && !thumbs.some((t) => t.id === "thumbnail_default")) {
          setThumbnailTemplateId(thumbs[0].id);
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        pushToast({
          kind: "error",
          title: "Şablonlar yüklenemedi",
          detail: err instanceof Error ? err.message : String(err)
        });
      });

    return () => {
      active = false;
    };
  }, [pushToast]);

  useEffect(() => {
    if (!window.osuStudio) return;
    let active = true;
    window.osuStudio.templates
      .get(hudTemplateId)
      .then((tpl) => {
        if (active) setHudTemplate(tpl);
      })
      .catch(() => {
        if (active) setHudTemplate(null);
      });
    return () => {
      active = false;
    };
  }, [hudTemplateId]);

  useEffect(() => {
    if (!window.osuStudio) return;
    let active = true;
    window.osuStudio.templates
      .get(thumbnailTemplateId)
      .then((tpl) => {
        if (active) setThumbnailTemplate(tpl);
      })
      .catch(() => {
        if (active) setThumbnailTemplate(null);
      });
    return () => {
      active = false;
    };
  }, [thumbnailTemplateId]);

  const hudTemplates = useMemo(
    () => templates.filter((t) => t.purpose === "video_overlay"),
    [templates]
  );
  const thumbnailTemplates = useMemo(
    () => templates.filter((t) => t.purpose === "thumbnail"),
    [templates]
  );

  // Sync active skinPath into context.custom.skinPath
  useEffect(() => {
    setContext((prev) =>
      prev.custom.skinPath === activeSkinPath
        ? prev
        : { ...prev, custom: { ...prev.custom, skinPath: activeSkinPath } }
    );
  }, [activeSkinPath]);

  // Subscribe to live replay resolve stage updates
  useEffect(() => {
    if (!window.osuStudio?.osu?.onResolveProgress) return;
    const unsubscribe = window.osuStudio.osu.onResolveProgress((ev) => {
      if (ev.requestId === activeResolveRequestIdRef.current) {
        setResolveStageMessage(ev.message);
      }
    });
    return () => {
      unsubscribe();
      if (activeResolveTimerRef.current !== null) {
        window.clearTimeout(activeResolveTimerRef.current);
        activeResolveTimerRef.current = null;
      }
    };
  }, []);

  const handleCancelResolve = useCallback((): void => {
    const reqId = activeResolveRequestIdRef.current;
    activeResolveRequestIdRef.current = null;
    if (activeResolveTimerRef.current !== null) {
      window.clearTimeout(activeResolveTimerRef.current);
      activeResolveTimerRef.current = null;
    }
    setResolvingReplay(false);
    setResolveStageMessage(".osr ayrıştırılıyor...");
    if (reqId && window.osuStudio?.osu?.cancelResolve) {
      void window.osuStudio.osu.cancelResolve(reqId).catch(() => {});
    }
    pushToast({
      kind: "info",
      title: "Replay çözümleme iptal edildi"
    });
  }, [pushToast]);

  // Resolve replay helper
  const runResolveReplay = useCallback(
    async (
      nextReplayPath: string,
      nextOszPath: string | null,
      nextSkinPath: string | null,
      nextRulesetMode: PpRulesetMode = ppRulesetMode
    ): Promise<void> => {
      const previousId = activeResolveRequestIdRef.current;
      if (previousId && window.osuStudio?.osu?.cancelResolve) {
        void window.osuStudio.osu.cancelResolve(previousId).catch(() => {});
      }
      if (activeResolveTimerRef.current !== null) {
        window.clearTimeout(activeResolveTimerRef.current);
        activeResolveTimerRef.current = null;
      }

      const requestId = `res_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      activeResolveRequestIdRef.current = requestId;
      setResolvingReplay(true);
      setResolveStageMessage(".osr ayrıştırılıyor...");
      setResolveWarnings([]);

      // Renderer-side safety guard just above the 45s IPC timeout.
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        activeResolveTimerRef.current = window.setTimeout(() => {
          if (activeResolveRequestIdRef.current === requestId) {
            void window.osuStudio.osu.cancelResolve?.(requestId).catch(() => {});
            reject(new Error("Replay çözümleme zaman aşımına uğradı (50 sn)."));
          }
        }, 50_000);
      });

      try {
        const result = await Promise.race([
          window.osuStudio.osu.resolveReplay({
            requestId,
            replayPath: nextReplayPath,
            oszPath: nextOszPath,
            skinPath: nextSkinPath,
            customMessage: context.custom.message,
            profileOverride: profileQuery.trim() || null,
            ppRulesetMode: nextRulesetMode
          }),
          timeoutPromise
        ]);

        if (activeResolveRequestIdRef.current !== requestId) {
          return;
        }

        setContext((prev) => ({
          ...result.context,
          custom: {
            ...result.context.custom,
            message: prev.custom.message,
            skinPath: nextSkinPath,
            profileOverride: profileQuery.trim() || result.context.custom.profileOverride
          }
        }));
        setExtractedOsuPath(result.extractedOsuPath);
        setResolveWarnings(result.warnings);

        if (result.beatmapFound === false) {
          pushToast({
            kind: "info",
            title: "Beatmap bulunamadı — .osz bırakabilirsiniz",
            detail: "Skor verileri aktarıldı; PP/SR için .osz dosyasını elle ekleyin."
          });
        } else {
          pushToast({
            kind: "success",
            title: "Replay çözümlendi",
            detail: `${result.context.player.username} — ${result.context.beatmap.artist} - ${result.context.beatmap.title} [${result.context.beatmap.version}]`
          });
        }
      } catch (err: unknown) {
        if (activeResolveRequestIdRef.current !== requestId) {
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        setResolveWarnings([message]);
        pushToast({
          kind: "error",
          title: "Replay okunamadı",
          detail: message
        });
      } finally {
        if (activeResolveTimerRef.current !== null) {
          window.clearTimeout(activeResolveTimerRef.current);
          activeResolveTimerRef.current = null;
        }
        if (activeResolveRequestIdRef.current === requestId) {
          activeResolveRequestIdRef.current = null;
          setResolvingReplay(false);
        }
      }
    },
    [context.custom.message, ppRulesetMode, profileQuery, pushToast]
  );

  const handleChangeRulesetMode = useCallback(
    (nextMode: PpRulesetMode): void => {
      setPpRulesetMode(nextMode);
      setContext((prev) => ({
        ...prev,
        score: {
          ...prev.score,
          ppRulesetMode: nextMode,
          ruleset: nextMode === "auto" ? prev.score.ruleset : nextMode
        }
      }));
      if (replayPath) {
        void runResolveReplay(replayPath, oszPath, activeSkinPath, nextMode);
      }
    },
    [replayPath, oszPath, activeSkinPath, runResolveReplay]
  );

  const handleSelectReplay = useCallback(
    (path: string): void => {
      setReplayPath(path);
      void runResolveReplay(path, oszPath, activeSkinPath);
    },
    [oszPath, activeSkinPath, runResolveReplay]
  );

  const handleSelectOsz = useCallback(
    (path: string): void => {
      setOszPath(path);
      if (replayPath) {
        void runResolveReplay(replayPath, path, activeSkinPath);
      } else {
        pushToast({
          kind: "info",
          title: "Beatmap paketi eklendi",
          detail: "Replay (.osr) seçildiğinde otomatik eşleştirilecek."
        });
      }
    },
    [replayPath, activeSkinPath, runResolveReplay, pushToast]
  );

  const handleResolveProfile = useCallback(async (): Promise<void> => {
    const query = profileQuery.trim() || context.player.username.trim();
    if (!query) {
      pushToast({
        kind: "error",
        title: "Profil sorgusu boş",
        detail: "Kullanıcı adı, ID veya osu! profil URL'si girin."
      });
      return;
    }

    setResolvingProfile(true);
    try {
      const player = await window.osuStudio.osu.resolveProfile({ query });
      setContext((prev) => ({
        ...prev,
        player,
        custom: {
          ...prev.custom,
          profileOverride: query
        }
      }));
      pushToast({
        kind: "success",
        title: "Profil güncellendi",
        detail: `${player.username} (${player.countryCode}${player.globalRank ? ` · #${player.globalRank}` : ""})`
      });
    } catch (err: unknown) {
      pushToast({
        kind: "error",
        title: "Profil çekilemedi",
        detail: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setResolvingProfile(false);
    }
  }, [profileQuery, context.player.username, pushToast]);

  // Mods tag editor helpers
  const setMods = useCallback((nextMods: string[]): void => {
    const cleaned = Array.from(
      new Set(
        nextMods
          .map((m) => m.trim().toUpperCase())
          .filter((m) => m.length > 0 && m !== "NM" && m !== "NOMOD")
      )
    );
    setContext((prev) => ({
      ...prev,
      score: {
        ...prev.score,
        mods: cleaned,
        modsBitmask: computeModsBitmask(cleaned)
      }
    }));
  }, []);

  const toggleMod = useCallback(
    (mod: string): void => {
      const upper = mod.toUpperCase();
      if (context.score.mods.includes(upper)) {
        setMods(context.score.mods.filter((m) => m !== upper));
      } else {
        setMods([...context.score.mods, upper]);
      }
    },
    [context.score.mods, setMods]
  );

  const handleAddCustomMod = useCallback((): void => {
    const raw = customModInput.trim().toUpperCase();
    if (!raw) return;
    // Support comma/space separated or concatenated 2-char mods like "EZHDDT"
    const parts = raw.includes(",") || raw.includes(" ")
      ? raw.split(/[\s,]+/).filter(Boolean)
      : raw.length > 2 && raw.length % 2 === 0
        ? raw.match(/.{1,2}/g) ?? [raw]
        : [raw];
    setMods([...context.score.mods, ...parts]);
    setCustomModInput("");
  }, [customModInput, context.score.mods, setMods]);

  // Action 1: Export Thumbnail only
  const handleExportThumbnail = useCallback(async (): Promise<void> => {
    if (!thumbnailTemplate) {
      pushToast({ kind: "error", title: "Thumbnail şablonu henüz yüklenmedi" });
      return;
    }

    const slug = buildExportSlug(context);
    const savePath = await window.osuStudio.dialog.saveFile({
      title: "Thumbnail Kaydet",
      defaultPath: `${slug}_thumbnail.png`,
      filters: [
        { name: "PNG Görseli", extensions: ["png"] },
        { name: "WebP Görseli", extensions: ["webp"] },
        { name: "JPEG Görseli", extensions: ["jpg", "jpeg"] }
      ]
    });
    if (!savePath) return;

    setExportingThumb(true);
    try {
      const format = inferExportFormat(savePath);
      const result = await window.osuStudio.composer.exportImage({
        template: thumbnailTemplate,
        context,
        outputPath: savePath,
        format
      });
      pushToast({
        kind: "success",
        title: "Thumbnail üretildi",
        detail: `${result.width}×${result.height} · ${formatBytes(result.bytes)} · ${result.filePath}`,
        actionLabel: "Klasörü Aç",
        onAction: () => {
          const dir = result.filePath.replace(/[\\/][^\\/]+$/, "");
          void window.osuStudio.jobs.openOutputDir(dir || result.filePath);
        }
      });
    } catch (err: unknown) {
      pushToast({
        kind: "error",
        title: "Thumbnail dışa aktarılamadı",
        detail: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setExportingThumb(false);
    }
  }, [thumbnailTemplate, context, pushToast]);

  // Action 2: Export HUD PNG only (transparent)
  const handleExportHudPng = useCallback(async (): Promise<void> => {
    if (!hudTemplate) {
      pushToast({ kind: "error", title: "HUD şablonu henüz yüklenmedi" });
      return;
    }

    const slug = buildExportSlug(context);
    const savePath = await window.osuStudio.dialog.saveFile({
      title: "Şeffaf HUD PNG Kaydet",
      defaultPath: `${slug}_hud.png`,
      filters: [{ name: "Şeffaf PNG", extensions: ["png"] }]
    });
    if (!savePath) return;

    setExportingHud(true);
    try {
      const result = await window.osuStudio.composer.exportImage({
        template: hudTemplate,
        context,
        outputPath: savePath,
        format: "png"
      });
      pushToast({
        kind: "success",
        title: "HUD PNG üretildi",
        detail: `${result.width}×${result.height} · ${formatBytes(result.bytes)} · ${result.filePath}`
      });
    } catch (err: unknown) {
      pushToast({
        kind: "error",
        title: "HUD PNG dışa aktarılamadı",
        detail: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setExportingHud(false);
    }
  }, [hudTemplate, context, pushToast]);

  // Action 3: Full Video + Thumbnail Render
  const handleEnqueueFullRender = useCallback(async (): Promise<void> => {
    if (!replayPath) {
      pushToast({
        kind: "error",
        title: "Replay dosyası gerekli",
        detail: "Tam video renderı için önce bir .osr dosyası seçin."
      });
      return;
    }

    setEnqueuingJob(true);
    try {
      const job = await window.osuStudio.jobs.enqueue({
        replayPath,
        oszPath,
        osuFilePath: extractedOsuPath,
        skinPath: activeSkinPath,
        customMessage: context.custom.message,
        profileOverride: profileQuery.trim() || null,
        ppRulesetMode,
        contextOverride: context,
        hudTemplateId,
        thumbnailTemplateId,
        timing,
        danserOverrides,
        ...(playerCard ? { playerCard } : {})
      });

      pushToast({
        kind: "success",
        title: "Render kuyruğa eklendi",
        detail: `İş #${job.jobId.slice(0, 8)} — ${job.playerName} · ${job.beatmapTitle}`,
        actionLabel: onNavigateToQueue ? "Kuyruğa Git" : undefined,
        onAction: onNavigateToQueue
      });
    } catch (err: unknown) {
      pushToast({
        kind: "error",
        title: "Render kuyruğa eklenemedi",
        detail: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setEnqueuingJob(false);
    }
  }, [
    replayPath,
    oszPath,
    extractedOsuPath,
    activeSkinPath,
    context,
    profileQuery,
    ppRulesetMode,
    hudTemplateId,
    thumbnailTemplateId,
    timing,
    danserOverrides,
    playerCard,
    pushToast,
    onNavigateToQueue
  ]);

  return (
    <div className="relative flex flex-col gap-4 p-5 lg:p-6 pb-8 text-slate-100">
      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div className="fixed right-5 bottom-5 z-50 flex w-[380px] max-w-[calc(100vw-2.5rem)] flex-col gap-2">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={[
                "flex items-start gap-2.5 rounded-xl border px-3.5 py-3 shadow-2xl backdrop-blur",
                toast.kind === "success"
                  ? "border-emerald-500/40 bg-[#0D1A18]/95 text-emerald-100"
                  : toast.kind === "error"
                    ? "border-rose-500/40 bg-[#1F0F16]/95 text-rose-100"
                    : "border-sky-500/40 bg-[#0F1724]/95 text-sky-100"
              ].join(" ")}
            >
              {toast.kind === "success" ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              ) : toast.kind === "error" ? (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              ) : (
                <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
              )}
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold">{toast.title}</div>
                {toast.detail && (
                  <div className="mt-0.5 break-all text-[11px] opacity-80">{toast.detail}</div>
                )}
                {toast.actionLabel && toast.onAction && (
                  <button
                    type="button"
                    onClick={() => {
                      toast.onAction?.();
                      dismissToast(toast.id);
                    }}
                    className="mt-2 inline-flex items-center gap-1 rounded-md bg-white/10 px-2 py-1 text-[11px] font-medium text-white hover:bg-white/20"
                  >
                    {toast.actionLabel}
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                className="text-slate-400 hover:text-white"
                aria-label="Bildirimi kapat"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Top Row: 3 Dropzones */}
      <section className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <DropZoneCard
          title="Replay Dosyası"
          extensionLabel=".osr"
          required
          filePath={replayPath}
          acceptExtensions={[".osr"]}
          dialogTitle="osu! Replay (.osr) Seç"
          dialogFilters={[{ name: "osu! Replay", extensions: ["osr"] }]}
          icon={<Disc className="h-4 w-4" />}
          placeholder=".osr dosyasını sürükleyin veya seçin"
          busy={resolvingReplay}
          onSelect={handleSelectReplay}
          onClear={() => {
            setReplayPath(null);
            setExtractedOsuPath(null);
            setResolveWarnings([]);
          }}
          footer={
            <div className="flex items-center justify-between gap-2 text-[11px]">
              {resolvingReplay ? (
                <>
                  <span className="inline-flex min-w-0 items-center gap-1.5 text-[#FF66AA]">
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                    <span className="truncate">{resolveStageMessage}</span>
                  </span>
                  <button
                    type="button"
                    onClick={handleCancelResolve}
                    className="shrink-0 rounded-md border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-300 transition-colors hover:bg-rose-500/20"
                  >
                    İptal Et
                  </button>
                </>
              ) : replayPath ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-400">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Veriler form alanlarına aktarıldı
                </span>
              ) : (
                <span className="text-slate-500">
                  Önizleme için örnek skor yüklü — .osr bırakınca otomatik dolar
                </span>
              )}
              {replayPath && !resolvingReplay && (
                <button
                  type="button"
                  onClick={() => void runResolveReplay(replayPath, oszPath, activeSkinPath)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-[#FF66AA]"
                >
                  <RefreshCw className="h-3 w-3" />
                  Yeniden Oku
                </button>
              )}
            </div>
          }
        />

        <DropZoneCard
          title="Skin Paketi"
          extensionLabel=".osk"
          filePath={oskFilePath}
          acceptExtensions={[".osk", ".zip"]}
          dialogTitle="osu! Skin (.osk) Seç"
          dialogFilters={[{ name: "osu! Skin Paketi", extensions: ["osk", "zip"] }]}
          icon={<Palette className="h-4 w-4" />}
          placeholder=".osk sürükleyin veya alttan kurulu skin seçin"
          onSelect={(path) => {
            setOskFilePath(path);
            setSelectedSkinName("");
          }}
          onClear={() => setOskFilePath(null)}
          footer={
            <div className="flex items-center gap-2">
              <select
                value={selectedSkinName}
                onChange={(e) => {
                  setSelectedSkinName(e.target.value);
                  if (e.target.value) setOskFilePath(null);
                }}
                aria-label="Mevcut Skin Seç"
                className="h-7 flex-1 rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2 text-xs text-slate-200 focus:border-[#FF66AA] focus:outline-none"
              >
                <option value="">
                  {oskFilePath ? "Özel .osk aktif" : "Varsayılan (Render.json skini)"}
                </option>
                {availableSkins.map((skin) => (
                  <option key={skin} value={skin}>
                    {skin}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void loadSkins()}
                disabled={loadingSkins}
                title="Skin listesini yenile"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#1F2937] bg-[#0B0E14] text-slate-400 transition-colors hover:border-[#374151] hover:text-white disabled:opacity-50"
              >
                <RefreshCw className={loadingSkins ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
              </button>
            </div>
          }
        />

        <DropZoneCard
          title="Beatmap Paketi"
          extensionLabel=".osz"
          filePath={oszPath}
          acceptExtensions={[".osz"]}
          dialogTitle="osu! Beatmap (.osz) Seç"
          dialogFilters={[{ name: "osu! Beatmap Paketi", extensions: ["osz"] }]}
          icon={<FileAudio className="h-4 w-4" />}
          placeholder="Songs klasöründe yoksa .osz sürükleyin"
          busy={resolvingReplay}
          onSelect={handleSelectOsz}
          onClear={() => {
            setOszPath(null);
            setExtractedOsuPath(null);
          }}
          footer={
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span className="truncate">
                {extractedOsuPath
                  ? `Eşleşen .osu hazır`
                  : "Opsiyonel — Songs veya mirror üzerinden otomatik aranır"}
              </span>
            </div>
          }
        />
      </section>

      {/* Resolve Warnings Banner */}
      {resolveWarnings.length > 0 && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/35 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div className="flex-1 space-y-0.5">
            <div className="font-semibold text-amber-300">Çözümleme Uyarıları</div>
            {resolveWarnings.map((warn, i) => (
              <div key={i} className="text-[11px] text-amber-200/90">
                • {warn}
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setResolveWarnings([])}
            className="text-amber-400 hover:text-amber-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Side-by-side Live Previews */}
      <LivePreviewPanel
        context={context}
        hudTemplates={hudTemplates}
        thumbnailTemplates={thumbnailTemplates}
        hudTemplateId={hudTemplateId}
        thumbnailTemplateId={thumbnailTemplateId}
        hudTemplate={hudTemplate}
        thumbnailTemplate={thumbnailTemplate}
        onSelectHudTemplate={setHudTemplateId}
        onSelectThumbnailTemplate={setThumbnailTemplateId}
        onNavigateToStudio={onNavigateToStudio}
      />

      {/* Editable Metadata & Timing Grid */}
      <section className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Left 7 columns: Player, Beatmap, Score */}
        <div className="flex flex-col gap-4 xl:col-span-7">
          {/* Player Card */}
          <div className="rounded-xl border border-[#1F2937] bg-[#121722] p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <User className="h-4 w-4 text-[#FF66AA]" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                  Oyuncu Bilgileri
                </h3>
              </div>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                {context.player.userId ? `ID #${context.player.userId}` : "Yerel / Manuel"}
              </span>
            </div>

            {/* Profile Override Lookup */}
            <div className="mb-3 flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={profileQuery}
                  onChange={(e) => setProfileQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleResolveProfile();
                    }
                  }}
                  placeholder="Profil override: osu.ppy.sh/users/..., nick veya ID"
                  className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-[#FF66AA] focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => void handleResolveProfile()}
                disabled={resolvingProfile}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[#FF66AA]/50 bg-[#FF66AA]/15 px-3 text-xs font-semibold text-[#FF8CC0] transition-colors hover:bg-[#FF66AA]/25 hover:text-white disabled:opacity-50"
              >
                {resolvingProfile ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                Profili Çek
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-slate-400">
                  Kullanıcı Adı
                </label>
                <input
                  type="text"
                  value={context.player.username}
                  onChange={(e) =>
                    setContext((prev) => ({
                      ...prev,
                      player: { ...prev.player, username: e.target.value || "Player" }
                    }))
                  }
                  className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 text-xs text-slate-100 focus:border-[#FF66AA] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-400">
                  Ülke Kodu
                </label>
                <input
                  type="text"
                  maxLength={2}
                  value={context.player.countryCode}
                  onChange={(e) => {
                    const clean = e.target.value.replace(/[^a-zA-Z]/g, "").toUpperCase().slice(0, 2);
                    setContext((prev) => ({
                      ...prev,
                      player: { ...prev.player, countryCode: clean || "XX" }
                    }));
                  }}
                  className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 font-mono text-xs uppercase text-slate-100 focus:border-[#FF66AA] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-400">
                  Global Sıra (#)
                </label>
                <input
                  type="number"
                  min={1}
                  value={context.player.globalRank ?? ""}
                  placeholder="—"
                  onChange={(e) =>
                    setContext((prev) => ({
                      ...prev,
                      player: {
                        ...prev.player,
                        globalRank: parseNullablePositiveInt(e.target.value)
                      }
                    }))
                  }
                  className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 font-mono text-xs text-slate-100 tabular-nums focus:border-[#FF66AA] focus:outline-none"
                />
              </div>

              <div className="col-span-2 sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-slate-400">
                  Ülke Sırası (#)
                </label>
                <input
                  type="number"
                  min={1}
                  value={context.player.countryRank ?? ""}
                  placeholder="—"
                  onChange={(e) =>
                    setContext((prev) => ({
                      ...prev,
                      player: {
                        ...prev.player,
                        countryRank: parseNullablePositiveInt(e.target.value)
                      }
                    }))
                  }
                  className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 font-mono text-xs text-slate-100 tabular-nums focus:border-[#FF66AA] focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Beatmap & Score Card */}
          <div className="rounded-xl border border-[#1F2937] bg-[#121722] p-4 space-y-4">
            {/* Beatmap */}
            <div>
              <div className="mb-3 flex items-center gap-2">
                <Music2 className="h-4 w-4 text-[#FF66AA]" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                  Beatmap
                </h3>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                <div className="sm:col-span-4">
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">
                    Sanatçı
                  </label>
                  <input
                    type="text"
                    value={context.beatmap.artist}
                    onChange={(e) =>
                      setContext((prev) => ({
                        ...prev,
                        beatmap: { ...prev.beatmap, artist: e.target.value }
                      }))
                    }
                    className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 text-xs text-slate-100 focus:border-[#FF66AA] focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-4">
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">
                    Parça Adı
                  </label>
                  <input
                    type="text"
                    value={context.beatmap.title}
                    onChange={(e) =>
                      setContext((prev) => ({
                        ...prev,
                        beatmap: { ...prev.beatmap, title: e.target.value }
                      }))
                    }
                    className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 text-xs text-slate-100 focus:border-[#FF66AA] focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">
                    Zorluk
                  </label>
                  <input
                    type="text"
                    value={context.beatmap.version}
                    onChange={(e) =>
                      setContext((prev) => ({
                        ...prev,
                        beatmap: { ...prev.beatmap, version: e.target.value }
                      }))
                    }
                    className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 text-xs text-slate-100 focus:border-[#FF66AA] focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11px] font-medium text-amber-300">
                    Modlu SR ★
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min={0}
                    value={context.beatmap.starRating}
                    onChange={(e) =>
                      setContext((prev) => ({
                        ...prev,
                        beatmap: {
                          ...prev.beatmap,
                          starRating: roundTo(parseNonNegativeNumber(e.target.value, 0), 2)
                        }
                      }))
                    }
                    className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 font-mono text-xs text-amber-300 tabular-nums focus:border-[#FF66AA] focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="border-t border-[#1F2937]" />

            {/* Score */}
            <div>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Award className="h-4 w-4 text-[#FF66AA]" />
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                    Skor & Modlar
                  </h3>
                  <span
                    className="rounded-md border border-[#FF66AA]/30 bg-[#FF66AA]/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#FF99C8]"
                    title="Yerel Temmuz 2026 PP Rework motoru"
                  >
                    {context.score.ppEngine ?? "rosu-pp-202607"} ·{" "}
                    {(context.score.ruleset ?? "stable") === "lazer" ? "Lazer" : "Stable"}
                  </span>
                  {context.score.apiScorePp !== null && context.score.apiScorePp !== undefined && (
                    <span
                      className="rounded-md border border-sky-400/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-300"
                      title="Resmi osu! API v2 skor PP değeri (birincil değer yerel rosu-pp-202607 hesabıdır)"
                    >
                      API Skoru: {Math.round(context.score.apiScorePp)}pp
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-medium text-slate-400">Ruleset:</span>
                  <div
                    className="inline-flex rounded-lg border border-[#1F2937] bg-[#0B0E14] p-0.5"
                    role="group"
                    aria-label="PP Ruleset Modu"
                  >
                    {(
                      [
                        { id: "auto", label: "Auto" },
                        { id: "stable", label: "Stable" },
                        { id: "lazer", label: "Lazer" }
                      ] as const
                    ).map((opt) => {
                      const active = ppRulesetMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => handleChangeRulesetMode(opt.id)}
                          disabled={resolvingReplay}
                          className={[
                            "rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors",
                            active
                              ? "bg-[#FF66AA] text-white"
                              : "text-slate-400 hover:text-slate-100"
                          ].join(" ")}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">PP</label>
                  <input
                    type="number"
                    step="1"
                    min={0}
                    value={context.score.pp}
                    onChange={(e) =>
                      setContext((prev) => ({
                        ...prev,
                        score: {
                          ...prev.score,
                          pp: roundTo(parseNonNegativeNumber(e.target.value, 0), 1)
                        }
                      }))
                    }
                    className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 font-mono text-xs text-[#FF8CC0] tabular-nums focus:border-[#FF66AA] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">
                    Accuracy (%)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min={0}
                    max={100}
                    value={context.score.accuracy}
                    onChange={(e) =>
                      setContext((prev) => ({
                        ...prev,
                        score: {
                          ...prev.score,
                          accuracy: Math.min(100, roundTo(parseNonNegativeNumber(e.target.value, 0), 2))
                        }
                      }))
                    }
                    className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 font-mono text-xs text-emerald-300 tabular-nums focus:border-[#FF66AA] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">
                    Max Combo
                  </label>
                  <input
                    type="number"
                    step="1"
                    min={0}
                    value={context.score.maxCombo}
                    onChange={(e) =>
                      setContext((prev) => ({
                        ...prev,
                        score: {
                          ...prev.score,
                          maxCombo: Math.round(clampMin(Number.parseInt(e.target.value, 10) || 0, 0))
                        }
                      }))
                    }
                    className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 font-mono text-xs text-sky-300 tabular-nums focus:border-[#FF66AA] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">
                    Grade
                  </label>
                  <select
                    value={context.score.grade}
                    onChange={(e) =>
                      setContext((prev) => ({
                        ...prev,
                        score: { ...prev.score, grade: e.target.value as OsuGrade }
                      }))
                    }
                    className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 font-mono text-xs font-semibold text-slate-100 focus:border-[#FF66AA] focus:outline-none"
                  >
                    {OSU_GRADES.map((grade) => (
                      <option key={grade} value={grade}>
                        {grade}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Mods Tag Editor */}
              <div className="mt-3">
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-[11px] font-medium text-slate-400">
                    Aktif Modlar
                  </label>
                  {context.score.mods.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setMods([])}
                      className="text-[11px] text-slate-500 hover:text-rose-400"
                    >
                      NoMod Yap
                    </button>
                  )}
                </div>

                {/* Selected mod tags + custom input */}
                <div className="mb-2 flex flex-wrap items-center gap-1.5 rounded-lg border border-[#1F2937] bg-[#0B0E14] p-2">
                  {context.score.mods.length === 0 ? (
                    <span className="px-1 text-[11px] text-slate-500">NoMod (mod seçilmedi)</span>
                  ) : (
                    context.score.mods.map((mod) => (
                      <span
                        key={mod}
                        className="inline-flex items-center gap-1 rounded-md border border-[#FF66AA]/40 bg-[#FF66AA]/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#FF99C8]"
                      >
                        {mod}
                        <button
                          type="button"
                          onClick={() => toggleMod(mod)}
                          aria-label={`${mod} modunu kaldır`}
                          className="text-[#FF99C8]/70 hover:text-white"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))
                  )}

                  <input
                    type="text"
                    value={customModInput}
                    onChange={(e) => setCustomModInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === ",") {
                        e.preventDefault();
                        handleAddCustomMod();
                      }
                    }}
                    placeholder="+ Mod ekle (örn. EZHDDT)"
                    className="ml-auto min-w-[140px] flex-1 bg-transparent px-1.5 py-0.5 font-mono text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none"
                  />
                </div>

                {/* Quick toggle buttons */}
                <div className="flex flex-wrap gap-1">
                  {COMMON_MODS.map((mod) => {
                    const active = context.score.mods.includes(mod);
                    return (
                      <button
                        key={mod}
                        type="button"
                        onClick={() => toggleMod(mod)}
                        className={[
                          "rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium transition-colors",
                          active
                            ? "border-[#FF66AA] bg-[#FF66AA] text-[#0B0E14]"
                            : "border-[#1F2937] bg-[#0B0E14] text-slate-400 hover:border-[#374151] hover:text-slate-200"
                        ].join(" ")}
                      >
                        {mod}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Right 5 columns: Thumbnail Message + Timing Fine-Tuning + Actions */}
        <div className="flex flex-col gap-4 xl:col-span-5">
          {/* Thumbnail Center Message */}
          <div className="rounded-xl border border-[#1F2937] bg-[#121722] p-4">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MessageSquare className="h-4 w-4 text-[#FF66AA]" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                  Thumbnail Orta Mesaj
                </h3>
              </div>
              {context.custom.message.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setContext((prev) => ({
                      ...prev,
                      custom: { ...prev.custom, message: "" }
                    }))
                  }
                  className="text-[11px] text-slate-400 hover:text-rose-400"
                >
                  Temizle
                </button>
              )}
            </div>

            <input
              type="text"
              value={context.custom.message}
              onChange={(e) =>
                setContext((prev) => ({
                  ...prev,
                  custom: { ...prev.custom, message: e.target.value }
                }))
              }
              placeholder="EZHDDT TOPPLAY?"
              className="h-9 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-3 text-sm font-medium text-white placeholder:text-slate-600 focus:border-[#FF66AA] focus:outline-none"
            />
            <p className="mt-1.5 text-[11px] text-slate-500">
              Boş bırakıldığında otomatik gizlenir
            </p>
          </div>

          {/* Timing Fine-Tuning */}
          <div className="rounded-xl border border-[#1F2937] bg-[#121722] p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-[#FF66AA]" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                  HUD Zamanlama İnce Ayarı
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setTiming({ ...DEFAULT_TIMING })}
                className="text-[11px] text-slate-500 hover:text-slate-200"
              >
                Varsayılana Sıfırla
              </button>
            </div>

            {/* showResultsScreen toggle */}
            <div className="mb-3 flex items-center justify-between rounded-lg border border-[#1F2937] bg-[#0B0E14] px-3 py-2">
              <div>
                <div className="text-xs font-medium text-slate-200">
                  Sonuç Ekranında HUD Gizle
                </div>
                <div className="text-[11px] text-slate-500">
                  Açıkken video bitiminden önce HUD yumuşakça söner
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={timing.showResultsScreen}
                onClick={() =>
                  setTiming((prev) => ({ ...prev, showResultsScreen: !prev.showResultsScreen }))
                }
                className={[
                  "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors",
                  timing.showResultsScreen ? "bg-[#FF66AA]" : "bg-[#1F2937]"
                ].join(" ")}
              >
                <span
                  className={[
                    "inline-block h-4 w-4 transform rounded-full bg-white transition-transform",
                    timing.showResultsScreen ? "translate-x-6" : "translate-x-1"
                  ].join(" ")}
                />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <TimingStepper
                label="Fade-In Başlangıç"
                hint="LeadInHold"
                value={timing.fadeInStart}
                step={0.1}
                min={0}
                max={30}
                onChange={(v) => setTiming((prev) => ({ ...prev, fadeInStart: v }))}
              />

              <TimingStepper
                label="Bitişten Önce Sönme"
                hint="±0.1s hassasiyet"
                value={timing.resultsBeforeEndOffset}
                step={0.1}
                min={0}
                max={60}
                disabled={!timing.showResultsScreen}
                onChange={(v) => setTiming((prev) => ({ ...prev, resultsBeforeEndOffset: v }))}
              />

              <TimingStepper
                label="Fade-In Süresi"
                value={timing.fadeInDuration}
                step={0.05}
                min={0}
                max={5}
                onChange={(v) => setTiming((prev) => ({ ...prev, fadeInDuration: v }))}
              />

              <TimingStepper
                label="Fade-Out Süresi"
                value={timing.fadeOutDuration}
                step={0.05}
                min={0}
                max={5}
                disabled={!timing.showResultsScreen}
                onChange={(v) => setTiming((prev) => ({ ...prev, fadeOutDuration: v }))}
              />
            </div>
          </div>

          {/* 3 One-Click Action Buttons */}
          <div className="rounded-xl border border-[#1F2937] bg-[#121722] p-4">
            <div className="mb-3 flex items-center gap-2">
              <Sliders className="h-4 w-4 text-[#FF66AA]" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                Tek Tık Üretim
              </h3>
            </div>

            <div className="flex flex-col gap-2.5">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => void handleExportThumbnail()}
                  disabled={exportingThumb || !thumbnailTemplate}
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-[#1F2937] bg-[#0B0E14] px-3 text-xs font-semibold text-slate-100 transition-colors hover:border-[#FF66AA]/50 hover:bg-[#171D2B] disabled:opacity-50"
                >
                  {exportingThumb ? (
                    <Loader2 className="h-4 w-4 animate-spin text-[#FF66AA]" />
                  ) : (
                    <ImageIcon className="h-4 w-4 text-[#FF66AA]" />
                  )}
                  Sadece Thumbnail Üret
                </button>

                <button
                  type="button"
                  onClick={() => void handleExportHudPng()}
                  disabled={exportingHud || !hudTemplate}
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-[#1F2937] bg-[#0B0E14] px-3 text-xs font-semibold text-slate-100 transition-colors hover:border-[#FF66AA]/50 hover:bg-[#171D2B] disabled:opacity-50"
                >
                  {exportingHud ? (
                    <Loader2 className="h-4 w-4 animate-spin text-[#FF66AA]" />
                  ) : (
                    <Layers className="h-4 w-4 text-[#FF66AA]" />
                  )}
                  Sadece HUD PNG Üret
                </button>
                <button
                  type="button"
                  onClick={() => setDanserModalOpen(true)}
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-[#1F2937] bg-[#0B0E14] px-3 text-xs font-semibold text-slate-100 transition-colors hover:border-[#FF66AA]/50 hover:bg-[#171D2B] sm:col-span-2"
                >
                  <Sliders className="h-4 w-4 text-[#FF66AA]" />
                  <span>Danser Ayarları (Tekli)</span>
                  {countOverrideLeaves(danserOverrides) > 0 && (
                    <span className="rounded-full bg-[#FF66AA]/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#FF66AA]">
                      {countOverrideLeaves(danserOverrides)}
                    </span>
                  )}
                </button>
              </div>

              <PlayerCardPanel hasCardData={Boolean(context.player.card)} onChange={setPlayerCard} />

              <div
                title={
                  replayPath
                    ? "Danser Pass 1 + HUD/Thumbnail + NVENC Pass 2 tam üretim kuyruğa eklenir"
                    : "Tam video renderı için önce bir .osr replay dosyası seçin"
                }
              >
                <button
                  type="button"
                  onClick={() => void handleEnqueueFullRender()}
                  disabled={!replayPath || enqueuingJob || resolvingReplay}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#FF66AA] px-4 text-sm font-bold text-[#0B0E14] transition-colors hover:bg-[#FF7AB5] disabled:cursor-not-allowed disabled:bg-[#2A2F3D] disabled:text-slate-500"
                >
                  {enqueuingJob ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : replayPath ? (
                    <Play className="h-4 w-4 fill-current" />
                  ) : (
                    <Film className="h-4 w-4" />
                  )}
                  Tam Video + Thumbnail Renderla
                </button>
              </div>

              {!replayPath && (
                <p className="text-center text-[11px] text-slate-500">
                  Tam video renderını etkinleştirmek için yukarıdan bir <span className="font-mono text-slate-400">.osr</span> dosyası bırakın.
                </p>
              )}
            </div>
          </div>
        </div>
      </section>

      <DanserSettingsModal
        open={danserModalOpen}
        profileKey="solo"
        profileLabel="Tekli Render (Dashboard)"
        onClose={() => setDanserModalOpen(false)}
        onSaved={(next) => setDanserOverrides(next)}
      />
    </div>
  );
}
