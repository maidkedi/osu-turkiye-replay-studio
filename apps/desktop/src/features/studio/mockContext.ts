import type { OsuGrade, RenderContext } from "@osu-render/contracts";

export interface MockPreset {
  id: string;
  label: string;
  description: string;
  patch: Partial<{
    username: string;
    countryCode: string;
    globalRank: number | null;
    countryRank: number | null;
    mods: string[];
    grade: OsuGrade;
    pp: number;
    accuracy: number;
    maxCombo: number;
    starRating: number;
    customMessage: string;
  }>;
}

export const DEFAULT_MOCK_CONTEXT: RenderContext = {
  player: {
    userId: 124493,
    username: "EgemenOsu",
    avatarPath: null,
    countryCode: "TR",
    globalRank: 1482,
    countryRank: 19
  },
  beatmap: {
    md5: "0123456789abcdef0123456789abcdef",
    beatmapId: 252002,
    beatmapSetId: 93523,
    artist: "xi",
    title: "FREEDOM DiVE",
    version: "FOUR DIMENSIONS",
    creator: "Nakagawa-Kanon",
    backgroundPath: null,
    starRating: 7.56,
    osuFilePath: "mock.osu"
  },
  score: {
    mods: ["HD", "HR"],
    modsBitmask: 24,
    accuracy: 99.42,
    pp: 812,
    maxCombo: 2385,
    n300: 1983,
    n100: 14,
    n50: 0,
    nMiss: 0,
    grade: "SH",
    totalScore: 124567890,
    ppEngine: "rosu-pp-202607",
    ruleset: "stable",
    ppRulesetMode: "auto",
    apiScorePp: null
  },
  custom: {
    message: "NEW TOP PLAY! 812PP",
    skinPath: null,
    profileOverride: null
  }
};

export const MOCK_COUNTRIES = ["TR", "JP", "US", "KR", "DE"] as const;

export const MOCK_MOD_COMBOS: { id: string; label: string; mods: string[] }[] = [
  { id: "nomod", label: "NoMod", mods: [] },
  { id: "hdhr", label: "HDHR", mods: ["HD", "HR"] },
  { id: "ezhddt", label: "EZHDDT", mods: ["EZ", "HD", "DT"] },
  { id: "hdhrdtfl", label: "HDHRDTFL", mods: ["HD", "HR", "DT", "FL"] }
];

export const MOCK_GRADES: OsuGrade[] = ["SSH", "SH", "S", "A", "B", "C", "D"];

export const MOCK_USERNAMES = {
  short: "mrekk",
  normal: "EgemenOsu",
  long: "VeryLongOsuPlayerName99_Extra"
} as const;

export const MOCK_CUSTOM_MESSAGES = {
  empty: "",
  short: "EZHDDT TOPPLAY?",
  long: "UNBELIEVABLE 1284PP CHOKE AT THE VERY LAST STREAM?!"
} as const;

export const MOCK_PRESETS: MockPreset[] = [
  {
    id: "standard",
    label: "Standart HDHR",
    description: "Normal isim, HDHR, SH",
    patch: {
      username: MOCK_USERNAMES.normal,
      countryCode: "TR",
      globalRank: 1482,
      countryRank: 19,
      mods: ["HD", "HR"],
      grade: "SH",
      pp: 812,
      accuracy: 99.42,
      maxCombo: 2385,
      starRating: 7.56,
      customMessage: "NEW TOP PLAY! 812PP"
    }
  },
  {
    id: "stress_long",
    label: "Stres: Uzun İsim + 4 Mod",
    description: "Çok uzun nick, HDHRDTFL, uzun mesaj",
    patch: {
      username: MOCK_USERNAMES.long,
      countryCode: "JP",
      globalRank: 128492,
      countryRank: 4512,
      mods: ["HD", "HR", "DT", "FL"],
      grade: "SSH",
      pp: 1492,
      accuracy: 100,
      maxCombo: 3421,
      starRating: 10.84,
      customMessage: MOCK_CUSTOM_MESSAGES.long
    }
  },
  {
    id: "clean_nomod",
    label: "Temiz NoMod",
    description: "Kısa isim, NoMod, boş mesaj",
    patch: {
      username: MOCK_USERNAMES.short,
      countryCode: "US",
      globalRank: 1,
      countryRank: 1,
      mods: [],
      grade: "S",
      pp: 640,
      accuracy: 98.76,
      maxCombo: 1642,
      starRating: 6.92,
      customMessage: ""
    }
  }
];

export function applyMockPreset(base: RenderContext, preset: MockPreset): RenderContext {
  const p = preset.patch;
  return {
    ...base,
    player: {
      ...base.player,
      username: p.username ?? base.player.username,
      countryCode: p.countryCode ?? base.player.countryCode,
      globalRank: p.globalRank !== undefined ? p.globalRank : base.player.globalRank,
      countryRank: p.countryRank !== undefined ? p.countryRank : base.player.countryRank
    },
    beatmap: {
      ...base.beatmap,
      starRating: p.starRating ?? base.beatmap.starRating
    },
    score: {
      ...base.score,
      mods: p.mods ?? base.score.mods,
      grade: p.grade ?? base.score.grade,
      pp: p.pp ?? base.score.pp,
      accuracy: p.accuracy ?? base.score.accuracy,
      maxCombo: p.maxCombo ?? base.score.maxCombo
    },
    custom: {
      ...base.custom,
      message: p.customMessage !== undefined ? p.customMessage : base.custom.message
    }
  };
}
