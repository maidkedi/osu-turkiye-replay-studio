import type {
  PlaystyleInput,
  RenderContext,
  VersusAudioMode,
  VersusBackgroundPreset,
  VersusBeatmapStats,
  VersusLayout,
  VersusRenderContext,
  VersusResolution,
  VersusSide,
  VersusStatsSource
} from "@osu-render/contracts";

export const PLAYSTYLE_OPTIONS: Array<{ id: PlaystyleInput; label: string }> = [
  { id: "keyboard", label: "Klavye" },
  { id: "mouse", label: "Mouse" },
  { id: "tablet", label: "Tablet" },
  { id: "touch", label: "Dokunmatik" }
];

export const BACKGROUND_PRESET_OPTIONS: Array<{
  id: VersusBackgroundPreset;
  label: string;
}> = [
  { id: "osutr_default", label: "osu!türkiye Varsayılan" },
  { id: "osutr_red", label: "Kırmızı" },
  { id: "osutr_gray", label: "Gri" },
  { id: "osutr_white", label: "Beyaz" },
  { id: "beatmap_bg", label: "Harita Arka Planı (Bulanık)" },
  { id: "custom", label: "Özel Görsel" }
];

/** Vertical 1v1 stacks the players: left (P1) is on top, right (P2) at the bottom. */
export function versusSideLabel(layout: VersusLayout, side: VersusSide): string {
  const vertical = layout === "shorts_9_16";
  if (side === "left") return vertical ? "Üst oyuncu (P1)" : "Sol oyuncu (P1)";
  return vertical ? "Alt oyuncu (P2)" : "Sağ oyuncu (P2)";
}

export function audioModeLabel(option: { id: VersusAudioMode; label: string }, layout: VersusLayout): string {
  if (layout !== "shorts_9_16") return option.label;
  return option.id === "left" ? "Üst Oyuncu Sesi" : option.id === "right" ? "Alt Oyuncu Sesi" : option.label;
}

export const AUDIO_MODE_OPTIONS = [
  { id: "left" as const, label: "Sol Oyuncu Sesi" },
  { id: "right" as const, label: "Sağ Oyuncu Sesi" },
  { id: "stereo_hitsounds" as const, label: "Müzik Ortak + Stereo Hitsound (EZ Modu Hariç)" }
];

export const DEFAULT_VERSUS_AUDIO_MODE = "stereo_hitsounds" as const;

export const RESOLUTION_OPTIONS: Array<{ label: string; value: VersusResolution }> = [
  { label: "1080p 60fps", value: { width: 1920, height: 1080, fps: 60 } },
  { label: "1440p 60fps", value: { width: 2560, height: 1440, fps: 60 } }
];

export const SHORTS_RESOLUTION_OPTIONS: Array<{ label: string; value: VersusResolution }> = [
  { label: "1080×1920 60fps (Shorts)", value: { width: 1080, height: 1920, fps: 60 } },
  { label: "720×1280 60fps (Hızlı)", value: { width: 720, height: 1280, fps: 60 } }
];

export function formatReplayDateFromIso(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const yyyy = String(d.getUTCFullYear());
  return `${dd}/${mm}/${yyyy}`;
}

export function deriveVersusBeatmapStats(
  leftCtx: RenderContext | null,
  rightCtx: RenderContext | null,
  source: VersusStatsSource
): VersusBeatmapStats {
  const chosen = source === "right" ? rightCtx ?? leftCtx : leftCtx ?? rightCtx;
  if (!chosen) {
    return { starRating: 0, bpm: 0, cs: 4, ar: 5, od: 5, hp: 5, mods: [] };
  }
  return {
    starRating: chosen.beatmap.starRating,
    bpm: chosen.beatmap.bpm ?? 0,
    cs: chosen.beatmap.cs ?? 4,
    ar: chosen.beatmap.ar ?? 5,
    od: chosen.beatmap.od ?? 5,
    hp: chosen.beatmap.hp ?? 5,
    mods: source === "nomod" ? [] : chosen.score.mods
  };
}

export function buildVersusRenderContext(params: {
  leftContext: RenderContext;
  rightContext: RenderContext;
  leftReplayPath: string;
  rightReplayPath: string;
  leftSkinPath: string | null;
  rightSkinPath: string | null;
  leftPlaystyle: PlaystyleInput[];
  rightPlaystyle: PlaystyleInput[];
  leftDateText: string;
  rightDateText: string;
  statsSource: VersusStatsSource;
  backgroundPreset: VersusBackgroundPreset;
  customBackgroundPath: string | null;
  resolution: VersusResolution;
}): VersusRenderContext {
  return {
    left: {
      context: params.leftContext,
      replayPath: params.leftReplayPath,
      skinPath: params.leftSkinPath,
      playstyle: params.leftPlaystyle.length > 0 ? params.leftPlaystyle : ["keyboard", "mouse"],
      replayDateText: params.leftDateText
    },
    right: {
      context: params.rightContext,
      replayPath: params.rightReplayPath,
      skinPath: params.rightSkinPath,
      playstyle: params.rightPlaystyle.length > 0 ? params.rightPlaystyle : ["keyboard", "mouse"],
      replayDateText: params.rightDateText
    },
    statsSource: params.statsSource,
    beatmapStats: deriveVersusBeatmapStats(
      params.leftContext,
      params.rightContext,
      params.statsSource
    ),
    backgroundPreset: params.backgroundPreset,
    customBackgroundPath: params.customBackgroundPath,
    resolution: params.resolution
  };
}
