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
  V2: 536870912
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
      // Perfekt stores 16384 | 32, so the plain SD flag is redundant.
      if (has(OSU_MOD_FLAGS.PF)) {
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
