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
  Scissors,
  Search,
  Sliders,
  Smartphone,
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
  VersusLayout,
  VersusResolution,
  VersusStatsSource
} from "@osu-render/contracts";
import { AvatarPicker } from "../avatar/AvatarPicker";
import { withManualAvatar } from "../avatar/avatar-helpers";
import { DropZoneCard } from "../dashboard/DropZoneCard";
import { DanserSettingsModal } from "../danser/DanserSettingsModal";
import { countOverrideLeaves } from "../danser/danser-helpers";
import {
  CursorSizeControl,
  DEFAULT_CURSOR_SCALE,
  applyCursorScale,
  formatGameModeBadge,
  readCursorScale
} from "../danser/CursorSizeControl";
import {
  AUDIO_MODE_OPTIONS,
  DEFAULT_VERSUS_AUDIO_MODE,
  BACKGROUND_PRESET_OPTIONS,
  PLAYSTYLE_OPTIONS,
  RESOLUTION_OPTIONS,
  SHORTS_RESOLUTION_OPTIONS,
  buildVersusRenderContext,
  deriveVersusBeatmapStats,
  formatReplayDateFromIso
} from "./versus-helpers";

export interface VersusViewProps {
  onNavigateToQueue?: () => void;
  onOpenShortsEditor?: (videoPath?: string | null) => void;
}

interface PlayerSideState {
  replayPath: string | null;
  skinFilePath: string | null;
  selectedSkinName: string;
  context: RenderContext | null;
  manualAvatarPath: string | null;
  profileQuery: string;
  /** Profile pulled by hand; used again when the replay is reloaded, e.g. for a new beatmap. */
  profileOverride: string | null;
  fetchingProfile: boolean;
  profileError: string | null;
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
  manualAvatarPath: null,
  profileQuery: "",
  profileOverride: null,
  fetchingProfile: false,
  profileError: null,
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

export function VersusView({ onNavigateToQueue, onOpenShortsEditor }: VersusViewProps): JSX.Element {
  const [left, setLeft] = useState<PlayerSideState>(INITIAL_SIDE);
  const [right, setRight] = useState<PlayerSideState>(INITIAL_SIDE);
  const [sharedOszPath, setSharedOszPath] = useState<string | null>(null);
  const [availableSkins, setAvailableSkins] = useState<string[]>([]);
  const [loadingSkins, setLoadingSkins] = useState(false);

  const [layout, setLayout] = useState<VersusLayout>("landscape_16_9");
  const [statsSource, setStatsSource] = useState<VersusStatsSource>("left");
  const [audioMode, setAudioMode] = useState<VersusAudioMode>(DEFAULT_VERSUS_AUDIO_MODE);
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
  const [cursorSync, setCursorSync] = useState(true);
  const [leftCursorScale, setLeftCursorScale] = useState(DEFAULT_CURSOR_SCALE);
  const [rightCursorScale, setRightCursorScale] = useState(DEFAULT_CURSOR_SCALE);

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
        const vs = s.danserProfiles?.versus ?? {};
        setDanserOverrides(vs);
        const sc = readCursorScale(vs);
        setLeftCursorScale(sc);
        setRightCursorScale(sc);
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
      if (reqRef.current) {
        void window.osuStudio?.osu?.cancelResolve(reqRef.current).catch(() => {});
      }
      const requestId = `vs_${side}_${Date.now()}`;
      reqRef.current = requestId;
      const current = side === "left" ? left : right;
      const profileOverride = current.replayPath === replayPath ? current.profileOverride : null;

      setter((prev) => ({
        ...prev,
        replayPath,
        // Another replay may belong to another player, so do not carry the picture or profile over.
        ...(prev.replayPath === replayPath
          ? {}
          : { manualAvatarPath: null, profileQuery: "", profileOverride: null }),
        fetchingProfile: false,
        profileError: null,
        resolving: true,
        resolveStage: ".osr ayrıştırılıyor...",
        resolveError: null
      }));

      // Renderer-side safety guard just above the 45s IPC timeout.
      let timer: number | undefined;
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = window.setTimeout(() => {
          if (reqRef.current === requestId) {
            void window.osuStudio?.osu?.cancelResolve(requestId).catch(() => {});
            reject(new Error("Replay çözümleme zaman aşımına uğradı (50 sn)."));
          }
        }, 50_000);
      });

      try {
        const res = await Promise.race([
          window.osuStudio.osu.resolveReplay({
            requestId,
            replayPath,
            oszPath: oszOverride ?? sharedOszPath,
            profileOverride,
            ppRulesetMode: "auto"
          }),
          timeoutPromise
        ]);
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
          resolveError:
            res.beatmapFound === false
              ? "Harita bulunamadı (.osz seçebilirsiniz)."
              : res.warnings.join(" ") || null,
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
      } finally {
        if (timer !== undefined) {
          window.clearTimeout(timer);
        }
      }
    },
    [sharedOszPath, left, right]
  );

  const handleCancelResolve = useCallback((side: "left" | "right") => {
    const reqRef = side === "left" ? leftReqIdRef : rightReqIdRef;
    const setter = side === "left" ? setLeft : setRight;
    if (reqRef.current) {
      void window.osuStudio?.osu?.cancelResolve(reqRef.current).catch(() => {});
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

  const handleFetchProfile = async (side: "left" | "right"): Promise<void> => {
    const state = side === "left" ? left : right;
    const setter = side === "left" ? setLeft : setRight;
    const { context, replayPath } = state;
    if (!context || state.resolving || state.fetchingProfile) return;

    const query = state.profileQuery.trim() || context.player.username.trim();
    if (!query) {
      setter((prev) => ({ ...prev, profileError: "Kullanıcı adı, ID veya profil URL'si girin." }));
      return;
    }

    setter((prev) => ({ ...prev, fetchingProfile: true, profileError: null }));
    // Ignores the answer if the replay was changed or reloaded in the meantime.
    const apply = (patch: (prev: PlayerSideState) => Partial<PlayerSideState>): void =>
      setter((prev) =>
        prev.fetchingProfile && prev.replayPath === replayPath
          ? { ...prev, fetchingProfile: false, ...patch(prev) }
          : prev
      );
    try {
      const { player, warnings } = await window.osuStudio.osu.resolveProfile({
        query,
        gameMode: context.score.gameMode
      });
      if (player.userId === null) {
        // Not found or no connection: keep the player that is already there.
        apply(() => ({
          profileError:
            warnings
              .join(" ")
              .replace("avatar, ülke ve sıralama olmadan devam ediliyor", "mevcut oyuncu korundu") ||
            "Profil alınamadı. Ayarlardaki osu! API bilgilerini kontrol edin."
        }));
        return;
      }
      apply((prev) => ({
        context: prev.context ? { ...prev.context, player } : prev.context,
        profileOverride: query,
        playstyle: player.playstyle?.length ? player.playstyle : prev.playstyle
      }));
    } catch (err) {
      apply(() => ({ profileError: err instanceof Error ? err.message : String(err) }));
    }
  };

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
      leftContext: withManualAvatar(left.context, left.manualAvatarPath),
      rightContext: withManualAvatar(right.context, right.manualAvatarPath),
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
        .renderVersusPreview({ kind: previewKind, context: versusContext, layout, format: "webp" })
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
  }, [layout, previewKind, versusContext]);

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
        layout,
        audioMode,
        statsSource,
        backgroundPreset,
        customBackgroundPath: customBgPath,
        resolution,
        ppRulesetMode: "auto",
        danserOverrides,
        leftDanserOverrides: cursorSync
          ? undefined
          : applyCursorScale({}, leftCursorScale),
        rightDanserOverrides: cursorSync
          ? undefined
          : applyCursorScale({}, rightCursorScale),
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
    cursorSync,
    customBgPath,
    danserOverrides,
    layout,
    left,
    leftCursorScale,
    onNavigateToQueue,
    resolution,
    right,
    rightCursorScale,
    statsSource,
    versusContext
  ]);

  const renderPlayerPanel = (side: "left" | "right", state: PlayerSideState) => {
    const isLeft = side === "left";
    const setter = isLeft ? setLeft : setRight;

    return (
      <section className="space-y-3 border-b border-[rgba(233,228,218,0.08)] p-5">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-2 text-[13px] font-medium text-[#E9E4DA]">
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: isLeft ? "#E41B42" : "#E9E4DA" }}
            />
            {isLeft ? "Sol oyuncu (P1)" : "Sağ oyuncu (P2)"}
          </span>
          {state.context && (
            <span className="font-mono text-[11px] tabular-nums text-[#A6A199]">
              {Math.round(state.context.score.pp)}pp · {state.context.score.accuracy.toFixed(2)}% ·{" "}
              {state.context.score.mods.length > 0 ? state.context.score.mods.join("") : "NM"}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <DropZoneCard
            title="Replay"
            extensionLabel=".osr"
            required
            filePath={state.replayPath}
            acceptExtensions={[".osr"]}
            dialogTitle={`${isLeft ? "Sol" : "Sağ"} Oyuncu Replay (.osr)`}
            dialogFilters={[{ name: "osu! Replay", extensions: ["osr"] }]}
            icon={<Disc className="h-4 w-4" strokeWidth={1.5} />}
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
            icon={<Palette className="h-4 w-4" strokeWidth={1.5} />}
            placeholder="Varsayılan veya .osk"
            busy={false}
            onSelect={(p) =>
              setter((prev) => ({ ...prev, skinFilePath: p, selectedSkinName: "" }))
            }
            onClear={() => setter((prev) => ({ ...prev, skinFilePath: null }))}
            footer={
              <div className="flex min-w-0 items-center gap-1.5">
                <select
                  value={state.selectedSkinName}
                  onChange={(e) =>
                    setter((prev) => ({
                      ...prev,
                      selectedSkinName: e.target.value,
                      skinFilePath: e.target.value ? null : prev.skinFilePath
                    }))
                  }
                  title={state.selectedSkinName || "Varsayılan skin"}
                  className="studio-select h-7 w-full min-w-0 flex-1"
                >
                  <option value="">Varsayılan skin</option>
                  {availableSkins.map((sk) => (
                    <option key={sk} value={sk}>
                      {sk}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void loadSkins()}
                  className="studio-btn-secondary h-7 w-7 shrink-0 p-0"
                  title="Skinleri yenile"
                >
                  <RefreshCw className={loadingSkins ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} strokeWidth={1.5} />
                </button>
              </div>
            }
          />
        </div>

        {state.resolving && (
          <div className="flex items-center justify-between rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] px-3 py-2 text-xs text-[#E9E4DA]">
            <span className="inline-flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E41B42]" />
              {state.resolveStage || "Çözülüyor"}
            </span>
            <button
              type="button"
              onClick={() => handleCancelResolve(side)}
              className="text-[#E5484D] hover:underline"
            >
              İptal
            </button>
          </div>
        )}

        {state.resolveError && (
          <div className="flex items-center gap-2 rounded-lg border border-[#E5A93B]/30 bg-[#E5A93B]/10 px-3 py-2 text-xs text-[#E9E4DA]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#E5A93B]" strokeWidth={1.5} />
            <span className="min-w-0 break-words">{state.resolveError}</span>
          </div>
        )}

        {state.context && (
          <div className="space-y-3 pt-1">
            <div className="flex gap-2">
              <div className="relative min-w-0 flex-1">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6F6B64]"
                  strokeWidth={1.5}
                />
                <input
                  type="text"
                  value={state.profileQuery}
                  onChange={(e) => {
                    const profileQuery = e.target.value;
                    setter((prev) => ({ ...prev, profileQuery }));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleFetchProfile(side);
                    }
                  }}
                  placeholder="Profil URL, nick veya ID"
                  aria-label={`${isLeft ? "Sol" : "Sağ"} oyuncu profili`}
                  className="studio-input pl-8"
                />
              </div>
              <button
                type="button"
                onClick={() => void handleFetchProfile(side)}
                disabled={state.fetchingProfile || state.resolving}
                className="studio-btn-secondary h-8 shrink-0 px-3 text-xs"
              >
                {state.fetchingProfile ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5 text-[#A6A199]" strokeWidth={1.5} />
                )}
                Profil çek
              </button>
            </div>
            {state.profileError && (
              <p className="break-words text-[11px] font-medium text-[#E5484D]">{state.profileError}</p>
            )}
            <AvatarPicker
              autoAvatarPath={state.context.player.avatarPath}
              manualAvatarPath={state.manualAvatarPath}
              onChange={(avatarPath) =>
                setter((prev) => ({ ...prev, manualAvatarPath: avatarPath }))
              }
            />
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              <label className="space-y-1 text-[11px] text-[#A6A199]">
                <span>Nick</span>
                <input
                  type="text"
                  value={state.context.player.username}
                  onChange={(e) => updatePlayerField(side, { username: e.target.value })}
                  className="studio-input"
                />
              </label>
              <label className="space-y-1 text-[11px] text-[#A6A199]">
                <span>Global #</span>
                <input
                  type="number"
                  value={state.context.player.globalRank ?? ""}
                  onChange={(e) =>
                    updatePlayerField(side, {
                      globalRank: e.target.value ? Math.max(1, Number(e.target.value)) : null
                    })
                  }
                  className="studio-input font-mono tabular-nums"
                />
              </label>
              <label className="space-y-1 text-[11px] text-[#A6A199]">
                <span>Ülke #</span>
                <input
                  type="number"
                  value={state.context.player.countryRank ?? ""}
                  onChange={(e) =>
                    updatePlayerField(side, {
                      countryRank: e.target.value ? Math.max(1, Number(e.target.value)) : null
                    })
                  }
                  className="studio-input font-mono tabular-nums"
                />
              </label>
              <label className="space-y-1 text-[11px] text-[#A6A199]">
                <span>Bayrak</span>
                <input
                  type="text"
                  maxLength={2}
                  value={state.context.player.countryCode}
                  onChange={(e) =>
                    updatePlayerField(side, {
                      countryCode: e.target.value.toUpperCase().slice(0, 2) || "TR"
                    })
                  }
                  className="studio-input font-mono"
                />
              </label>
              <label className="col-span-2 space-y-1 text-[11px] text-[#A6A199]">
                <span>Tarih (GG/AA/YYYY)</span>
                <input
                  type="text"
                  value={state.replayDateText}
                  onChange={(e) => setter((prev) => ({ ...prev, replayDateText: e.target.value }))}
                  placeholder="25/11/2025"
                  className="studio-input font-mono tabular-nums"
                />
              </label>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] text-[#A6A199]">Ekipman</div>
              <div className="flex flex-wrap gap-1.5">
                {PLAYSTYLE_OPTIONS.map((opt) => {
                  const Icon = PLAYSTYLE_ICONS[opt.id];
                  const active = state.playstyle.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => togglePlaystyle(side, opt.id)}
                      className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors duration-150 ${
                        active
                          ? "border-[#E9E4DA] bg-[#E9E4DA] text-[#141619]"
                          : "border-[rgba(233,228,218,0.08)] bg-[#1B1F23] text-[#A6A199] hover:text-[#E9E4DA]"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" strokeWidth={1.5} />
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
    <div className="flex min-h-full flex-col bg-[#141619] text-[#E9E4DA]">
      {/* Sticky Top Action Bar */}
      <header className="sticky top-0 z-20 flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[rgba(233,228,218,0.08)] bg-[#141619]/95 px-6 py-2.5 backdrop-blur-sm">
        <div className="flex items-center gap-3">
          <h1 className="text-[15px] font-semibold text-[#E9E4DA]">1v1 karşılaştırma</h1>
          {(left.context || right.context) && (
            <div className="hidden items-center gap-2 font-mono text-[11px] tabular-nums text-[#A6A199] sm:flex">
              <span className="rounded border border-[rgba(233,228,218,0.12)] bg-[#1B1F23] px-1.5 py-0.5 text-[10px] font-medium text-[#E9E4DA]">
                {formatGameModeBadge(left.context?.score.gameMode ?? right.context?.score.gameMode).label}
              </span>
              <span>
                {beatmapStats.starRating.toFixed(2)}★ · BPM {beatmapStats.bpm} · CS {beatmapStats.cs}
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenShortsEditor?.()}
            className="studio-btn-secondary h-8 px-3 text-xs"
          >
            <Scissors className="h-3.5 w-3.5 text-[#E41B42]" strokeWidth={1.5} />
            <span>Shorts Editör</span>
          </button>

          <button
            type="button"
            onClick={() => setDanserModalOpen(true)}
            className="studio-btn-secondary h-8 px-3 text-xs"
          >
            <Sliders className="h-3.5 w-3.5 text-[#A6A199]" strokeWidth={1.5} />
            <span>Danser (1v1)</span>
            {countOverrideLeaves(danserOverrides) > 0 && (
              <span className="font-mono text-[11px] tabular-nums text-[#E9E4DA]">
                {countOverrideLeaves(danserOverrides)}
              </span>
            )}
          </button>

          <button
            type="button"
            disabled={!versusContext || actionBusy}
            onClick={() => void handleExportThumbnail()}
            className="studio-btn-secondary h-8 px-3 text-xs"
          >
            <Download className="h-3.5 w-3.5 text-[#A6A199]" strokeWidth={1.5} />
            VS Thumbnail
          </button>

          <button
            type="button"
            disabled={!versusContext || actionBusy || !left.replayPath || !right.replayPath}
            onClick={() => void handleEnqueueVersus()}
            className="studio-btn-primary h-8 px-4 text-xs"
          >
            {actionBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current" />
            )}
            1v1 render başlat
          </button>
        </div>
      </header>

      {/* Split Desk */}
      <div className="grid flex-1 grid-cols-1 xl:grid-cols-12">
        {/* Left: Players + Beatmap + Settings */}
        <div className="flex flex-col xl:col-span-5 xl:border-r xl:border-[rgba(233,228,218,0.08)]">
          {renderPlayerPanel("left", left)}
          {renderPlayerPanel("right", right)}

          <section className="space-y-4 border-b border-[rgba(233,228,218,0.08)] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[13px] font-medium text-[#E9E4DA]">Ortak beatmap ve çıktı</h2>
              {left.context && right.context && (
                md5Mismatch ? (
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#E5A93B]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#E5A93B]" />
                    MD5 eşleşmiyor
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#4CC38A]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#4CC38A]" />
                    MD5 eşleşti
                  </span>
                )
              )}
            </div>

            <DropZoneCard
              title="Ortak beatmap"
              extensionLabel=".osz / .osu"
              filePath={sharedOszPath}
              acceptExtensions={[".osz", ".osu"]}
              dialogTitle="Ortak Beatmap Dosyası Seç"
              dialogFilters={[{ name: "osu! Beatmap", extensions: ["osz", "osu"] }]}
              icon={<FileAudio className="h-4 w-4" strokeWidth={1.5} />}
              placeholder="Bulunamazsa bırakın"
              busy={left.resolving || right.resolving || left.fetchingProfile || right.fetchingProfile}
              onSelect={(p) => {
                setSharedOszPath(p);
                if (left.replayPath) void resolveSide("left", left.replayPath, p);
                if (right.replayPath) void resolveSide("right", right.replayPath, p);
              }}
              onClear={() => setSharedOszPath(null)}
            />

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-[11px] text-[#A6A199]">
                <span>Arka plan</span>
                <div className="flex gap-1.5">
                  <select
                    value={backgroundPreset}
                    onChange={(e) => setBackgroundPreset(e.target.value as VersusBackgroundPreset)}
                    className="studio-select flex-1"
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
                      className="studio-btn-secondary h-8 px-2.5 text-xs"
                    >
                      Seç
                    </button>
                  )}
                </div>
              </label>

              <label className="space-y-1 text-[11px] text-[#A6A199]">
                <span>Alt kart modları</span>
                <select
                  value={statsSource}
                  onChange={(e) => setStatsSource(e.target.value as VersusStatsSource)}
                  className="studio-select w-full"
                >
                  <option value="left">Sol oyuncu modları</option>
                  <option value="right">Sağ oyuncu modları</option>
                  <option value="nomod">NoMod (Orijinal)</option>
                </select>
              </label>

              <label className="space-y-1 text-[11px] text-[#A6A199]">
                <span>Ses modu</span>
                <select
                  value={audioMode}
                  onChange={(e) => setAudioMode(e.target.value as VersusAudioMode)}
                  className="studio-select w-full"
                >
                  {AUDIO_MODE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 text-[11px] text-[#A6A199]">
                <span>Çözünürlük</span>
                <select
                  value={`${resolution.width}x${resolution.height}`}
                  onChange={(e) => {
                    const opts = layout === "shorts_9_16" ? SHORTS_RESOLUTION_OPTIONS : RESOLUTION_OPTIONS;
                    const found = opts.find(
                      (r) => `${r.value.width}x${r.value.height}` === e.target.value
                    );
                    if (found) setResolution(found.value);
                  }}
                  className="studio-select w-full font-mono tabular-nums"
                >
                  {(layout === "shorts_9_16" ? SHORTS_RESOLUTION_OPTIONS : RESOLUTION_OPTIONS).map((opt) => (
                    <option key={opt.label} value={`${opt.value.width}x${opt.value.height}`}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {(() => {
              const modeBadge = formatGameModeBadge(
                left.context?.score.gameMode ?? right.context?.score.gameMode
              );
              const persistShared = (nextScale: number) => {
                const updated = applyCursorScale(danserOverrides, nextScale);
                setDanserOverrides(updated);
                setLeftCursorScale(nextScale);
                setRightCursorScale(nextScale);
                void window.osuStudio.settings.get().then((s) =>
                  window.osuStudio.settings.save({
                    ...s,
                    danserProfiles: {
                      solo: s.danserProfiles?.solo ?? {},
                      versus: updated
                    }
                  })
                ).catch(() => {});
              };
              return (
                <div className="space-y-2.5 border-t border-[rgba(233,228,218,0.08)] pt-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[#E9E4DA]">
                      İmleç boyutu (1v1 Danser)
                    </span>
                    <button
                      type="button"
                      disabled={!modeBadge.isStandard}
                      onClick={() => setCursorSync((v) => !v)}
                      className={`rounded border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                        cursorSync
                          ? "border-[#E9E4DA]/30 bg-[#E9E4DA] text-[#141619]"
                          : "border-[rgba(233,228,218,0.12)] bg-[#1B1F23] text-[#A6A199] hover:text-[#E9E4DA]"
                      } disabled:opacity-40`}
                    >
                      {cursorSync ? "Eşitle: Açık" : "P1 / P2 Ayrı"}
                    </button>
                  </div>

                  {cursorSync ? (
                    <CursorSizeControl
                      label="P1 & P2 imleç boyutu"
                      compact
                      value={readCursorScale(danserOverrides)}
                      disabled={!modeBadge.isStandard}
                      disabledReason={`${modeBadge.label} modunda otomatik ${modeBadge.engine} kullanılır.`}
                      onChange={persistShared}
                    />
                  ) : (
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <CursorSizeControl
                        label="Sol (P1) imleç"
                        compact
                        value={leftCursorScale}
                        disabled={!modeBadge.isStandard}
                        onChange={setLeftCursorScale}
                      />
                      <CursorSizeControl
                        label="Sağ (P2) imleç"
                        compact
                        value={rightCursorScale}
                        disabled={!modeBadge.isStandard}
                        onChange={setRightCursorScale}
                      />
                    </div>
                  )}
                </div>
              );
            })()}
          </section>

          {statusMessage && (
            <div className="mx-5 my-3 flex items-center gap-2 rounded-lg border border-[#4CC38A]/30 bg-[#4CC38A]/10 px-3 py-2 text-xs text-[#E9E4DA]">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[#4CC38A]" strokeWidth={1.5} />
              <span className="flex-1">{statusMessage}</span>
              <button type="button" onClick={() => setStatusMessage(null)} className="text-[#A6A199] hover:text-[#E9E4DA]">
                <X className="h-3.5 w-3.5" strokeWidth={1.5} />
              </button>
            </div>
          )}

          {errorMessage && (
            <div className="mx-5 my-3 flex items-center gap-2 rounded-lg border border-[#E5484D]/30 bg-[#E5484D]/10 px-3 py-2 text-xs text-[#E9E4DA]">
              <AlertTriangle className="h-4 w-4 shrink-0 text-[#E5484D]" strokeWidth={1.5} />
              <span className="flex-1">{errorMessage}</span>
              <button type="button" onClick={() => setErrorMessage(null)} className="text-[#A6A199] hover:text-[#E9E4DA]">
                <X className="h-3.5 w-3.5" strokeWidth={1.5} />
              </button>
            </div>
          )}
        </div>

        {/* Right: Calm sticky 1v1 broadcast monitor */}
        <div className="p-6 xl:col-span-7">
          <div className="space-y-4 xl:sticky xl:top-20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#101215] p-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setLayout("landscape_16_9");
                      setResolution(RESOLUTION_OPTIONS[0].value);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors duration-150 ${
                      layout === "landscape_16_9"
                        ? "bg-[#E41B42] text-[#FAF8F5]"
                        : "text-[#A6A199] hover:text-[#E9E4DA]"
                    }`}
                  >
                    <Monitor className="h-3.5 w-3.5" strokeWidth={1.5} />
                    <span>16:9 YouTube</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setLayout("shorts_9_16");
                      setPreviewKind("overlay");
                      setResolution(SHORTS_RESOLUTION_OPTIONS[0].value);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors duration-150 ${
                      layout === "shorts_9_16"
                        ? "bg-[#E41B42] text-[#FAF8F5]"
                        : "text-[#A6A199] hover:text-[#E9E4DA]"
                    }`}
                  >
                    <Smartphone className="h-3.5 w-3.5" strokeWidth={1.5} />
                    <span>9:16 Shorts</span>
                  </button>
                </div>

                <div className="inline-flex rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#101215] p-0.5">
                  <button
                    type="button"
                    onClick={() => setPreviewKind("overlay")}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors duration-150 ${
                      previewKind === "overlay"
                        ? "bg-[#E9E4DA] text-[#141619]"
                        : "text-[#A6A199] hover:text-[#E9E4DA]"
                    }`}
                  >
                    {layout === "shorts_9_16" ? (
                      <Smartphone className="h-3.5 w-3.5" strokeWidth={1.5} />
                    ) : (
                      <Monitor className="h-3.5 w-3.5" strokeWidth={1.5} />
                    )}
                    <span>{layout === "shorts_9_16" ? "Shorts 9:16" : "Overlay 16:9"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewKind("thumbnail")}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors duration-150 ${
                      previewKind === "thumbnail"
                        ? "bg-[#E9E4DA] text-[#141619]"
                        : "text-[#A6A199] hover:text-[#E9E4DA]"
                    }`}
                  >
                    <ImageIcon className="h-3.5 w-3.5" strokeWidth={1.5} />
                    <span>Thumbnail 1280×720</span>
                  </button>
                </div>
              </div>

              <div className="font-mono text-[11px] tabular-nums text-[#6F6B64]">
                {previewLoading ? (
                  <span className="inline-flex items-center gap-1.5 text-[#A6A199]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E41B42]" />
                    Güncelleniyor
                  </span>
                ) : previewMeta ? (
                  `${previewMeta.w}×${previewMeta.h} · ${previewMeta.ms} ms`
                ) : (
                  "İki replay bekleniyor"
                )}
              </div>
            </div>

            <div
              className={
                layout === "shorts_9_16" && previewKind === "overlay"
                  ? "relative mx-auto flex aspect-[9/16] max-h-[640px] w-full max-w-[360px] items-center justify-center overflow-hidden rounded-xl border border-[rgba(233,228,218,0.08)] bg-[#101215]"
                  : "relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-xl border border-[rgba(233,228,218,0.08)] bg-[#101215]"
              }
            >
              {previewDataUrl ? (
                <img
                  src={previewDataUrl}
                  alt="1v1 önizleme"
                  className="h-full w-full object-contain"
                />
              ) : (
                <div className="px-6 text-center text-xs text-[#6F6B64]">
                  {previewError
                    ? `Önizleme hatası: ${previewError}`
                    : "Sol ve sağ replay seçildiğinde canlı önizleme görünür"}
                </div>
              )}
            </div>

            {(left.context || right.context) && (
              <div className="flex flex-wrap items-center gap-4 border-t border-[rgba(233,228,218,0.08)] pt-3 font-mono text-xs tabular-nums text-[#A6A199]">
                <span>SR <strong className="font-medium text-[#E9E4DA]">{beatmapStats.starRating.toFixed(2)}★</strong></span>
                <span>BPM <strong className="font-medium text-[#E9E4DA]">{beatmapStats.bpm}</strong></span>
                <span>HP <strong className="font-medium text-[#E9E4DA]">{beatmapStats.hp}</strong></span>
                <span>OD <strong className="font-medium text-[#E9E4DA]">{beatmapStats.od}</strong></span>
                <span>AR <strong className="font-medium text-[#E9E4DA]">{beatmapStats.ar}</strong></span>
                <span>CS <strong className="font-medium text-[#E9E4DA]">{beatmapStats.cs}</strong></span>
              </div>
            )}
          </div>
        </div>
      </div>

      <DanserSettingsModal
        open={danserModalOpen}
        profileKey="versus"
        profileLabel="1v1 karşılaştırma"
        onClose={() => setDanserModalOpen(false)}
        onSaved={(next) => {
          setDanserOverrides(next);
          const sc = readCursorScale(next);
          setLeftCursorScale(sc);
          setRightCursorScale(sc);
        }}
      />
    </div>
  );
}
