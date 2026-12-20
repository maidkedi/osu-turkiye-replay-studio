import type { OsuGrade, RenderContext } from "@osu-render/contracts";
import type { TimingOverrides } from "../../shared/ipc";

export const OSU_GRADES: readonly OsuGrade[] = [
  "SSH",
  "SS",
  "SH",
  "S",
  "A",
  "B",
  "C",
  "D"
] as const;

export const COMMON_MODS = [
  "EZ",
  "NF",
  "HT",
  "HD",
  "DT",
  "NC",
  "HR",
  "FL",
  "SD",
  "PF",
  "SO",
  "RX",
  "AP",
  "V2"
] as const;

const MOD_BITFLAGS: Record<string, number> = {
  NF: 1,
  EZ: 2,
  TD: 4,
  HD: 8,
  HR: 16,
  SD: 32,
  DT: 64,
  RX: 128,
  HT: 256,
  NC: 512,
  FL: 1024,
  AT: 2048,
  SO: 4096,
  AP: 8192,
  PF: 16384,
  V2: 536870912
};

export function computeModsBitmask(mods: readonly string[]): number {
  let mask = 0;
  for (const raw of mods) {
    const mod = raw.trim().toUpperCase();
    if (!mod || mod === "NM" || mod === "NOMOD") continue;
    if (mod === "NC") {
      mask |= MOD_BITFLAGS.NC | MOD_BITFLAGS.DT;
      continue;
    }
    if (mod === "PF") {
      mask |= MOD_BITFLAGS.PF | MOD_BITFLAGS.SD;
      continue;
    }
    const flag = MOD_BITFLAGS[mod];
    if (flag !== undefined) {
      mask |= flag;
    }
  }
  return mask >>> 0;
}

export const DEFAULT_TIMING: TimingOverrides = {
  fadeInStart: 2.0,
  resultsBeforeEndOffset: 6.0,
  fadeInDuration: 0.45,
  fadeOutDuration: 0.45,
  showResultsScreen: true
};

export function createInitialRenderContext(): RenderContext {
  return {
    player: {
      userId: 7562902,
      username: "mrekk",
      avatarPath: null,
      countryCode: "AU",
      globalRank: 1,
      countryRank: 1
    },
    beatmap: {
      md5: "00000000000000000000000000000000",
      beatmapId: 1762730,
      beatmapSetId: 842412,
      artist: "xi",
      title: "FREEDOM DiVE",
      version: "FOUR DIMENSIONS",
      creator: "Nakagawa-Kanon",
      backgroundPath: null,
      starRating: 9.84,
      osuFilePath: "sample.osu"
    },
    score: {
      mods: ["HD", "DT"],
      modsBitmask: computeModsBitmask(["HD", "DT"]),
      accuracy: 99.12,
      pp: 1428,
      maxCombo: 2385,
      n300: 1965,
      n100: 18,
      n50: 0,
      nMiss: 0,
      grade: "SH",
      totalScore: 148290410,
      ppEngine: "rosu-pp-202607",
      ruleset: "stable",
      ppRulesetMode: "auto",
      apiScorePp: null
    },
    custom: {
      message: "",
      skinPath: null,
      profileOverride: null
    }
  };
}

export function getBaseName(filePath: string | null | undefined): string {
  if (!filePath) return "";
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function buildExportSlug(context: RenderContext): string {
  const raw = `${context.player.username}_${context.beatmap.title}_${context.beatmap.version}`;
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return cleaned || "osu_render";
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
