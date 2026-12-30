import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  AlertTriangle,
  Download,
  FileAudio,
  Film,
  Image as ImageIcon,
  Info,
  Layers,
  Loader2,
  Minus,
  Palette,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sliders,
  X
} from "lucide-react";
import type { OsuGrade, PpRulesetMode, RenderContext, Template } from "@osu-render/contracts";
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
import { AvatarPicker } from "../avatar/AvatarPicker";
import { withManualAvatar } from "../avatar/avatar-helpers";
import { DropZoneCard } from "./DropZoneCard";
import { LivePreviewPanel } from "./LivePreviewPanel";
import { DanserSettingsModal } from "../danser/DanserSettingsModal";
import { danserDefaults } from "../danser/danser-defaults";
import { LeaderboardControl } from "../danser/LeaderboardControl";
import { applyLeaderboardMode, readLeaderboardMode } from "../danser/leaderboard";
import { SkipIntroControl } from "../danser/SkipIntroControl";
import { applySkipIntro, readSkipIntro } from "../danser/skip-intro";
import { countOverrideLeaves } from "../danser/danser-helpers";
import {
  CursorSizeControl,
  applyCursorScale,
  formatGameModeBadge,
  readCursorScale
} from "../danser/CursorSizeControl";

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
    <div className={disabled ? "opacity-45" : undefined}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <label className="text-[11px] font-medium text-[#A6A199]">{label}</label>
        {hint && <span className="font-mono text-[10px] text-[#6F6B64]">{hint}</span>}
      </div>
      <div className="flex items-center overflow-hidden rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619]">
        <button
          type="button"
          disabled={disabled}
          onClick={() => applyValue(value - step)}
          aria-label={`${label} azalt`}
          className="flex h-8 w-8 shrink-0 items-center justify-center border-r border-[rgba(233,228,218,0.08)] text-[#A6A199] transition-colors duration-150 hover:bg-[#23292E] hover:text-[#E9E4DA] disabled:pointer-events-none"
        >
          <Minus className="h-3.5 w-3.5" strokeWidth={1.5} />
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
          className="h-8 w-full bg-transparent px-2 text-center font-mono text-xs tabular-nums text-[#E9E4DA] focus:outline-none"
        />
        <span className="select-none pr-2 font-mono text-[10px] text-[#6F6B64]">sn</span>
        <button
          type="button"
          disabled={disabled}
          onClick={() => applyValue(value + step)}
          aria-label={`${label} artır`}
          className="flex h-8 w-8 shrink-0 items-center justify-center border-l border-[rgba(233,228,218,0.08)] text-[#A6A199] transition-colors duration-150 hover:bg-[#23292E] hover:text-[#E9E4DA] disabled:pointer-events-none"
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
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
  const [resolvedContext, setContext] = useState<RenderContext>(() => createInitialRenderContext());
  // Kept apart from the context so re-resolving the replay or profile does not discard it.
  const [manualAvatarPath, setManualAvatarPath] = useState<string | null>(null);
  const context = useMemo(
    () => withManualAvatar(resolvedContext, manualAvatarPath),
    [resolvedContext, manualAvatarPath]
  );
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
  const persistSoloProfile = useCallback((solo: Record<string, unknown>) => {
    setDanserOverrides(solo);
    void window.osuStudio.settings
      .get()
      .then((s) =>
        window.osuStudio.settings.save({ ...s, danserProfiles: { versus: {}, ...s.danserProfiles, solo } })
      )
      .catch(() => {});
  }, []);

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
      let timer: number | undefined;
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = window.setTimeout(() => {
          if (activeResolveRequestIdRef.current === requestId) {
            void window.osuStudio.osu.cancelResolve?.(requestId).catch(() => {});
            reject(new Error("Replay çözümleme zaman aşımına uğradı (50 sn)."));
          }
        }, 50_000);
        activeResolveTimerRef.current = timer;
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
        if (timer !== undefined) {
          window.clearTimeout(timer);
        }
        if (activeResolveTimerRef.current === timer) {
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
      // Another replay may belong to another player, so do not carry the picture over.
      if (replayPath && replayPath !== path) setManualAvatarPath(null);
      setReplayPath(path);
      void runResolveReplay(path, oszPath, activeSkinPath);
    },
    [replayPath, oszPath, activeSkinPath, runResolveReplay]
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
      const { player, warnings } = await window.osuStudio.osu.resolveProfile({
        query,
        gameMode: context.score.gameMode
      });
      setContext((prev) => ({
        ...prev,
        player,
        custom: {
          ...prev.custom,
          profileOverride: query
        }
      }));
      setResolveWarnings(warnings);
      if (warnings.length > 0) {
        // Profil çekilemedi, yedek bilgiyle devam ediliyor: "güncellendi" demek yanıltıcı olur.
        pushToast({
          kind: "error",
          title: "Profil alınamadı",
          detail: warnings.join(" ")
        });
      } else {
        pushToast({
          kind: "success",
          title: "Profil güncellendi",
          detail: `${player.username} (${player.countryCode}${player.globalRank ? ` · #${player.globalRank}` : ""})`
        });
      }
    } catch (err: unknown) {
      pushToast({
        kind: "error",
        title: "Profil çekilemedi",
        detail: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setResolvingProfile(false);
    }
  }, [profileQuery, context.player.username, context.score.gameMode, pushToast]);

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
        danserOverrides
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
    pushToast,
    onNavigateToQueue
  ]);

  return (
    <div className="relative flex min-h-full flex-col bg-[#141619] text-[#E9E4DA]">
      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div className="fixed right-5 bottom-5 z-50 flex w-[360px] max-w-[calc(100vw-2.5rem)] flex-col gap-2">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className="flex items-start gap-2.5 rounded-xl border border-[rgba(233,228,218,0.12)] bg-[#1B1F23] px-3.5 py-3 shadow-2xl"
            >
              {toast.kind === "success" ? (
                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#4CC38A]" />
              ) : toast.kind === "error" ? (
                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#E5484D]" />
              ) : (
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#A6A199]" strokeWidth={1.5} />
              )}
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium text-[#E9E4DA]">{toast.title}</div>
                {toast.detail && (
                  <div className="mt-0.5 break-all font-mono text-[11px] text-[#A6A199]">{toast.detail}</div>
                )}
                {toast.actionLabel && toast.onAction && (
                  <button
                    type="button"
                    onClick={() => {
                      toast.onAction?.();
                      dismissToast(toast.id);
                    }}
                    className="studio-btn-secondary mt-2 h-7 px-2.5 text-[11px]"
                  >
                    {toast.actionLabel}
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                className="text-[#6F6B64] hover:text-[#E9E4DA]"
                aria-label="Bildirimi kapat"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.5} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Top Action Bar */}
      <header className="sticky top-0 z-20 flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[rgba(233,228,218,0.08)] bg-[#141619]/95 px-6 py-2.5 backdrop-blur-sm">
        <div className="flex min-w-0 items-center gap-4">
          <h1 className="text-[15px] font-semibold text-[#E9E4DA]">Tekli render</h1>
          <div className="hidden items-center gap-2 font-mono text-[11px] tabular-nums text-[#A6A199] sm:flex">
            <span className="rounded border border-[rgba(233,228,218,0.12)] bg-[#1B1F23] px-1.5 py-0.5 text-[10px] font-medium text-[#E9E4DA]">
              {formatGameModeBadge(context.score.gameMode).label}
            </span>
            <span className="text-[#E9E4DA]">{Math.round(context.score.pp)}pp</span>
            <span className="text-[#6F6B64]">·</span>
            <span>{context.beatmap.starRating.toFixed(2)}★</span>
            <span className="text-[#6F6B64]">·</span>
            <span>{context.score.accuracy.toFixed(2)}%</span>
            <span className="text-[#6F6B64]">·</span>
            <span>{context.score.mods.length > 0 ? context.score.mods.join("") : "NM"}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setDanserModalOpen(true)}
            className="studio-btn-secondary h-8 px-3 text-xs"
          >
            <Sliders className="h-3.5 w-3.5 text-[#A6A199]" strokeWidth={1.5} />
            <span>Danser</span>
            {countOverrideLeaves(danserOverrides) > 0 && (
              <span className="font-mono text-[11px] tabular-nums text-[#E9E4DA]">
                {countOverrideLeaves(danserOverrides)}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleExportHudPng()}
            disabled={exportingHud || !hudTemplate}
            className="studio-btn-secondary h-8 px-3 text-xs"
          >
            {exportingHud ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Layers className="h-3.5 w-3.5 text-[#A6A199]" strokeWidth={1.5} />
            )}
            HUD PNG
          </button>

          <button
            type="button"
            onClick={() => void handleExportThumbnail()}
            disabled={exportingThumb || !thumbnailTemplate}
            className="studio-btn-secondary h-8 px-3 text-xs"
          >
            {exportingThumb ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ImageIcon className="h-3.5 w-3.5 text-[#A6A199]" strokeWidth={1.5} />
            )}
            Thumbnail
          </button>

          <button
            type="button"
            onClick={() => void handleEnqueueFullRender()}
            disabled={!replayPath || enqueuingJob || resolvingReplay}
            title={
              replayPath
                ? "Danser Pass 1 + HUD/Thumbnail + FFmpeg Pass 2 kuyruğa eklenir"
                : "Tam video renderı için önce bir .osr replay seçin"
            }
            className="studio-btn-primary h-8 px-4 text-xs"
          >
            {enqueuingJob ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : replayPath ? (
              <Play className="h-3.5 w-3.5 fill-current" />
            ) : (
              <Film className="h-3.5 w-3.5" strokeWidth={1.5} />
            )}
            Render başlat
          </button>
        </div>
      </header>

      {/* Split Broadcast Desk */}
      <div className="grid flex-1 grid-cols-1 xl:grid-cols-12">
        {/* Left column: quiet stacked input sections separated by hairlines */}
        <div className="flex flex-col divide-y divide-[rgba(233,228,218,0.08)] xl:col-span-5 xl:border-r xl:border-[rgba(233,228,218,0.08)]">
          {/* 1. Source files */}
          <section className="space-y-3 p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-[13px] font-medium text-[#E9E4DA]">Kaynak dosyalar</h2>
              {replayPath && !resolvingReplay && (
                <button
                  type="button"
                  onClick={() => void runResolveReplay(replayPath, oszPath, activeSkinPath)}
                  className="studio-btn-ghost h-6 px-2 text-[11px]"
                >
                  <RefreshCw className="h-3 w-3" strokeWidth={1.5} />
                  Yeniden oku
                </button>
              )}
            </div>

            <div className="space-y-2.5">
              <DropZoneCard
                title="Replay"
                extensionLabel=".osr"
                required
                filePath={replayPath}
                acceptExtensions={[".osr"]}
                dialogTitle="osu! Replay (.osr) Seç"
                dialogFilters={[{ name: "osu! Replay", extensions: ["osr"] }]}
                icon={<Film className="h-4 w-4" strokeWidth={1.5} />}
                placeholder=".osr sürükleyin veya seçin"
                busy={resolvingReplay}
                onSelect={handleSelectReplay}
                onClear={() => {
                  setReplayPath(null);
                  setManualAvatarPath(null);
                  setExtractedOsuPath(null);
                  setResolveWarnings([]);
                }}
                footer={
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    {resolvingReplay ? (
                      <>
                        <span className="inline-flex min-w-0 items-center gap-1.5 text-[#E9E4DA]">
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#E41B42]" />
                          <span className="truncate">{resolveStageMessage}</span>
                        </span>
                        <button
                          type="button"
                          onClick={handleCancelResolve}
                          className="shrink-0 text-[#E5484D] hover:underline"
                        >
                          İptal
                        </button>
                      </>
                    ) : replayPath ? (
                      <span className="inline-flex items-center gap-1.5 text-[#4CC38A]">
                        <span className="h-1.5 w-1.5 rounded-full bg-[#4CC38A]" />
                        Veriler aktarıldı
                      </span>
                    ) : (
                      <span className="text-[#6F6B64]">
                        Önizleme için örnek skor yüklü
                      </span>
                    )}
                  </div>
                }
              />

              <DropZoneCard
                title="Skin"
                extensionLabel=".osk"
                filePath={oskFilePath}
                acceptExtensions={[".osk", ".zip"]}
                dialogTitle="osu! Skin (.osk) Seç"
                dialogFilters={[{ name: "osu! Skin Paketi", extensions: ["osk", "zip"] }]}
                icon={<Palette className="h-4 w-4" strokeWidth={1.5} />}
                placeholder=".osk bırakın veya kurulu skin seçin"
                onSelect={(p) => {
                  setOskFilePath(p);
                  setSelectedSkinName("");
                }}
                onClear={() => setOskFilePath(null)}
                footer={
                  <div className="flex min-w-0 items-center gap-2">
                    <select
                      value={selectedSkinName}
                      onChange={(e) => {
                        setSelectedSkinName(e.target.value);
                        if (e.target.value) setOskFilePath(null);
                      }}
                      title={
                        selectedSkinName ||
                        (oskFilePath ? "Özel .osk aktif" : "Varsayılan (Render.json skini)")
                      }
                      aria-label="Mevcut skin seç"
                      className="studio-select h-7 w-full min-w-0 flex-1"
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
                      className="studio-btn-secondary h-7 w-7 shrink-0 p-0"
                    >
                      <RefreshCw className={loadingSkins ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} strokeWidth={1.5} />
                    </button>
                  </div>
                }
              />

              <DropZoneCard
                title="Beatmap"
                extensionLabel=".osz"
                filePath={oszPath}
                acceptExtensions={[".osz"]}
                dialogTitle="osu! Beatmap (.osz) Seç"
                dialogFilters={[{ name: "osu! Beatmap Paketi", extensions: ["osz"] }]}
                icon={<FileAudio className="h-4 w-4" strokeWidth={1.5} />}
                placeholder="Bulunamazsa .osz bırakın"
                busy={resolvingReplay}
                onSelect={handleSelectOsz}
                onClear={() => {
                  setOszPath(null);
                  setExtractedOsuPath(null);
                }}
                footer={
                  <span className="text-[11px] text-[#6F6B64]">
                    {extractedOsuPath
                      ? "Eşleşen .osu hazır"
                      : "Opsiyonel · Songs ve mirror'lardan otomatik aranır"}
                  </span>
                }
              />
            </div>

            {resolveWarnings.length > 0 && (
              <div className="flex items-start gap-2.5 rounded-lg border border-[#E5A93B]/30 bg-[#E5A93B]/10 px-3 py-2.5 text-xs text-[#E9E4DA]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#E5A93B]" strokeWidth={1.5} />
                <div className="flex-1 space-y-0.5">
                  <div className="font-medium text-[#E5A93B]">Çözümleme uyarıları</div>
                  {resolveWarnings.map((warn, i) => (
                    <div key={i} className="text-[11px] text-[#E9E4DA]/85">
                      {warn}
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setResolveWarnings([])}
                  className="text-[#A6A199] hover:text-[#E9E4DA]"
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>
              </div>
            )}
          </section>

          {/* 2. Player & Beatmap */}
          <section className="space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-[13px] font-medium text-[#E9E4DA]">Oyuncu ve beatmap</h2>
              <span className="font-mono text-[11px] tabular-nums text-[#6F6B64]">
                {context.player.userId ? `ID #${context.player.userId}` : "Manuel"}
              </span>
            </div>

            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6F6B64]" strokeWidth={1.5} />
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
                  placeholder="Profil URL, nick veya ID"
                  className="studio-input pl-8"
                />
              </div>
              <button
                type="button"
                onClick={() => void handleResolveProfile()}
                disabled={resolvingProfile}
                className="studio-btn-secondary h-8 shrink-0 px-3 text-xs"
              >
                {resolvingProfile ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5 text-[#A6A199]" strokeWidth={1.5} />
                )}
                Profil çek
              </button>
            </div>

            <AvatarPicker
              autoAvatarPath={resolvedContext.player.avatarPath}
              manualAvatarPath={manualAvatarPath}
              onChange={setManualAvatarPath}
            />

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="col-span-2">
                <label className="mb-1 block text-[11px] text-[#A6A199]">Kullanıcı adı</label>
                <input
                  type="text"
                  value={context.player.username}
                  onChange={(e) =>
                    setContext((prev) => ({
                      ...prev,
                      player: { ...prev.player, username: e.target.value || "Player" }
                    }))
                  }
                  className="studio-input"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[#A6A199]">Ülke</label>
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
                  className="studio-input font-mono"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[#A6A199]">Global #</label>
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
                  className="studio-input font-mono tabular-nums"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[#A6A199]">Ülke #</label>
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
                  className="studio-input font-mono tabular-nums"
                />
              </div>

              <div className="col-span-2 sm:col-span-2">
                <label className="mb-1 block text-[11px] text-[#A6A199]">Sanatçı</label>
                <input
                  type="text"
                  value={context.beatmap.artist}
                  onChange={(e) =>
                    setContext((prev) => ({
                      ...prev,
                      beatmap: { ...prev.beatmap, artist: e.target.value }
                    }))
                  }
                  className="studio-input"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[#A6A199]">Modlu SR</label>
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
                  className="studio-input font-mono tabular-nums"
                />
              </div>

              <div className="col-span-2">
                <label className="mb-1 block text-[11px] text-[#A6A199]">Parça adı</label>
                <input
                  type="text"
                  value={context.beatmap.title}
                  onChange={(e) =>
                    setContext((prev) => ({
                      ...prev,
                      beatmap: { ...prev.beatmap, title: e.target.value }
                    }))
                  }
                  className="studio-input"
                />
              </div>

              <div className="col-span-2">
                <label className="mb-1 block text-[11px] text-[#A6A199]">Zorluk</label>
                <input
                  type="text"
                  value={context.beatmap.version}
                  onChange={(e) =>
                    setContext((prev) => ({
                      ...prev,
                      beatmap: { ...prev.beatmap, version: e.target.value }
                    }))
                  }
                  className="studio-input"
                />
              </div>
            </div>
          </section>

          {/* 3. Score & Mods */}
          <section className="space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <h2 className="text-[13px] font-medium text-[#E9E4DA]">Skor ve modlar</h2>
                <span
                  className="font-mono text-[11px] text-[#6F6B64]"
                  title="Yerel Temmuz 2026 PP Rework motoru"
                >
                  {context.score.ppEngine ?? "rosu-pp-202607"} ·{" "}
                  {(context.score.ruleset ?? "stable") === "lazer" ? "Lazer" : "Stable"}
                </span>
                {context.score.apiScorePp !== null && context.score.apiScorePp !== undefined && (
                  <span
                    className="font-mono text-[11px] tabular-nums text-[#A6A199]"
                    title="Resmi osu! API v2 skor PP değeri"
                  >
                    API {Math.round(context.score.apiScorePp)}pp
                  </span>
                )}
              </div>

              <div
                className="inline-flex rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#101215] p-0.5"
                role="group"
                aria-label="PP ruleset modu"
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
                        "rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors duration-150",
                        active
                          ? "bg-[#E9E4DA] text-[#141619]"
                          : "text-[#A6A199] hover:text-[#E9E4DA]"
                      ].join(" ")}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <label className="mb-1 block text-[11px] text-[#A6A199]">PP</label>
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
                  className="studio-input font-mono font-medium tabular-nums"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[#A6A199]">Accuracy %</label>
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
                  className="studio-input font-mono tabular-nums"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[#A6A199]">Max combo</label>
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
                  className="studio-input font-mono tabular-nums"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[#A6A199]">Grade</label>
                <select
                  value={context.score.grade}
                  onChange={(e) =>
                    setContext((prev) => ({
                      ...prev,
                      score: { ...prev.score, grade: e.target.value as OsuGrade }
                    }))
                  }
                  className="studio-select w-full font-mono font-medium"
                >
                  {OSU_GRADES.map((grade) => (
                    <option key={grade} value={grade}>
                      {grade}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-[11px] text-[#A6A199]">Aktif modlar</label>
                {context.score.mods.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setMods([])}
                    className="text-[11px] text-[#6F6B64] hover:text-[#E9E4DA]"
                  >
                    NoMod yap
                  </button>
                )}
              </div>

              <div className="mb-2 flex flex-wrap items-center gap-1.5 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#101215] p-2">
                {context.score.mods.length === 0 ? (
                  <span className="px-1 text-[11px] text-[#6F6B64]">NoMod</span>
                ) : (
                  context.score.mods.map((mod) => (
                    <span
                      key={mod}
                      className="inline-flex items-center gap-1 rounded-md bg-[#23292E] px-2 py-0.5 font-mono text-[11px] font-medium text-[#E9E4DA]"
                    >
                      {mod}
                      <button
                        type="button"
                        onClick={() => toggleMod(mod)}
                        aria-label={`${mod} modunu kaldır`}
                        className="text-[#6F6B64] hover:text-[#E9E4DA]"
                      >
                        <X className="h-3 w-3" strokeWidth={1.5} />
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
                  placeholder="+ Mod ekle (EZHDDT)"
                  className="ml-auto min-w-[130px] flex-1 bg-transparent px-1.5 py-0.5 font-mono text-xs text-[#E9E4DA] placeholder:text-[#6F6B64] focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap gap-1">
                {COMMON_MODS.map((mod) => {
                  const active = context.score.mods.includes(mod);
                  return (
                    <button
                      key={mod}
                      type="button"
                      onClick={() => toggleMod(mod)}
                      className={[
                        "rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium transition-colors duration-150",
                        active
                          ? "border-[#E9E4DA] bg-[#E9E4DA] text-[#141619]"
                          : "border-[rgba(233,228,218,0.08)] bg-[#141619] text-[#A6A199] hover:border-[rgba(233,228,218,0.18)] hover:text-[#E9E4DA]"
                      ].join(" ")}
                    >
                      {mod}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {/* 4. Thumbnail Message & HUD Timing */}
          <section className="space-y-4 p-5">
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-[13px] font-medium text-[#E9E4DA]">
                  Thumbnail orta mesaj
                </label>
                {context.custom.message.trim().length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setContext((prev) => ({
                        ...prev,
                        custom: { ...prev.custom, message: "" }
                      }))
                    }
                    className="text-[11px] text-[#6F6B64] hover:text-[#E9E4DA]"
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
                className="studio-input h-9 text-[13px] font-medium"
              />
              <p className="mt-1.5 text-[11px] text-[#6F6B64]">
                Boş bırakıldığında gizlenir
              </p>
            </div>

            <div className="border-t border-[rgba(233,228,218,0.08)] pt-4">
              <CursorSizeControl
                label="İmleç boyutu (Danser)"
                value={readCursorScale(danserOverrides, danserDefaults("solo"))}
                defaultValue={readCursorScale(undefined, danserDefaults("solo"))}
                disabled={!formatGameModeBadge(context.score.gameMode).isStandard}
                disabledReason={`${formatGameModeBadge(context.score.gameMode).label} modunda otomatik ${formatGameModeBadge(context.score.gameMode).engine} kullanılır.`}
                onChange={(nextScale) => persistSoloProfile(applyCursorScale(danserOverrides, nextScale))}
              />
              <div className="mt-4">
                <LeaderboardControl
                  value={readLeaderboardMode(danserOverrides, danserDefaults("solo"))}
                  disabled={!formatGameModeBadge(context.score.gameMode).isStandard}
                  onChange={(mode) => persistSoloProfile(applyLeaderboardMode(danserOverrides, mode))}
                />
              </div>
              <div className="mt-4">
                <SkipIntroControl
                  value={readSkipIntro(danserOverrides, danserDefaults("solo"))}
                  disabled={!formatGameModeBadge(context.score.gameMode).isStandard}
                  onChange={(skip) => persistSoloProfile(applySkipIntro(danserOverrides, skip))}
                />
              </div>
            </div>

            <div className="border-t border-[rgba(233,228,218,0.08)] pt-4">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-[13px] font-medium text-[#E9E4DA]">HUD zamanlama</h2>
                <button
                  type="button"
                  onClick={() => setTiming({ ...DEFAULT_TIMING })}
                  className="text-[11px] text-[#6F6B64] hover:text-[#E9E4DA]"
                >
                  Sıfırla
                </button>
              </div>

              <div className="mb-3 flex items-center justify-between rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] px-3 py-2.5">
                <div>
                  <div className="text-xs font-medium text-[#E9E4DA]">
                    Sonuç ekranında HUD gizle
                  </div>
                  <div className="text-[11px] text-[#6F6B64]">
                    Video bitiminden önce yumuşakça söner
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
                    "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-150",
                    timing.showResultsScreen ? "bg-[#E41B42]" : "bg-[#2A3138]"
                  ].join(" ")}
                >
                  <span
                    className={[
                      "inline-block h-3.5 w-3.5 transform rounded-full bg-[#E9E4DA] transition-transform duration-150",
                      timing.showResultsScreen ? "translate-x-4.5" : "translate-x-1"
                    ].join(" ")}
                  />
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <TimingStepper
                  label="Fade-in başlangıç"
                  hint="LeadInHold"
                  value={timing.fadeInStart}
                  step={0.1}
                  min={0}
                  max={30}
                  onChange={(v) => setTiming((prev) => ({ ...prev, fadeInStart: v }))}
                />

                <TimingStepper
                  label="Bitişten önce sönme"
                  hint="±0.1 sn"
                  value={timing.resultsBeforeEndOffset}
                  step={0.1}
                  min={0}
                  max={60}
                  disabled={!timing.showResultsScreen}
                  onChange={(v) => setTiming((prev) => ({ ...prev, resultsBeforeEndOffset: v }))}
                />

                <TimingStepper
                  label="Fade-in süresi"
                  value={timing.fadeInDuration}
                  step={0.05}
                  min={0}
                  max={5}
                  onChange={(v) => setTiming((prev) => ({ ...prev, fadeInDuration: v }))}
                />

                <TimingStepper
                  label="Fade-out süresi"
                  value={timing.fadeOutDuration}
                  step={0.05}
                  min={0}
                  max={5}
                  disabled={!timing.showResultsScreen}
                  onChange={(v) => setTiming((prev) => ({ ...prev, fadeOutDuration: v }))}
                />
              </div>
            </div>
          </section>
        </div>

        {/* Right column: calm sticky broadcast preview stage */}
        <div className="p-6 xl:col-span-7">
          <div className="xl:sticky xl:top-20">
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
          </div>
        </div>
      </div>

      <DanserSettingsModal
        open={danserModalOpen}
        target="solo"
        profileLabel="Tekli render (Dashboard)"
        onClose={() => setDanserModalOpen(false)}
        onSaved={(profiles) => setDanserOverrides(profiles.solo)}
      />
    </div>
  );
}
