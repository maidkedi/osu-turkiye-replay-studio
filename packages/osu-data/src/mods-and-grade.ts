import type { OsuGrade } from "@osu-render/contracts";

/**
 * Canonical osu! mod bitflags as stored inside `.osr` replay headers.
 */
export const OSU_MOD_FLAGS = Object.freeze({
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
  "4K": 32768,
  "5K": 65536,
  "6K": 131072,
  "7K": 262144,
  "8K": 524288,
  FI: 1048576,
  RD: 2097152,
  CN: 4194304,
  TP: 8388608,
  "9K": 16777216,
  CO: 33554432,
  "1K": 67108864,
  "3K": 134217728,
  "2K": 268435456,
  V2: 536870912,
  MR: 1073741824
} as const);

export type OsuModName = keyof typeof OSU_MOD_FLAGS;

/**
 * Canonical display/serialization order used across the project.
 */
const MOD_ORDER: readonly OsuModName[] = [
  "EZ",
  "NF",
  "HT",
  "HD",
  "FI",
  "DT",
  "NC",
  "HR",
  "FL",
  "SD",
  "PF",
  "SO",
  "RX",
  "AP",
  "AT",
  "CN",
  "RD",
  "MR",
  "CO",
  "TP",
  "1K",
  "2K",
  "3K",
  "4K",
  "5K",
  "6K",
  "7K",
  "8K",
  "9K",
  "TD",
  "V2"
] as const;

/**
 * Ensures canonical legacy mod bitmask implications (`NC` -> `DT`, `PF` -> `SD`).
 */
export function normalizeModsBitmask(bitmask: number): number {
  let bits = (bitmask >>> 0) & 0xffffffff;
  if ((bits & OSU_MOD_FLAGS.NC) !== 0) {
    bits |= OSU_MOD_FLAGS.DT;
  }
  if ((bits & OSU_MOD_FLAGS.PF) !== 0) {
    bits |= OSU_MOD_FLAGS.SD;
  }
  if ((bits & OSU_MOD_FLAGS.CN) !== 0) {
    bits |= OSU_MOD_FLAGS.AT;
  }
  return bits >>> 0;
}

/**
 * Returns true if the mod list explicitly enables osu!lazer Classic (`CL`).
 */
export function hasClassicMod(mods: readonly string[]): boolean {
  return mods.some((m) => m.trim().toUpperCase() === "CL");
}

/**
 * Decodes an unsigned osu! mod bitmask into canonical mod acronyms.
 *
 * - `NC` implies `NF`, and suppresses `DT` (replays store 512 | 64 as 576).
 * - `PF` implies `SD`, and suppresses the standalone `SD` entry.
 * - `0` yields `[]` (NoMod).
 */
export function decodeModsBitmask(bitmask: number): string[] {
  const bits = (bitmask >>> 0) & 0xffffffff;
  if (bits === 0) {
    return [];
  }

  const has = (flag: number): boolean => (bits & flag) !== 0;
  const mods: string[] = [];

  for (const name of MOD_ORDER) {
    const flag = OSU_MOD_FLAGS[name];

    if (name === "DT") {
      // DoubleTime is folded into NoFail when both bits are present.
      if (has(OSU_MOD_FLAGS.NC)) {
        continue;
      }
      if (has(flag)) {
        mods.push(name);
      }
      continue;
    }

    if (name === "SD") {
      // Perfect stores 16384 | 32, so the plain SD flag is redundant.
      if (has(OSU_MOD_FLAGS.PF)) {
        continue;
      }
      if (has(flag)) {
        mods.push(name);
      }
      continue;
    }

    if (name === "AT") {
      // Cinema stores 4194304 | 2048, so the plain AT flag is redundant.
      if (has(OSU_MOD_FLAGS.CN)) {
        continue;
      }
      if (has(flag)) {
        mods.push(name);
      }
      continue;
    }

    if (has(flag)) {
      mods.push(name);
    }
  }

  return mods;
}

/**
 * Encodes mod acronyms into an unsigned osu! mod bitmask.
 *
 * `NC` sets 512 | 64 and `PF` sets 16384 | 32, matching `.osr` semantics.
 * Unknown / NoMod entries are ignored.
 */
export function encodeModsBitmask(mods: readonly string[]): number {
  const seen = new Set<string>();

  for (const raw of mods) {
    const acronym = raw.trim().toUpperCase();
    if (acronym.length > 0) {
      seen.add(acronym);
    }
  }

  let bitmask = 0;
  seen.delete("NM");
  seen.delete("NOMOD");

  if (seen.size === 0) {
    return 0;
  }

  if (seen.has("NC")) {
    bitmask |= OSU_MOD_FLAGS.NC | OSU_MOD_FLAGS.DT;
    seen.delete("NC");
    seen.delete("DT");
  }

  if (seen.has("PF")) {
    bitmask |= OSU_MOD_FLAGS.PF | OSU_MOD_FLAGS.SD;
    seen.delete("PF");
    seen.delete("SD");
  }

  if (seen.has("CN")) {
    bitmask |= OSU_MOD_FLAGS.CN | OSU_MOD_FLAGS.AT;
    seen.delete("CN");
    seen.delete("AT");
  }

  for (const acronym of seen) {
    const flag = (OSU_MOD_FLAGS as Record<string, number | undefined>)[acronym];
    if (flag !== undefined) {
      bitmask |= flag;
    }
  }

  return bitmask >>> 0;
}

export interface HitCounts {
  n300: number;
  n100: number;
  n50: number;
  nMiss: number;
}

/**
 * Computes osu!standard accuracy (percentage, 2 decimals, clamped to [0, 100]).
 */
export function calculateStandardAccuracy(counts: HitCounts): number {
  const total = counts.n300 + counts.n100 + counts.n50 + counts.nMiss;
  if (total <= 0) {
    return 0;
  }

  const weighted = 300 * counts.n300 + 100 * counts.n100 + 50 * counts.n50;
  const raw = (weighted / (300 * total)) * 100;
  const clamped = Math.min(100, Math.max(0, raw));

  return Number(clamped.toFixed(2));
}

export interface GradeInput extends HitCounts {
  mods?: readonly string[];
}

/**
 * Computes the official osu!standard grade, honouring the silver variants
 * granted by Hard Rock and False Layers.
 */
export function calculateStandardGrade(input: GradeInput): OsuGrade {
  const total = input.n300 + input.n100 + input.n50 + input.nMiss;
  if (total <= 0) {
    return "D";
  }

  const mods = (input.mods ?? []).map((mod) => mod.trim().toUpperCase());
  const isSilver = mods.includes("HD") || mods.includes("FL");

  if (input.n300 === total) {
    return isSilver ? "SSH" : "SS";
  }

  const r300 = input.n300 / total;
  const r50 = input.n50 / total;

  if (r300 > 0.9 && r50 <= 0.01 && input.nMiss === 0) {
    return isSilver ? "SH" : "S";
  }

  if ((r300 > 0.8 && input.nMiss === 0) || r300 > 0.9) {
    return "A";
  }

  if ((r300 > 0.7 && input.nMiss === 0) || r300 > 0.8) {
    return "B";
  }

  if (r300 > 0.6) {
    return "C";
  }

  return "D";
}

export interface ModeHitCounts extends HitCounts {
  nGeki?: number;
  nKatu?: number;
}

export interface ModeGradeInput extends ModeHitCounts {
  mods?: readonly string[];
}

/**
 * Computes osu! accuracy (0-100, 2 decimals) for any of the 4 official rulesets:
 * 0 = standard, 1 = taiko, 2 = catch, 3 = mania.
 */
export function calculateAccuracyForMode(gameMode: number, counts: ModeHitCounts): number {
  const n300 = counts.n300;
  const n100 = counts.n100;
  const n50 = counts.n50;
  const nMiss = counts.nMiss;
  const nGeki = counts.nGeki ?? 0;
  const nKatu = counts.nKatu ?? 0;

  let raw = 0;
  if (gameMode === 1) {
    // osu!taiko: GREAT=300, OK=100 (stored in n100), MISS=nMiss
    const total = n300 + n100 + nMiss;
    if (total <= 0) return 0;
    raw = ((n300 + 0.5 * n100) / total) * 100;
  } else if (gameMode === 2) {
    // osu!catch: caught = n300 + n100 + n50; missed = nKatu + nMiss
    const caught = n300 + n100 + n50;
    const total = caught + nKatu + nMiss;
    if (total <= 0) return 0;
    raw = (caught / total) * 100;
  } else if (gameMode === 3) {
    // osu!mania (stable / ScoreV1 weighting: MAX/300=300, 200=200, 100=100, 50=50)
    const total = nGeki + n300 + nKatu + n100 + n50 + nMiss;
    if (total <= 0) return 0;
    const weighted = 300 * (nGeki + n300) + 200 * nKatu + 100 * n100 + 50 * n50;
    raw = (weighted / (300 * total)) * 100;
  } else {
    return calculateStandardAccuracy({ n300, n100, n50, nMiss });
  }

  return Number(Math.min(100, Math.max(0, raw)).toFixed(2));
}

/**
 * Computes official osu! grade for any of the 4 official rulesets:
 * 0 = standard, 1 = taiko, 2 = catch, 3 = mania.
 */
export function calculateGradeForMode(gameMode: number, input: ModeGradeInput): OsuGrade {
  const mods = (input.mods ?? []).map((mod) => mod.trim().toUpperCase());
  const isSilver = mods.includes("HD") || mods.includes("FL") || mods.includes("FI");
  const acc = calculateAccuracyForMode(gameMode, input);

  if (gameMode === 0) {
    return calculateStandardGrade(input);
  }

  if (gameMode === 1) {
    const total = input.n300 + input.n100 + input.nMiss;
    if (total <= 0) return "D";
    const r300 = input.n300 / total;
    if (r300 === 1) return isSilver ? "SSH" : "SS";
    if (r300 > 0.9 && input.nMiss === 0) return isSilver ? "SH" : "S";
    if ((r300 > 0.8 && input.nMiss === 0) || r300 > 0.9) return "A";
    if ((r300 > 0.7 && input.nMiss === 0) || r300 > 0.8) return "B";
    if (r300 > 0.6) return "C";
    return "D";
  }

  if (gameMode === 2) {
    if (acc === 100) return isSilver ? "SSH" : "SS";
    if (acc > 98) return isSilver ? "SH" : "S";
    if (acc > 94) return "A";
    if (acc > 90) return "B";
    if (acc > 85) return "C";
    return "D";
  }

  // osu!mania
  if (acc === 100) return isSilver ? "SSH" : "SS";
  if (acc > 95) return isSilver ? "SH" : "S";
  if (acc > 90) return "A";
  if (acc > 80) return "B";
  if (acc > 70) return "C";
  return "D";
}

export function gameModeToLabel(gameMode: number): string {
  switch (gameMode) {
    case 1:
      return "osu!taiko";
    case 2:
      return "osu!catch";
    case 3:
      return "osu!mania";
    default:
      return "osu!standard";
  }
}

export function gameModeToSlug(gameMode: number): "osu" | "taiko" | "fruits" | "mania" {
  switch (gameMode) {
    case 1:
      return "taiko";
    case 2:
      return "fruits";
    case 3:
      return "mania";
    default:
      return "osu";
  }
}
