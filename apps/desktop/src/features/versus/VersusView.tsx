import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Disc,
  Download,
  FileAudio,
  Image as ImageIcon,
  Keyboard,
  Loader2,
  Monitor,
  Mouse,
  Palette,
  Play,
  RefreshCw,
  Sliders,
  Swords,
  Tablet,
  Touchpad,
  X
} from "lucide-react";
import type {
  PlaystyleInput,
  RenderContext,
  VersusAudioMode,
  VersusBackgroundPreset,
  VersusResolution,
  VersusStatsSource
} from "@osu-render/contracts";
import { DropZoneCard } from "../dashboard/DropZoneCard";
import { DanserSettingsModal } from "../danser/DanserSettingsModal";
import { countOverrideLeaves } from "../danser/danser-helpers";
import {
  AUDIO_MODE_OPTIONS,
  BACKGROUND_PRESET_OPTIONS,
  PLAYSTYLE_OPTIONS,
  RESOLUTION_OPTIONS,
  buildVersusRenderContext,
  deriveVersusBeatmapStats,
  formatReplayDateFromIso
} from "./versus-helpers";

export interface VersusViewProps {
  onNavigateToQueue?: () => void;
}

interface PlayerSideState {
  replayPath: string | null;
  skinFilePath: string | null;
  selectedSkinName: string;
  context: RenderContext | null;
  playstyle: PlaystyleInput[];
  replayDateText: string;
  resolving: boolean;
  resolveStage: string;
  resolveError: string | null;
  beatmapFound: boolean;
  osuPath: string | null;
}

const INITIAL_SIDE: PlayerSideState = {
  replayPath: null,
  skinFilePath: null,
  selectedSkinName: "",
  context: null,
  playstyle: ["keyboard", "mouse"],
  replayDateText: "",
  resolving: false,
  resolveStage: "",
  resolveError: null,
  beatmapFound: true,
  osuPath: null
};

const PLAYSTYLE_ICONS: Record<PlaystyleInput, typeof Keyboard> = {
  keyboard: Keyboard,
  mouse: Mouse,
  tablet: Tablet,
  touch: Touchpad
};

export function VersusView({ onNavigateToQueue }: VersusViewProps): JSX.Element {
  const [left, setLeft] = useState<PlayerSideState>(INITIAL_SIDE);
  const [right, setRight] = useState<PlayerSideState>(INITIAL_SIDE);
  const [sharedOszPath, setSharedOszPath] = useState<string | null>(null);
  const [availableSkins, setAvailableSkins] = useState<string[]>([]);
  const [loadingSkins, setLoadingSkins] = useState(false);

  const [statsSource, setStatsSource] = useState<VersusStatsSource>("left");
  const [audioMode, setAudioMode] = useState<VersusAudioMode>("left");
  const [backgroundPreset, setBackgroundPreset] = useState<VersusBackgroundPreset>("osutr_default");
  const [customBgPath, setCustomBgPath] = useState<string | null>(null);
  const [resolution, setResolution] = useState<VersusResolution>(RESOLUTION_OPTIONS[0].value);

  const [previewKind, setPreviewKind] = useState<"overlay" | "thumbnail">("overlay");
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [previewMeta, setPreviewMeta] = useState<{ w: number; h: number; ms: number } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [actionBusy, setActionBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [danserModalOpen, setDanserModalOpen] = useState(false);
  const [danserOverrides, setDanserOverrides] = useState<Record<string, unknown>>({});

  const leftReqIdRef = useRef<string | null>(null);
  const rightReqIdRef = useRef<string | null>(null);

  const loadSkins = useCallback(async (): Promise<void> => {
    if (!window.osuStudio?.osu?.listSkins) return;
    setLoadingSkins(true);
    try {
      setAvailableSkins(await window.osuStudio.osu.listSkins());
    } catch {
      setAvailableSkins([]);
    } finally {
      setLoadingSkins(false);
    }
  }, []);

  useEffect(() => {
    void loadSkins();
  }, [loadSkins]);

  useEffect(() => {
    if (!window.osuStudio?.settings?.get) return;
    void window.osuStudio.settings
      .get()
      .then((s) => {
        setDanserOverrides(s.danserProfiles?.versus ?? {});
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!window.osuStudio?.osu?.onResolveProgress) return;
    return window.osuStudio.osu.onResolveProgress((ev) => {
      if (ev.requestId === leftReqIdRef.current) {
        setLeft((prev) => ({ ...prev, resolveStage: ev.message }));
      } else if (ev.requestId === rightReqIdRef.current) {
        setRight((prev) => ({ ...prev, resolveStage: ev.message }));
      }
    });
  }, []);

  const resolveSide = useCallback(
    async (
      side: "left" | "right",
      replayPath: string,
      oszOverride?: string | null
    ): Promise<void> => {
      const setter = side === "left" ? setLeft : setRight;
      const reqRef = side === "left" ? leftReqIdRef : rightReqIdRef;
      const requestId = `vs_${side}_${Date.now()}`;
      reqRef.current = requestId;

      setter((prev) => ({
        ...prev,
        replayPath,
        resolving: true,
        resolveStage: ".osr ayrıştırılıyor...",
        resolveError: null
      }));

      try {
        const res = await window.osuStudio.osu.resolveReplay({
          requestId,
          replayPath,
          oszPath: oszOverride ?? sharedOszPath,
          ppRulesetMode: "auto"
        });
        if (reqRef.current !== requestId) return;

        const apiPlaystyle = res.context.player.playstyle;
        setter((prev) => ({
          ...prev,
          context: res.context,
          playstyle:
            apiPlaystyle && apiPlaystyle.length > 0 ? apiPlaystyle : ["keyboard", "mouse"],
          replayDateText: formatReplayDateFromIso(res.context.score.playedAt),
          resolving: false,
          resolveStage: "",
          resolveError: res.beatmapFound === false ? "Harita bulunamadı (.osz seçebilirsiniz)." : null,
          beatmapFound: res.beatmapFound !== false,
          osuPath: res.extractedOsuPath
        }));
      } catch (err) {
        if (reqRef.current !== requestId) return;
        setter((prev) => ({
          ...prev,
          resolving: false,
          resolveStage: "",
          resolveError: err instanceof Error ? err.message : String(err)
        }));
      }
    },
    [sharedOszPath]
  );

  const handleCancelResolve = useCallback((side: "left" | "right") => {
    const reqRef = side === "left" ? leftReqIdRef : rightReqIdRef;
    const setter = side === "left" ? setLeft : setRight;
    if (reqRef.current) {
      void window.osuStudio.osu.cancelResolve(reqRef.current);
      reqRef.current = null;
    }
    setter((prev) => ({ ...prev, resolving: false, resolveStage: "" }));
  }, []);

  const updatePlayerField = useCallback(
    (
      side: "left" | "right",
      patch: Partial<RenderContext["player"]>
    ) => {
      const setter = side === "left" ? setLeft : setRight;
      setter((prev) =>
        prev.context
          ? { ...prev, context: { ...prev.context, player: { ...prev.context.player, ...patch } } }
          : prev
      );
    },
    []
  );

  const togglePlaystyle = useCallback((side: "left" | "right", input: PlaystyleInput) => {
    const setter = side === "left" ? setLeft : setRight;
    setter((prev) => {
      const has = prev.playstyle.includes(input);
      const next = has
        ? prev.playstyle.filter((p) => p !== input)
        : [...prev.playstyle, input];
      return { ...prev, playstyle: next };
    });
  }, []);

  const md5Mismatch = useMemo(() => {
    if (!left.context || !right.context) return false;
    return left.context.beatmap.md5.toLowerCase() !== right.context.beatmap.md5.toLowerCase();
  }, [left.context, right.context]);

  const beatmapStats = useMemo(
    () => deriveVersusBeatmapStats(left.context, right.context, statsSource),
    [left.context, right.context, statsSource]
  );

  const versusContext = useMemo(() => {
    if (!left.context || !right.context) return null;
    return buildVersusRenderContext({
      leftContext: left.context,
      rightContext: right.context,
      leftReplayPath: left.replayPath ?? "",
      rightReplayPath: right.replayPath ?? "",
      leftSkinPath: left.skinFilePath ?? (left.selectedSkinName.trim() || null),
      rightSkinPath: right.skinFilePath ?? (right.selectedSkinName.trim() || null),
      leftPlaystyle: left.playstyle,
      rightPlaystyle: right.playstyle,
      leftDateText: left.replayDateText,
      rightDateText: right.replayDateText,
      statsSource,
      backgroundPreset,
      customBackgroundPath: customBgPath,
      resolution
    });
  }, [
    backgroundPreset,
    customBgPath,
    left,
    resolution,
    right,
    statsSource
  ]);

  // Debounced live preview
  useEffect(() => {
    if (!versusContext || !window.osuStudio?.composer?.renderVersusPreview) {
      setPreviewDataUrl(null);
      setPreviewMeta(null);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      setPreviewLoading(true);
      setPreviewError(null);
      void window.osuStudio.composer
        .renderVersusPreview({ kind: previewKind, context: versusContext, format: "webp" })
        .then((res) => {
          if (cancelled) return;
          setPreviewDataUrl(res.dataUrl);
          setPreviewMeta({ w: res.width, h: res.height, ms: res.renderTimeMs });
        })
        .catch((err) => {
          if (cancelled) return;
          setPreviewError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!cancelled) setPreviewLoading(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [previewKind, versusContext]);

  const handlePickCustomBg = useCallback(async () => {
    const filePath = await window.osuStudio.dialog.openFile({
      title: "1v1 Arka Plan Görseli Seç",
      filters: [{ name: "Görsel", extensions: ["png", "jpg", "jpeg", "webp"] }]
    });
    if (filePath) {
      setCustomBgPath(filePath);
      setBackgroundPreset("custom");
    }
  }, []);

  const handleExportThumbnail = useCallback(async () => {
    if (!versusContext) return;
    setActionBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await window.osuStudio.composer.exportVersusThumbnail({
        context: versusContext
      });
      setStatusMessage(`1v1 Thumbnail kaydedildi: ${res.filePath}`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  }, [versusContext]);

  const handleEnqueueVersus = useCallback(async () => {
    if (!versusContext || !left.replayPath || !right.replayPath) return;
    setActionBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await window.osuStudio.jobs.enqueueVersus({
        leftReplayPath: left.replayPath,
        rightReplayPath: right.replayPath,
        leftSkinPath: left.skinFilePath ?? (left.selectedSkinName.trim() || null),
        rightSkinPath: right.skinFilePath ?? (right.selectedSkinName.trim() || null),
        osuFilePath: left.osuPath ?? right.osuPath,
        audioMode,
        statsSource,
        backgroundPreset,
        customBackgroundPath: customBgPath,
        resolution,
        ppRulesetMode: "auto",
        danserOverrides,
        contextOverride: versusContext
      });
      setStatusMessage("1v1 render kuyruğa eklendi.");
      onNavigateToQueue?.();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  }, [
    audioMode,
    backgroundPreset,
    customBgPath,
    danserOverrides,
    left,
    onNavigateToQueue,
    resolution,
    right,
    statsSource,
    versusContext
  ]);

  const renderPlayerPanel = (side: "left" | "right", state: PlayerSideState) => {
    const isLeft = side === "left";
    const accentBorder = isLeft ? "border-[#E41B42]/40" : "border-slate-600/50";
    const accentBadge = isLeft
      ? "bg-[#E41B42]/15 text-[#FF7A95] border-[#E41B42]/30"
      : "bg-slate-700/40 text-slate-200 border-slate-600/50";
    const setter = isLeft ? setLeft : setRight;

    return (
      <section className={`space-y-3 rounded-xl border ${accentBorder} bg-[#121722] p-4`}>
        <div className="flex items-center justify-between">
          <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold ${accentBadge}`}>
            {isLeft ? "Sol Oyuncu (P1)" : "Sağ Oyuncu (P2)"}
          </span>
          {state.context && (
            <span className="font-mono text-[11px] text-slate-400">
              {Math.round(state.context.score.pp)}pp · {state.context.score.accuracy.toFixed(2)}% ·{" "}
              {state.context.score.mods.length > 0 ? state.context.score.mods.join("") : "NM"}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <DropZoneCard
            title="Replay"
            extensionLabel=".osr"
            required
            filePath={state.replayPath}
            acceptExtensions={[".osr"]}
            dialogTitle={`${isLeft ? "Sol" : "Sağ"} Oyuncu Replay (.osr)`}
            dialogFilters={[{ name: "osu! Replay", extensions: ["osr"] }]}
            icon={<Disc className="h-4 w-4" />}
            placeholder=".osr bırakın veya seçin"
            busy={state.resolving}
            onSelect={(p) => void resolveSide(side, p)}
            onClear={() => {
              handleCancelResolve(side);
              setter(INITIAL_SIDE);
            }}
          />

          <DropZoneCard
            title="Skin"
            extensionLabel=".osk"
            filePath={state.skinFilePath}
            acceptExtensions={[".osk", ".zip"]}
            dialogTitle={`${isLeft ? "Sol" : "Sağ"} Oyuncu Skin (.osk)`}
            dialogFilters={[{ name: "osu! Skin", extensions: ["osk", "zip"] }]}
            icon={<Palette className="h-4 w-4" />}
            placeholder="Varsayılan veya .osk"
            busy={false}
            onSelect={(p) =>
              setter((prev) => ({ ...prev, skinFilePath: p, selectedSkinName: "" }))
            }
            onClear={() => setter((prev) => ({ ...prev, skinFilePath: null }))}
            footer={
              <div className="flex items-center gap-1.5">
                <select
                  value={state.selectedSkinName}
                  onChange={(e) =>
                    setter((prev) => ({
                      ...prev,
                      selectedSkinName: e.target.value,
                      skinFilePath: e.target.value ? null : prev.skinFilePath
                    }))
                  }
                  className="h-7 flex-1 rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2 text-xs text-slate-200 focus:border-[#E41B42] focus:outline-none"
                >
                  <option value="">Varsayılan Skin</option>
                  {availableSkins.map((sk) => (
                    <option key={sk} value={sk}>
                      {sk}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void loadSkins()}
                  className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#1F2937] bg-[#0B0E14] text-slate-400 hover:text-white"
                  title="Skinleri yenile"
                >
                  <RefreshCw className={loadingSkins ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
                </button>
              </div>
            }
          />
        </div>

        {state.resolving && (
          <div className="flex items-center justify-between rounded-lg border border-[#1F2937] bg-[#0B0E14] px-3 py-2 text-xs text-slate-300">
            <span className="inline-flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E41B42]" />
              {state.resolveStage || "Çözülüyor..."}
            </span>
            <button
              type="button"
              onClick={() => handleCancelResolve(side)}
              className="text-rose-400 hover:text-rose-200"
            >
              İptal
            </button>
          </div>
        )}

        {state.resolveError && (
          <div className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-950/25 px-3 py-2 text-xs text-amber-200">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span className="truncate">{state.resolveError}</span>
          </div>
        )}

        {state.context && (
          <div className="space-y-2.5 pt-1">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>Nick</span>
                <input
                  type="text"
                  value={state.context.player.username}
                  onChange={(e) => updatePlayerField(side, { username: e.target.value })}
                  className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2 text-xs text-white focus:border-[#E41B42] focus:outline-none"
                />
              </label>
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>Global Rank</span>
                <input
                  type="number"
                  value={state.context.player.globalRank ?? ""}
                  onChange={(e) =>
                    updatePlayerField(side, {
                      globalRank: e.target.value ? Math.max(1, Number(e.target.value)) : null
                    })
                  }
                  className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2 text-xs text-white focus:border-[#E41B42] focus:outline-none"
                />
              </label>
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>Ülke Rank</span>
                <input
                  type="number"
                  value={state.context.player.countryRank ?? ""}
                  onChange={(e) =>
                    updatePlayerField(side, {
                      countryRank: e.target.value ? Math.max(1, Number(e.target.value)) : null
                    })
                  }
                  className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2 text-xs text-white focus:border-[#E41B42] focus:outline-none"
                />
              </label>
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>Bayrak (ISO)</span>
                <input
                  type="text"
                  maxLength={2}
                  value={state.context.player.countryCode}
                  onChange={(e) =>
                    updatePlayerField(side, {
                      countryCode: e.target.value.toUpperCase().slice(0, 2) || "TR"
                    })
                  }
                  className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2 text-xs uppercase text-white focus:border-[#E41B42] focus:outline-none"
                />
              </label>
              <label className="col-span-2 space-y-1 text-[11px] text-slate-400 sm:col-span-2">
                <span>Tarih (GG/AA/YYYY)</span>
                <input
                  type="text"
                  value={state.replayDateText}
                  onChange={(e) => setter((prev) => ({ ...prev, replayDateText: e.target.value }))}
                  placeholder="25/11/2025"
                  className="h-8 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2 text-xs text-white focus:border-[#E41B42] focus:outline-none"
                />
              </label>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] text-slate-400">Ekipman İkonları (API&apos;den otomatik / elle)</div>
              <div className="flex flex-wrap gap-1.5">
                {PLAYSTYLE_OPTIONS.map((opt) => {
                  const Icon = PLAYSTYLE_ICONS[opt.id];
                  const active = state.playstyle.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => togglePlaystyle(side, opt.id)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                        active
                          ? isLeft
                            ? "border-[#E41B42]/60 bg-[#E41B42]/20 text-white"
                            : "border-slate-300/60 bg-slate-200/15 text-white"
                          : "border-[#1F2937] bg-[#0B0E14] text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </section>
    );
  };

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-white">
            <Swords className="h-5 w-5 text-[#E41B42]" />
            <span>1v1 Karşılaştırma</span>
          </h1>
          <p className="text-xs text-slate-400">
            İki replay için yan yana osu!Türkiye 4:3 karşılaştırma videosu ve VS YouTube kapağı
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setDanserModalOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg border border-[#1F2937] bg-[#121722] px-3.5 py-2 text-xs font-semibold text-slate-100 hover:border-[#E41B42]/50 hover:bg-[#1B2233]"
          >
            <Sliders className="h-4 w-4 text-[#E41B42]" />
            <span>Danser Ayarları (1v1)</span>
            {countOverrideLeaves(danserOverrides) > 0 && (
              <span className="rounded-full bg-[#E41B42]/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#FF7A95]">
                {countOverrideLeaves(danserOverrides)}
              </span>
            )}
          </button>

          <button
            type="button"
            disabled={!versusContext || actionBusy}
            onClick={() => void handleExportThumbnail()}
            className="inline-flex items-center gap-2 rounded-lg border border-[#E41B42]/50 bg-[#121722] px-4 py-2 text-xs font-semibold text-slate-100 hover:bg-[#1B2233] disabled:opacity-40"
          >
            <Download className="h-4 w-4 text-[#E41B42]" />
            <span>Sadece 1v1 Thumbnail Kaydet</span>
          </button>

          <button
            type="button"
            disabled={!versusContext || actionBusy || !left.replayPath || !right.replayPath}
            onClick={() => void handleEnqueueVersus()}
            className="inline-flex items-center gap-2 rounded-lg bg-[#E41B42] px-5 py-2 text-xs font-semibold text-white hover:bg-[#c81639] disabled:opacity-40"
          >
            {actionBusy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4 fill-current" />
            )}
            <span>1v1 Render Kuyruğa Ekle</span>
          </button>
        </div>
      </header>

      {/* Player panels */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {renderPlayerPanel("left", left)}
        {renderPlayerPanel("right", right)}
      </div>

      {/* Shared beatmap + MD5 status */}
      <div className="flex flex-wrap items-center gap-4 rounded-xl border border-[#1F2937] bg-[#121722] p-4">
        <div className="w-full sm:w-72">
          <DropZoneCard
            title="Ortak Beatmap (Opsiyonel)"
            extensionLabel=".osz / .osu"
            filePath={sharedOszPath}
            acceptExtensions={[".osz", ".osu"]}
            dialogTitle="Ortak Beatmap Dosyası Seç"
            dialogFilters={[{ name: "osu! Beatmap", extensions: ["osz", "osu"] }]}
            icon={<FileAudio className="h-4 w-4" />}
            placeholder="Otomatik bulunmazsa bırakın"
            busy={left.resolving || right.resolving}
            onSelect={(p) => {
              setSharedOszPath(p);
              if (left.replayPath) void resolveSide("left", left.replayPath, p);
              if (right.replayPath) void resolveSide("right", right.replayPath, p);
            }}
            onClear={() => setSharedOszPath(null)}
          />
        </div>

        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            {left.context && right.context ? (
              md5Mismatch ? (
                <div className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-950/30 px-2.5 py-1 text-xs font-medium text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  <span>Uyarı: İki replay farklı haritalara ait (MD5 eşleşmiyor)!</span>
                </div>
              ) : (
                <div className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-950/30 px-2.5 py-1 text-xs font-medium text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Aynı harita doğrulandı (MD5 eşleşti)</span>
                </div>
              )
            ) : (
              <div className="text-xs text-slate-400">
                İki replay seçildiğinde harita eşleşmesi ve alt kart değerleri otomatik hesaplanır.
              </div>
            )}

            {(left.context || right.context) && (
              <div className="font-mono text-xs text-slate-300">
                SR {beatmapStats.starRating.toFixed(2)}* · BPM {beatmapStats.bpm} · HP {beatmapStats.hp} · OD {beatmapStats.od} · AR {beatmapStats.ar} · CS {beatmapStats.cs}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Settings Strip */}
      <div className="grid grid-cols-1 gap-3 rounded-xl border border-[#1F2937] bg-[#121722] p-4 sm:grid-cols-2 lg:grid-cols-4">
        <label className="space-y-1 text-xs text-slate-300">
          <span className="font-medium">Arka Plan</span>
          <div className="flex gap-1.5">
            <select
              value={backgroundPreset}
              onChange={(e) => setBackgroundPreset(e.target.value as VersusBackgroundPreset)}
              className="h-9 flex-1 rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 text-xs text-white focus:border-[#E41B42] focus:outline-none"
            >
              {BACKGROUND_PRESET_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
            {backgroundPreset === "custom" && (
              <button
                type="button"
                onClick={() => void handlePickCustomBg()}
                className="rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 text-xs text-slate-200 hover:border-[#E41B42]"
              >
                Seç
              </button>
            )}
          </div>
        </label>

        <label className="space-y-1 text-xs text-slate-300">
          <span className="font-medium">Alt Kart Mod Kaynağı</span>
          <select
            value={statsSource}
            onChange={(e) => setStatsSource(e.target.value as VersusStatsSource)}
            className="h-9 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 text-xs text-white focus:border-[#E41B42] focus:outline-none"
          >
            <option value="left">Sol Oyuncu Modları</option>
            <option value="right">Sağ Oyuncu Modları</option>
            <option value="nomod">Nomod (Orijinal)</option>
          </select>
        </label>

        <label className="space-y-1 text-xs text-slate-300">
          <span className="font-medium">Ses Modu</span>
          <select
            value={audioMode}
            onChange={(e) => setAudioMode(e.target.value as VersusAudioMode)}
            className="h-9 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 text-xs text-white focus:border-[#E41B42] focus:outline-none"
          >
            {AUDIO_MODE_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-xs text-slate-300">
          <span className="font-medium">Çıktı Çözünürlüğü</span>
          <select
            value={`${resolution.width}x${resolution.height}`}
            onChange={(e) => {
              const found = RESOLUTION_OPTIONS.find(
                (r) => `${r.value.width}x${r.value.height}` === e.target.value
              );
              if (found) setResolution(found.value);
            }}
            className="h-9 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 text-xs text-white focus:border-[#E41B42] focus:outline-none"
          >
            {RESOLUTION_OPTIONS.map((opt) => (
              <option key={opt.label} value={`${opt.value.width}x${opt.value.height}`}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {statusMessage && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-3.5 py-2.5 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          <span className="flex-1">{statusMessage}</span>
          <button type="button" onClick={() => setStatusMessage(null)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {errorMessage && (
        <div className="flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 text-rose-400" />
          <span className="flex-1">{errorMessage}</span>
          <button type="button" onClick={() => setErrorMessage(null)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Live Preview */}
      <section className="space-y-3 rounded-xl border border-[#1F2937] bg-[#121722] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg border border-[#1F2937] bg-[#0B0E14] p-0.5">
            <button
              type="button"
              onClick={() => setPreviewKind("overlay")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                previewKind === "overlay"
                  ? "bg-[#E41B42] text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Monitor className="h-3.5 w-3.5" />
              <span>1v1 Overlay (16:9)</span>
            </button>
            <button
              type="button"
              onClick={() => setPreviewKind("thumbnail")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                previewKind === "thumbnail"
                  ? "bg-[#E41B42] text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <ImageIcon className="h-3.5 w-3.5" />
              <span>1v1 Thumbnail (1280×720)</span>
            </button>
          </div>

          <div className="font-mono text-[11px] text-slate-400">
            {previewLoading ? (
              <span className="inline-flex items-center gap-1.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E41B42]" />
                Önizleme güncelleniyor...
              </span>
            ) : previewMeta ? (
              `${previewMeta.w}×${previewMeta.h} · ${previewMeta.ms} ms`
            ) : (
              "Önizleme için her iki replayi bırakın"
            )}
          </div>
        </div>

        <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-lg border border-[#1F2937] bg-[#0B0E14]">
          {previewDataUrl ? (
            <img
              src={previewDataUrl}
              alt="1v1 Önizleme"
              className="h-full w-full object-contain"
            />
          ) : (
            <div className="text-center text-xs text-slate-500">
              {previewError
                ? `Önizleme hatası: ${previewError}`
                : "Sol ve sağ replay dosyaları seçildiğinde canlı önizleme burada görünür."}
            </div>
          )}
        </div>
      </section>

      <DanserSettingsModal
        open={danserModalOpen}
        profileKey="versus"
        profileLabel="1v1 Karşılaştırma"
        onClose={() => setDanserModalOpen(false)}
        onSaved={(next) => setDanserOverrides(next)}
      />
    </div>
  );
}
