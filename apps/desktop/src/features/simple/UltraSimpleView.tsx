import { useCallback, useEffect, useRef, useState, type JSX } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Disc,
  FileAudio,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Loader2,
  LogOut,
  Palette,
  Play,
  RefreshCw,
  Sliders,
  Swords,
  X
} from "lucide-react";
import type {
  AppSettings,
  VersusAudioMode,
  VersusBackgroundPreset
} from "@osu-render/contracts";
import type { JobRecord } from "../../shared/ipc";
import { AvatarPicker } from "../avatar/AvatarPicker";
import { withManualAvatar } from "../avatar/avatar-helpers";
import { DropZoneCard } from "../dashboard/DropZoneCard";
import { DEFAULT_TIMING } from "../dashboard/defaults";
import { DanserSettingsModal } from "../danser/DanserSettingsModal";
import { resolveVersusProfile, type DanserProfiles } from "@osu-render/contracts";
import { VersusPlayerSettings } from "../versus/VersusPlayerSettings";
import { danserDefaults } from "../danser/danser-defaults";
import { LeaderboardControl } from "../danser/LeaderboardControl";
import { applyLeaderboardMode, readLeaderboardMode } from "../danser/leaderboard";
import { SkipIntroControl } from "../danser/SkipIntroControl";
import { applySkipIntro, readSkipIntro } from "../danser/skip-intro";
import { countOverrideLeaves } from "../danser/danser-helpers";
import {
  CursorSizeControl,
  applyCursorScale,
  readCursorScale
} from "../danser/CursorSizeControl";
import {
  AUDIO_MODE_OPTIONS,
  DEFAULT_VERSUS_AUDIO_MODE,
  BACKGROUND_PRESET_OPTIONS,
  buildVersusRenderContext,
  formatReplayDateFromIso
} from "../versus/versus-helpers";
import osutrLogo from "../../assets/osutr-logo.svg";
import { computeRemainingSeconds, formatEta } from "./eta";

export interface UltraSimpleViewProps {
  initialSettings: AppSettings;
  onExit: () => Promise<void> | void;
  onSettingsChange?: (settings: AppSettings) => void;
}

type RunPhase = "idle" | "preparing" | "running" | "completed" | "cancelled" | "failed";

export function UltraSimpleView({
  initialSettings,
  onExit,
  onSettingsChange
}: UltraSimpleViewProps): JSX.Element {
  // Mode toggle ("solo" | "versus") persisted across launches.
  const [simpleMode, setSimpleMode] = useState<"solo" | "versus">(
    initialSettings.ultraSimpleLastMode ?? "solo"
  );
  // 1v1 simple state
  const [rightReplayPath, setRightReplayPath] = useState<string | null>(null);
  const [rightOskFilePath, setRightOskFilePath] = useState<string | null>(null);
  const [rightSelectedSkinName, setRightSelectedSkinName] = useState<string>("");
  const [vsAudioMode, setVsAudioMode] = useState<VersusAudioMode>(DEFAULT_VERSUS_AUDIO_MODE);
  const [vsBgPreset, setVsBgPreset] = useState<VersusBackgroundPreset>("osutr_default");

  // Remember ONLY .osutpl paths across launches; replay & skin always reset.
  const [hudBundlePath, setHudBundlePath] = useState<string | null>(
    initialSettings.ultraSimpleLastHudBundlePath ?? null
  );
  const [thumbBundlePath, setThumbBundlePath] = useState<string | null>(
    initialSettings.ultraSimpleLastThumbnailBundlePath ?? null
  );
  const [replayPath, setReplayPath] = useState<string | null>(null);
  const [manualAvatarPath, setManualAvatarPath] = useState<string | null>(null);
  const [rightManualAvatarPath, setRightManualAvatarPath] = useState<string | null>(null);
  const [oszPath, setOszPath] = useState<string | null>(null);
  const [needsOsz, setNeedsOsz] = useState(false);

  const [oskFilePath, setOskFilePath] = useState<string | null>(null);
  const [selectedSkinName, setSelectedSkinName] = useState<string>("");
  const [availableSkins, setAvailableSkins] = useState<string[]>([]);
  const [loadingSkins, setLoadingSkins] = useState(false);

  const [phase, setPhase] = useState<RunPhase>("idle");
  const [percent, setPercent] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [outputDir, setOutputDir] = useState<string | null>(null);
  const [exiting, setExiting] = useState(false);
  const [danserModalOpen, setDanserModalOpen] = useState(false);

  const activeJobIdRef = useRef<string | null>(null);
  const startedAtMsRef = useRef<number | null>(null);
  const settingsRef = useRef<AppSettings>(initialSettings);

  useEffect(() => {
    settingsRef.current = initialSettings;
  }, [initialSettings]);

  const activeSkinPath = oskFilePath ?? (selectedSkinName.trim() || null);
  const activeRightSkinPath = rightOskFilePath ?? (rightSelectedSkinName.trim() || null);
  const isBusy = phase === "preparing" || phase === "running";
  const canStart =
    !isBusy &&
    (simpleMode === "versus"
      ? Boolean(replayPath) && Boolean(rightReplayPath)
      : Boolean(hudBundlePath) &&
        Boolean(thumbBundlePath) &&
        Boolean(replayPath) &&
        Boolean(activeSkinPath));
  const canQuickThumb =
    !isBusy &&
    (simpleMode === "versus"
      ? Boolean(replayPath) && Boolean(rightReplayPath)
      : Boolean(thumbBundlePath) && Boolean(replayPath));

  const handleToggleSimpleMode = useCallback(
    async (nextMode: "solo" | "versus"): Promise<void> => {
      setSimpleMode(nextMode);
      setErrorText(null);
      if (!window.osuStudio?.settings?.save) return;
      try {
        const saved = await window.osuStudio.settings.save({
          ...settingsRef.current,
          ultraSimpleLastMode: nextMode
        });
        settingsRef.current = saved;
        onSettingsChange?.(saved);
      } catch {
        // non-fatal
      }
    },
    [onSettingsChange]
  );

  const loadSkins = useCallback(async (): Promise<void> => {
    if (!window.osuStudio?.osu?.listSkins) return;
    setLoadingSkins(true);
    try {
      const list = await window.osuStudio.osu.listSkins();
      setAvailableSkins(list);
    } catch {
      setAvailableSkins([]);
    } finally {
      setLoadingSkins(false);
    }
  }, []);

  useEffect(() => {
    void loadSkins();
  }, [loadSkins]);

  const persistBundlePaths = useCallback(
    async (nextHud: string | null, nextThumb: string | null): Promise<void> => {
      if (!window.osuStudio?.settings?.save) return;
      try {
        const updated: AppSettings = {
          ...settingsRef.current,
          ultraSimpleLastHudBundlePath: nextHud,
          ultraSimpleLastThumbnailBundlePath: nextThumb
        };
        const saved = await window.osuStudio.settings.save(updated);
        settingsRef.current = saved;
        onSettingsChange?.(saved);
      } catch {
        // Non-fatal persistence error; current session still works.
      }
    },
    [onSettingsChange]
  );

  // Subscribe to job updates for the active simple-mode job.
  useEffect(() => {
    if (!window.osuStudio?.jobs?.onUpdate) return;
    const unsubscribe = window.osuStudio.jobs.onUpdate((job: JobRecord) => {
      if (!activeJobIdRef.current || job.jobId !== activeJobIdRef.current) {
        return;
      }
      setPercent(Math.max(0, Math.min(100, job.percent)));
      if (job.startedAt) {
        const parsed = Date.parse(job.startedAt);
        if (Number.isFinite(parsed)) {
          startedAtMsRef.current = parsed;
        }
      }
      if (job.status === "completed") {
        setPhase("completed");
        setPercent(100);
        setOutputDir(job.manifest ? job.outputDir : job.outputDir);
        activeJobIdRef.current = null;
      } else if (job.status === "cancelled") {
        setPhase("cancelled");
        setErrorText("İşlem iptal edildi.");
        activeJobIdRef.current = null;
      } else if (job.status === "failed") {
        setPhase("failed");
        setErrorText(job.error || job.message || "Render başarısız oldu.");
        activeJobIdRef.current = null;
      } else {
        setPhase("running");
      }
    });
    return () => {
      unsubscribe();
    };
  }, []);

  // Tick elapsedMs every second while a render is running so ETA counts down smoothly.
  useEffect(() => {
    if (!isBusy) return;
    const timer = window.setInterval(() => {
      if (startedAtMsRef.current !== null) {
        setElapsedMs(Math.max(0, Date.now() - startedAtMsRef.current));
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isBusy]);

  const handleSelectHudBundle = useCallback(
    async (filePath: string): Promise<void> => {
      setErrorText(null);
      try {
        const info = await window.osuStudio.templates.inspectBundle(filePath);
        if (!info) return;
        if (info.manifest.purpose !== "video_overlay") {
          setErrorText("Seçilen .osutpl bir HUD paketi değil (Thumbnail seçildi).");
          return;
        }
        setHudBundlePath(filePath);
        await persistBundlePaths(filePath, thumbBundlePath);
      } catch (err) {
        setErrorText(`HUD paketi okunamadı: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [persistBundlePaths, thumbBundlePath]
  );

  const handleSelectThumbBundle = useCallback(
    async (filePath: string): Promise<void> => {
      setErrorText(null);
      try {
        const info = await window.osuStudio.templates.inspectBundle(filePath);
        if (!info) return;
        if (info.manifest.purpose !== "thumbnail") {
          setErrorText("Seçilen .osutpl bir Thumbnail paketi değil (HUD seçildi).");
          return;
        }
        setThumbBundlePath(filePath);
        await persistBundlePaths(hudBundlePath, filePath);
      } catch (err) {
        setErrorText(`Thumbnail paketi okunamadı: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [hudBundlePath, persistBundlePaths]
  );

  const handleStart = useCallback(async (): Promise<void> => {
    if (simpleMode === "versus") {
      if (!replayPath || !rightReplayPath) return;
      setPhase("preparing");
      setPercent(2);
      setElapsedMs(0);
      setErrorText(null);
      setOutputDir(null);
      startedAtMsRef.current = Date.now();
      activeJobIdRef.current = null;
      try {
        const [leftRes, rightRes] = await Promise.all([
          window.osuStudio.osu.resolveReplay({
            replayPath,
            oszPath,
            skinPath: activeSkinPath,
            ppRulesetMode: "auto"
          }),
          window.osuStudio.osu.resolveReplay({
            replayPath: rightReplayPath,
            oszPath,
            skinPath: activeRightSkinPath,
            ppRulesetMode: "auto"
          })
        ]);
        if (leftRes.beatmapFound === false || rightRes.beatmapFound === false) {
          setNeedsOsz(true);
          setPhase("failed");
          setPercent(0);
          setErrorText("Harita otomatik bulunamadı. Lütfen aşağıdan .osz dosyasını seçip tekrar Başla'ya basın.");
          return;
        }
        setNeedsOsz(false);
        setPercent(12);
        setErrorText([...new Set([...leftRes.warnings, ...rightRes.warnings])].join(" ") || null);
        const vsCtx = buildVersusRenderContext({
          leftContext: withManualAvatar(leftRes.context, manualAvatarPath),
          rightContext: withManualAvatar(rightRes.context, rightManualAvatarPath),
          leftReplayPath: replayPath,
          rightReplayPath,
          leftSkinPath: activeSkinPath,
          rightSkinPath: activeRightSkinPath,
          leftPlaystyle: leftRes.context.player.playstyle ?? ["keyboard", "mouse"],
          rightPlaystyle: rightRes.context.player.playstyle ?? ["keyboard", "mouse"],
          leftDateText: formatReplayDateFromIso(leftRes.context.score.playedAt),
          rightDateText: formatReplayDateFromIso(rightRes.context.score.playedAt),
          statsSource: "left",
          backgroundPreset: vsBgPreset,
          customBackgroundPath: null,
          resolution: { width: 1920, height: 1080, fps: 60 }
        });
        const job = await window.osuStudio.jobs.enqueueVersus({
          leftReplayPath: replayPath,
          rightReplayPath,
          leftSkinPath: activeSkinPath,
          rightSkinPath: activeRightSkinPath,
          osuFilePath: leftRes.extractedOsuPath ?? rightRes.extractedOsuPath,
          audioMode: vsAudioMode,
          statsSource: "left",
          backgroundPreset: vsBgPreset,
          customBackgroundPath: null,
          resolution: { width: 1920, height: 1080, fps: 60 },
          ppRulesetMode: "auto",
          leftDanserOverrides: resolveVersusProfile(settingsRef.current.danserProfiles, "landscape_16_9", "left"),
          rightDanserOverrides: resolveVersusProfile(settingsRef.current.danserProfiles, "landscape_16_9", "right"),
          contextOverride: vsCtx
        });
        activeJobIdRef.current = job.jobId;
        setOutputDir(job.outputDir);
        setPhase("running");
      } catch (err) {
        activeJobIdRef.current = null;
        setPhase("failed");
        setPercent(0);
        setErrorText(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    if (!hudBundlePath || !thumbBundlePath || !replayPath || !activeSkinPath) {
      return;
    }

    setPhase("preparing");
    setPercent(2);
    setElapsedMs(0);
    setErrorText(null);
    setOutputDir(null);
    startedAtMsRef.current = Date.now();
    activeJobIdRef.current = null;

    try {
      // 1. Validate & import both .osutpl bundles safely (never overwrites built-ins).
      const hudInspect = await window.osuStudio.templates.inspectBundle(hudBundlePath);
      if (!hudInspect || hudInspect.manifest.purpose !== "video_overlay") {
        throw new Error("HUD .osutpl dosyası geçerli değil veya bulunamadı.");
      }
      const thumbInspect = await window.osuStudio.templates.inspectBundle(thumbBundlePath);
      if (!thumbInspect || thumbInspect.manifest.purpose !== "thumbnail") {
        throw new Error("Thumbnail .osutpl dosyası geçerli değil veya bulunamadı.");
      }

      const [hudImported, thumbImported] = await Promise.all([
        window.osuStudio.templates.importBundle({
          bundlePath: hudBundlePath,
          conflictMode: "clone"
        }),
        window.osuStudio.templates.importBundle({
          bundlePath: thumbBundlePath,
          conflictMode: "clone"
        })
      ]);
      setPercent(8);

      // 2. Resolve replay (osu!.db -> Songs -> mirror).
      const resolved = await window.osuStudio.osu.resolveReplay({
        replayPath,
        oszPath,
        skinPath: activeSkinPath,
        ppRulesetMode: "auto"
      });

      if (resolved.beatmapFound === false) {
        setNeedsOsz(true);
        setPhase("failed");
        setPercent(0);
        setErrorText("Harita otomatik bulunamadı. Lütfen aşağıdan .osz dosyasını seçip tekrar Başla'ya basın.");
        return;
      }

      setNeedsOsz(false);
      setPercent(12);
      setErrorText(resolved.warnings.join(" ") || null);

      // 3. Enqueue full render job.
      const job = await window.osuStudio.jobs.enqueue({
        replayPath,
        oszPath,
        osuFilePath: resolved.extractedOsuPath,
        skinPath: activeSkinPath,
        customMessage: "",
        profileOverride: null,
        ppRulesetMode: "auto",
        contextOverride: withManualAvatar(resolved.context, manualAvatarPath),
        hudTemplateId: hudImported.template.id,
        thumbnailTemplateId: thumbImported.template.id,
        timing: DEFAULT_TIMING,
        danserOverrides: settingsRef.current.danserProfiles?.solo
      });

      activeJobIdRef.current = job.jobId;
      setOutputDir(job.outputDir);
      setPhase("running");
    } catch (err) {
      activeJobIdRef.current = null;
      setPhase("failed");
      setPercent(0);
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  }, [
    activeRightSkinPath,
    activeSkinPath,
    hudBundlePath,
    manualAvatarPath,
    oszPath,
    replayPath,
    rightManualAvatarPath,
    rightReplayPath,
    simpleMode,
    thumbBundlePath,
    vsAudioMode,
    vsBgPreset
  ]);

  const handleQuickThumbnail = useCallback(async (): Promise<void> => {
    if (simpleMode === "versus") {
      if (!replayPath || !rightReplayPath) return;
      setPhase("preparing");
      setPercent(10);
      setElapsedMs(0);
      setErrorText(null);
      setOutputDir(null);
      startedAtMsRef.current = Date.now();
      activeJobIdRef.current = null;
      try {
        const [leftRes, rightRes] = await Promise.all([
          window.osuStudio.osu.resolveReplay({ replayPath, oszPath, ppRulesetMode: "auto" }),
          window.osuStudio.osu.resolveReplay({ replayPath: rightReplayPath, oszPath, ppRulesetMode: "auto" })
        ]);
        if (leftRes.beatmapFound === false || rightRes.beatmapFound === false) {
          setNeedsOsz(true);
          setPhase("failed");
          setPercent(0);
          setErrorText("Harita otomatik bulunamadı. Lütfen aşağıdan .osz dosyasını seçip tekrar deneyin.");
          return;
        }
        setNeedsOsz(false);
        setPercent(70);
        setErrorText([...new Set([...leftRes.warnings, ...rightRes.warnings])].join(" ") || null);
        const vsCtx = buildVersusRenderContext({
          leftContext: withManualAvatar(leftRes.context, manualAvatarPath),
          rightContext: withManualAvatar(rightRes.context, rightManualAvatarPath),
          leftReplayPath: replayPath,
          rightReplayPath,
          leftSkinPath: null,
          rightSkinPath: null,
          leftPlaystyle: leftRes.context.player.playstyle ?? ["keyboard", "mouse"],
          rightPlaystyle: rightRes.context.player.playstyle ?? ["keyboard", "mouse"],
          leftDateText: formatReplayDateFromIso(leftRes.context.score.playedAt),
          rightDateText: formatReplayDateFromIso(rightRes.context.score.playedAt),
          statsSource: "left",
          backgroundPreset: vsBgPreset,
          customBackgroundPath: null,
          resolution: { width: 1920, height: 1080, fps: 60 }
        });
        const exported = await window.osuStudio.composer.exportVersusThumbnail({ context: vsCtx });
        if (!exported) {
          setPhase("idle");
          setPercent(0);
          return;
        }
        const outFolder = exported.filePath.replace(/[\\/][^\\/]+$/, "");
        setOutputDir(outFolder || settingsRef.current.outputDir);
        setPercent(100);
        setPhase("completed");
      } catch (err) {
        setPhase("failed");
        setPercent(0);
        setErrorText(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    if (!thumbBundlePath || !replayPath) return;

    setPhase("preparing");
    setPercent(10);
    setElapsedMs(0);
    setErrorText(null);
    setOutputDir(null);
    startedAtMsRef.current = Date.now();
    activeJobIdRef.current = null;

    try {
      const thumbInspect = await window.osuStudio.templates.inspectBundle(thumbBundlePath);
      if (!thumbInspect || thumbInspect.manifest.purpose !== "thumbnail") {
        throw new Error("Thumbnail .osutpl dosyası geçerli değil veya bulunamadı.");
      }

      const thumbImported = await window.osuStudio.templates.importBundle({
        bundlePath: thumbBundlePath,
        conflictMode: "clone"
      });
      setPercent(30);

      const resolved = await window.osuStudio.osu.resolveReplay({
        replayPath,
        oszPath,
        skinPath: null,
        ppRulesetMode: "auto"
      });

      if (resolved.beatmapFound === false) {
        setNeedsOsz(true);
        setPhase("failed");
        setPercent(0);
        setErrorText("Harita otomatik bulunamadı. Lütfen aşağıdan .osz dosyasını seçip tekrar deneyin.");
        return;
      }

      setNeedsOsz(false);
      setPercent(75);
      setErrorText(resolved.warnings.join(" ") || null);

      const exported = await window.osuStudio.composer.exportImage({
        template: thumbImported.template,
        context: withManualAvatar(resolved.context, manualAvatarPath),
        format: "png"
      });

      const outFolder = exported.filePath.replace(/[\\/][^\\/]+$/, "");
      setOutputDir(outFolder || settingsRef.current.outputDir);
      setPercent(100);
      setPhase("completed");
    } catch (err) {
      setPhase("failed");
      setPercent(0);
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  }, [
    manualAvatarPath,
    oszPath,
    replayPath,
    rightManualAvatarPath,
    rightReplayPath,
    simpleMode,
    thumbBundlePath,
    vsBgPreset
  ]);

  const handleCancel = useCallback(async (): Promise<void> => {
    const jobId = activeJobIdRef.current;
    if (!jobId) return;
    try {
      await window.osuStudio.jobs.cancel(jobId);
    } catch {
      // ignore
    }
  }, []);

  const handleOpenOutput = useCallback(async (): Promise<void> => {
    try {
      await window.osuStudio.jobs.openOutputDir(outputDir ?? settingsRef.current.outputDir);
    } catch {
      // ignore
    }
  }, [outputDir]);

  const handleExitClick = useCallback(async (): Promise<void> => {
    setExiting(true);
    try {
      await onExit();
    } finally {
      setExiting(false);
    }
  }, [onExit]);

  const remainingSeconds =
    phase === "completed"
      ? 0
      : isBusy
        ? computeRemainingSeconds(percent, elapsedMs)
        : null;

  const barColorClass =
    phase === "completed"
      ? "bg-[#4CC38A]"
      : phase === "failed" || phase === "cancelled"
        ? "bg-[#E5484D]"
        : "bg-[#E41B42]";

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#141619] text-[#E9E4DA]">
      {/* Minimal Top Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-[rgba(233,228,218,0.08)] bg-[#101215] px-5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={exiting}
            onClick={() => void handleExitClick()}
            className="studio-btn-ghost h-8 px-2.5 text-xs"
          >
            {exiting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <LogOut className="h-3.5 w-3.5" strokeWidth={1.5} />
            )}
            <span>Moddan çık</span>
          </button>
          <span className="h-4 w-px bg-[rgba(233,228,218,0.1)]" />
          <div className="hidden items-center gap-2 sm:flex">
            <img src={osutrLogo} alt="osu!türkiye" className="h-5 w-5 object-contain" />
            <span className="text-xs font-medium text-[#A6A199]">Aşırı basit mod</span>
          </div>
        </div>

        <div className="inline-flex rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] p-0.5">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleToggleSimpleMode("solo")}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors duration-150 ${
              simpleMode === "solo"
                ? "bg-[#E9E4DA] text-[#141619]"
                : "text-[#A6A199] hover:text-[#E9E4DA]"
            }`}
          >
            Tekli
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleToggleSimpleMode("versus")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors duration-150 ${
              simpleMode === "versus"
                ? "bg-[#E9E4DA] text-[#141619]"
                : "text-[#A6A199] hover:text-[#E9E4DA]"
            }`}
          >
            <Swords className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span>1v1</span>
          </button>
        </div>

        <button
          type="button"
          disabled={isBusy}
          onClick={() => setDanserModalOpen(true)}
          className="studio-btn-secondary h-8 px-3 text-xs"
        >
          <Sliders className="h-3.5 w-3.5 text-[#A6A199]" strokeWidth={1.5} />
          <span>Danser</span>
          {(() => {
            const profiles = settingsRef.current.danserProfiles;
            const counts = (
              simpleMode === "versus"
                ? (["left", "right"] as const).map((side) => resolveVersusProfile(profiles, "landscape_16_9", side))
                : [profiles?.solo]
            ).map(countOverrideLeaves);
            return counts.some((n) => n > 0) ? (
              <span className="font-mono text-[11px] tabular-nums text-[#E9E4DA]">{counts.join(" / ")}</span>
            ) : null;
          })()}
        </button>
      </header>

      {/* Main Centered Dropzones */}
      <main className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-6 py-8">
        <div className="w-full max-w-3xl space-y-5">
          {simpleMode === "versus" ? (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <DropZoneCard
                  title="Sol Oyuncu Replay"
                  extensionLabel=".osr"
                  required
                  filePath={replayPath}
                  acceptExtensions={[".osr"]}
                  dialogTitle="Sol Oyuncu Replay (.osr)"
                  dialogFilters={[{ name: "osu! Replay", extensions: ["osr"] }]}
                  icon={<Disc className="h-4 w-4" />}
                  placeholder="Sol .osr bırakın veya seçin"
                  busy={isBusy}
                  onSelect={(p) => {
                    if (replayPath && replayPath !== p) setManualAvatarPath(null);
                    setReplayPath(p);
                    setNeedsOsz(false);
                    setErrorText(null);
                  }}
                  onClear={() => {
                    setReplayPath(null);
                    setManualAvatarPath(null);
                  }}
                  footer={
                    <AvatarPicker
                      manualAvatarPath={manualAvatarPath}
                      disabled={isBusy}
                      onChange={setManualAvatarPath}
                    />
                  }
                />
                <DropZoneCard
                  title="Sol Oyuncu Skin"
                  extensionLabel=".osk"
                  filePath={oskFilePath}
                  acceptExtensions={[".osk", ".zip"]}
                  dialogTitle="Sol Oyuncu Skin (.osk)"
                  dialogFilters={[{ name: "osu! Skin", extensions: ["osk", "zip"] }]}
                  icon={<Palette className="h-4 w-4" />}
                  placeholder="Varsayılan veya .osk"
                  busy={isBusy}
                  onSelect={(p) => {
                    setOskFilePath(p);
                    setSelectedSkinName("");
                  }}
                  onClear={() => setOskFilePath(null)}
                  footer={
                    <select
                      value={selectedSkinName}
                      disabled={isBusy}
                      onChange={(e) => {
                        setSelectedSkinName(e.target.value);
                        if (e.target.value) setOskFilePath(null);
                      }}
                      title={selectedSkinName || "Varsayılan skin"}
                      className="studio-select h-7 w-full min-w-0 flex-1"
                    >
                      <option value="">Varsayılan skin</option>
                      {availableSkins.map((skin) => (
                        <option key={skin} value={skin}>
                          {skin}
                        </option>
                      ))}
                    </select>
                  }
                />

                <DropZoneCard
                  title="Sağ oyuncu replay"
                  extensionLabel=".osr"
                  required
                  filePath={rightReplayPath}
                  acceptExtensions={[".osr"]}
                  dialogTitle="Sağ Oyuncu Replay (.osr)"
                  dialogFilters={[{ name: "osu! Replay", extensions: ["osr"] }]}
                  icon={<Disc className="h-4 w-4" strokeWidth={1.5} />}
                  placeholder="Sağ .osr bırakın veya seçin"
                  busy={isBusy}
                  onSelect={(p) => {
                    if (rightReplayPath && rightReplayPath !== p) setRightManualAvatarPath(null);
                    setRightReplayPath(p);
                    setNeedsOsz(false);
                    setErrorText(null);
                  }}
                  onClear={() => {
                    setRightReplayPath(null);
                    setRightManualAvatarPath(null);
                  }}
                  footer={
                    <AvatarPicker
                      manualAvatarPath={rightManualAvatarPath}
                      disabled={isBusy}
                      onChange={setRightManualAvatarPath}
                    />
                  }
                />
                <DropZoneCard
                  title="Sağ oyuncu skin"
                  extensionLabel=".osk"
                  filePath={rightOskFilePath}
                  acceptExtensions={[".osk", ".zip"]}
                  dialogTitle="Sağ Oyuncu Skin (.osk)"
                  dialogFilters={[{ name: "osu! Skin", extensions: ["osk", "zip"] }]}
                  icon={<Palette className="h-4 w-4" strokeWidth={1.5} />}
                  placeholder="Varsayılan veya .osk"
                  busy={isBusy}
                  onSelect={(p) => {
                    setRightOskFilePath(p);
                    setRightSelectedSkinName("");
                  }}
                  onClear={() => setRightOskFilePath(null)}
                  footer={
                    <select
                      value={rightSelectedSkinName}
                      disabled={isBusy}
                      onChange={(e) => {
                        setRightSelectedSkinName(e.target.value);
                        if (e.target.value) setRightOskFilePath(null);
                      }}
                      title={rightSelectedSkinName || "Varsayılan skin"}
                      className="studio-select h-7 w-full min-w-0 flex-1"
                    >
                      <option value="">Varsayılan skin</option>
                      {availableSkins.map((skin) => (
                        <option key={skin} value={skin}>
                          {skin}
                        </option>
                      ))}
                    </select>
                  }
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <select
                  value={vsAudioMode}
                  disabled={isBusy}
                  onChange={(e) => setVsAudioMode(e.target.value as VersusAudioMode)}
                  className="studio-select h-9 bg-[#1B1F23]"
                >
                  {AUDIO_MODE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      Ses: {opt.label}
                    </option>
                  ))}
                </select>
                <select
                  value={vsBgPreset}
                  disabled={isBusy}
                  onChange={(e) => setVsBgPreset(e.target.value as VersusBackgroundPreset)}
                  className="studio-select h-9 bg-[#1B1F23]"
                >
                  {BACKGROUND_PRESET_OPTIONS.filter((b) => b.id !== "custom").map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      Arka Plan: {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <DropZoneCard
              title="HUD Paketi"
              extensionLabel=".osutpl"
              required
              filePath={hudBundlePath}
              acceptExtensions={[".osutpl", ".zip"]}
              dialogTitle="HUD .osutpl Paketi Seç"
              dialogFilters={[{ name: "osu! Şablon Paketi", extensions: ["osutpl", "zip"] }]}
              icon={<Layers className="h-4 w-4" />}
              placeholder="HUD .osutpl bırakın veya seçin"
              busy={isBusy}
              onSelect={(p) => void handleSelectHudBundle(p)}
              onClear={() => {
                setHudBundlePath(null);
                void persistBundlePaths(null, thumbBundlePath);
              }}
            />

            <DropZoneCard
              title="Thumbnail Paketi"
              extensionLabel=".osutpl"
              required
              filePath={thumbBundlePath}
              acceptExtensions={[".osutpl", ".zip"]}
              dialogTitle="Thumbnail .osutpl Paketi Seç"
              dialogFilters={[{ name: "osu! Şablon Paketi", extensions: ["osutpl", "zip"] }]}
              icon={<ImageIcon className="h-4 w-4" />}
              placeholder="Thumbnail .osutpl bırakın veya seçin"
              busy={isBusy}
              onSelect={(p) => void handleSelectThumbBundle(p)}
              onClear={() => {
                setThumbBundlePath(null);
                void persistBundlePaths(hudBundlePath, null);
              }}
            />

            <DropZoneCard
              title="Replay Dosyası"
              extensionLabel=".osr"
              required
              filePath={replayPath}
              acceptExtensions={[".osr"]}
              dialogTitle="osu! Replay (.osr) Seç"
              dialogFilters={[{ name: "osu! Replay", extensions: ["osr"] }]}
              icon={<Disc className="h-4 w-4" />}
              placeholder=".osr dosyasını bırakın veya seçin"
              busy={isBusy}
              onSelect={(p) => {
                if (replayPath && replayPath !== p) setManualAvatarPath(null);
                setReplayPath(p);
                setNeedsOsz(false);
                setOszPath(null);
                setErrorText(null);
              }}
              onClear={() => {
                setReplayPath(null);
                setManualAvatarPath(null);
                setNeedsOsz(false);
                setOszPath(null);
              }}
              footer={
                <AvatarPicker
                  manualAvatarPath={manualAvatarPath}
                  disabled={isBusy}
                  onChange={setManualAvatarPath}
                />
              }
            />

            <DropZoneCard
              title="Skin"
              extensionLabel=".osk"
              required
              filePath={oskFilePath}
              acceptExtensions={[".osk", ".zip"]}
              dialogTitle="osu! Skin (.osk) Seç"
              dialogFilters={[{ name: "osu! Skin Paketi", extensions: ["osk", "zip"] }]}
              icon={<Palette className="h-4 w-4" />}
              placeholder=".osk bırakın veya alttan skin seçin"
              busy={isBusy}
              onSelect={(p) => {
                setOskFilePath(p);
                setSelectedSkinName("");
              }}
              onClear={() => setOskFilePath(null)}
              footer={
                <div className="flex min-w-0 items-center gap-2">
                  <select
                    value={selectedSkinName}
                    disabled={isBusy}
                    onChange={(e) => {
                      setSelectedSkinName(e.target.value);
                      if (e.target.value) setOskFilePath(null);
                    }}
                    title={
                      selectedSkinName ||
                      (oskFilePath ? "Özel .osk seçili" : "Kurulu skin seçin (zorunlu)")
                    }
                    aria-label="Kurulu skin seç"
                    className="studio-select h-7 w-full min-w-0 flex-1"
                  >
                    <option value="">
                      {oskFilePath ? "Özel .osk seçili" : "Kurulu skin seçin (zorunlu)"}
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
                    disabled={loadingSkins || isBusy}
                    title="Skin listesini yenile"
                    className="studio-btn-secondary h-7 w-7 shrink-0 p-0"
                  >
                    <RefreshCw className={loadingSkins ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} strokeWidth={1.5} />
                  </button>
                </div>
              }
            />
            </div>
          )}

          {/* Temporary .osz fallback shown ONLY when automatic beatmap lookup fails */}
          {needsOsz && (
            <DropZoneCard
              title="Eksik beatmap paketi"
              extensionLabel=".osz"
              required
              filePath={oszPath}
              acceptExtensions={[".osz"]}
              dialogTitle="osu! Beatmap (.osz) Seç"
              dialogFilters={[{ name: "osu! Beatmap Paketi", extensions: ["osz"] }]}
              icon={<FileAudio className="h-4 w-4" strokeWidth={1.5} />}
              placeholder="Harita bulunamadı · .osz bırakın"
              busy={isBusy}
              onSelect={(p) => {
                setOszPath(p);
                setErrorText(null);
              }}
              onClear={() => setOszPath(null)}
            />
          )}

          {errorText && (
            <div className="flex items-start gap-2 rounded-lg border border-[#E5484D]/30 bg-[#E5484D]/10 px-3.5 py-2.5 text-xs text-[#E9E4DA]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#E5484D]" strokeWidth={1.5} />
              <span className="flex-1">{errorText}</span>
              <button
                type="button"
                onClick={() => setErrorText(null)}
                className="text-[#A6A199] hover:text-[#E9E4DA]"
                aria-label="Hata mesajını kapat"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.5} />
              </button>
            </div>
          )}

          {(() => {
            const currentProfile = settingsRef.current.danserProfiles?.solo;
            const saveProfiles = (danserProfiles: DanserProfiles) => {
              const updated: AppSettings = { ...settingsRef.current, danserProfiles };
              settingsRef.current = updated;
              onSettingsChange?.(updated);
              void window.osuStudio.settings.save(updated).catch(() => {});
            };
            const saveProfile = (solo: Record<string, unknown>) =>
              saveProfiles({ versus: {}, ...settingsRef.current.danserProfiles, solo });
            if (simpleMode === "versus") {
              return (
                <div className="rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] px-4 py-3">
                  <VersusPlayerSettings
                    profiles={settingsRef.current.danserProfiles}
                    layout="landscape_16_9"
                    disabled={isBusy}
                    onChange={(update) => saveProfiles(update(settingsRef.current.danserProfiles))}
                  />
                </div>
              );
            }
            return (
              <div className="rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] px-4 py-3">
                <CursorSizeControl
                  label="İmleç boyutu (Standard)"
                  compact
                  value={readCursorScale(currentProfile, danserDefaults("solo"))}
                  defaultValue={readCursorScale(undefined, danserDefaults("solo"))}
                  onChange={(nextScale) => saveProfile(applyCursorScale(currentProfile, nextScale))}
                />
                <div className="mt-3">
                  <LeaderboardControl
                    value={readLeaderboardMode(currentProfile, danserDefaults("solo"))}
                    disabled={isBusy}
                    onChange={(mode) => saveProfile(applyLeaderboardMode(currentProfile, mode))}
                  />
                </div>
                <div className="mt-3">
                  <SkipIntroControl
                    value={readSkipIntro(currentProfile, danserDefaults("solo"))}
                    disabled={isBusy}
                    onChange={(skip) => saveProfile(applySkipIntro(currentProfile, skip))}
                  />
                </div>
              </div>
            );
          })()}

          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              disabled={!canQuickThumb}
              onClick={() => void handleQuickThumbnail()}
              className="studio-btn-secondary h-11 px-6 text-sm"
            >
              {isBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ImageIcon className="h-4 w-4 text-[#A6A199]" strokeWidth={1.5} />
              )}
              <span>{simpleMode === "versus" ? "Sadece 1v1 thumbnail" : "Sadece thumbnail"}</span>
            </button>

            <button
              type="button"
              disabled={!canStart}
              onClick={() => void handleStart()}
              className="studio-btn-primary h-11 min-w-52 px-8 text-sm"
            >
              {isBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Play className="h-4 w-4 fill-current" />
              )}
              <span>{isBusy ? "İşleniyor" : "Başla"}</span>
            </button>
          </div>
        </div>
      </main>

      {/* Bottom Bar: Loading Bar + ETA */}
      <footer className="shrink-0 border-t border-[rgba(233,228,218,0.08)] bg-[#101215] px-6 py-4">
        <div className="mx-auto flex w-full max-w-4xl items-center gap-4">
          <div className="min-w-0 flex-1">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#23292E]">
              <div
                className={`h-full rounded-full transition-[width,background-color] duration-300 ${barColorClass}`}
                style={{ width: `${Math.max(0, Math.min(100, percent))}%` }}
              />
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-3 text-xs tabular-nums">
            {phase === "completed" ? (
              <>
                <span className="inline-flex items-center gap-1.5 font-medium text-[#4CC38A]">
                  <CheckCircle2 className="h-4 w-4" strokeWidth={1.5} />
                  Tamamlandı · 100%
                </span>
                <button
                  type="button"
                  onClick={() => void handleOpenOutput()}
                  className="studio-btn-secondary h-7 px-3 text-xs"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-[#A6A199]" strokeWidth={1.5} />
                  <span>Klasörü aç</span>
                </button>
              </>
            ) : isBusy ? (
              <>
                <span className="inline-flex items-center gap-1.5 font-mono text-[#E9E4DA]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#E41B42]" />
                  {Math.round(percent)}%
                </span>
                <span className="text-[#A6A199]">
                  ETA <strong className="font-mono font-medium text-[#E9E4DA]">{formatEta(remainingSeconds)}</strong>
                </span>
                <button
                  type="button"
                  disabled={phase !== "running"}
                  onClick={() => void handleCancel()}
                  className="studio-btn-secondary h-7 px-2.5 text-[11px] hover:border-[#E5484D]/50 hover:text-[#E5484D]"
                >
                  İptal
                </button>
              </>
            ) : (
              <span className="font-mono text-[#6F6B64]">ETA —</span>
            )}
          </div>
        </div>
      </footer>

      <DanserSettingsModal
        open={danserModalOpen}
        target={simpleMode === "versus" ? "landscape_16_9" : "solo"}
        profileLabel={simpleMode === "versus" ? "1v1 yatay" : "Tekli Render"}
        onClose={() => setDanserModalOpen(false)}
        onSaved={(danserProfiles) => {
          const updated: AppSettings = { ...settingsRef.current, danserProfiles };
          settingsRef.current = updated;
          onSettingsChange?.(updated);
        }}
      />
    </div>
  );
}
