import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import {
  calculateRosuPp202607,
  ROSU_PP_ENGINE_ID,
  type RosuPp202607Result
} from "./rosu-pp-202607.js";

export interface ParsedOsuMetadata {
  md5: string;
  beatmapId: number | null;
  beatmapSetId: number | null;
  artist: string;
  title: string;
  version: string;
  creator: string;
  backgroundFilename: string | null;
  backgroundPath: string | null;
  osuFilePath: string;
  bpm: number;
  cs: number;
  ar: number;
  od: number;
  hp: number;
}

function toBuffer(content: string | Buffer): Buffer {
  return Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
}

function computeMd5(buffer: Buffer): string {
  return crypto.createHash("md5").update(buffer).digest("hex");
}

function splitMetadataLine(line: string): [string, string] | null {
  const colonIndex = line.indexOf(":");
  if (colonIndex < 0) {
    return null;
  }

  const key = line.slice(0, colonIndex).trim();
  const value = line.slice(colonIndex + 1).trim();

  if (key.length === 0) {
    return null;
  }

  return [key, value];
}

function parsePositiveInt(value: string | undefined): number | null {
  if (value === undefined) {
    return null;
  }

  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }

  return parsed;
}

function splitCsvFields(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];

    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }

    if (char === "," && !inQuotes) {
      fields.push(current);
      current = "";
      continue;
    }

    current += char;
  }

  fields.push(current);
  return fields;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed.charAt(0);
    const last = trimmed.charAt(trimmed.length - 1);
    if (first === '"' && last === '"') {
      return trimmed.slice(1, -1).trim();
    }
  }

  return trimmed;
}

function normalizeSeparators(value: string): string {
  return value.replace(/\\/g, "/");
}

async function resolveExistingFile(candidate: string): Promise<string | null> {
  if (candidate.length === 0) {
    return null;
  }

  try {
    const info = await stat(candidate);
    return info.isFile() ? candidate : null;
  } catch {
    return null;
  }
}

function findBackgroundFilename(lines: string[]): string | null {
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("//")) {
      continue;
    }

    const fields = splitCsvFields(line);
    if (fields.length < 3) {
      continue;
    }

    const type = fields[0].trim();
    if (type.toLowerCase() !== "0" && type.toLowerCase() !== "background") {
      continue;
    }

    const filename = unquote(fields[2]);
    if (filename.length === 0) {
      continue;
    }

    return filename;
  }

  return null;
}

export async function parseOsuContent(
  content: string | Buffer,
  osuFilePath: string
): Promise<ParsedOsuMetadata> {
  const buffer = toBuffer(content);
  const text = buffer.toString("utf8");
  const lines = text.split(/\r\n|\r|\n/);

  let title: string | undefined;
  let titleUnicode: string | undefined;
  let artist: string | undefined;
  let artistUnicode: string | undefined;
  let version: string | undefined;
  let creator: string | undefined;
  let beatmapIdRaw: string | undefined;
  let beatmapSetIdRaw: string | undefined;
  let hpRaw: string | undefined;
  let csRaw: string | undefined;
  let odRaw: string | undefined;
  let arRaw: string | undefined;

  let activeSection = "";
  const eventLines: string[] = [];
  const timingPointLines: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (line.length === 0) {
      continue;
    }

    if (line.startsWith("[") && line.endsWith("]")) {
      activeSection = line.slice(1, -1).trim().toLowerCase();
      continue;
    }

    if (activeSection === "metadata") {
      if (line.startsWith("//")) {
        continue;
      }

      const pair = splitMetadataLine(line);
      if (pair === null) {
        continue;
      }

      const [key, value] = pair;
      switch (key.toLowerCase()) {
        case "title":
          if (title === undefined) title = value;
          break;
        case "titleunicode":
          if (titleUnicode === undefined) titleUnicode = value;
          break;
        case "artist":
          if (artist === undefined) artist = value;
          break;
        case "artistunicode":
          if (artistUnicode === undefined) artistUnicode = value;
          break;
        case "version":
          if (version === undefined) version = value;
          break;
        case "creator":
          if (creator === undefined) creator = value;
          break;
        case "beatmapid":
          if (beatmapIdRaw === undefined) beatmapIdRaw = value;
          break;
        case "beatmapsetid":
          if (beatmapSetIdRaw === undefined) beatmapSetIdRaw = value;
          break;
        default:
          break;
      }

      continue;
    }

    if (activeSection === "difficulty") {
      if (line.startsWith("//")) continue;
      const pair = splitMetadataLine(line);
      if (pair === null) continue;
      const [key, value] = pair;
      switch (key.toLowerCase()) {
        case "hpdrainrate":
          if (hpRaw === undefined) hpRaw = value;
          break;
        case "circlesize":
          if (csRaw === undefined) csRaw = value;
          break;
        case "overalldifficulty":
          if (odRaw === undefined) odRaw = value;
          break;
        case "approachrate":
          if (arRaw === undefined) arRaw = value;
          break;
        default:
          break;
      }
      continue;
    }

    if (activeSection === "events") {
      eventLines.push(line);
      continue;
    }

    if (activeSection === "timingpoints") {
      if (!line.startsWith("//")) {
        timingPointLines.push(line);
      }
    }
  }

  const parseDiffNum = (raw: string | undefined, fallback: number): number => {
    if (raw === undefined) return fallback;
    const n = Number.parseFloat(raw);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };

  const hp = parseDiffNum(hpRaw, 5);
  const cs = parseDiffNum(csRaw, 4);
  const od = parseDiffNum(odRaw, 5);
  const ar = parseDiffNum(arRaw, od);
  const bpm = parseDominantBpm(timingPointLines);

  const resolvedTitle = title ?? titleUnicode ?? "Unknown Title";
  const resolvedArtist = artist ?? artistUnicode ?? "Unknown Artist";
  const resolvedVersion = version ?? "Normal";
  const resolvedCreator = creator ?? "Unknown Creator";

  const backgroundFilename = findBackgroundFilename(eventLines);

  let backgroundPath: string | null = null;
  if (backgroundFilename !== null) {
    const directory = path.dirname(osuFilePath);
    const candidate = path.resolve(directory, normalizeSeparators(backgroundFilename));
    backgroundPath = await resolveExistingFile(candidate);
  }

  return {
    md5: computeMd5(buffer),
    beatmapId: parsePositiveInt(beatmapIdRaw),
    beatmapSetId: parsePositiveInt(beatmapSetIdRaw),
    artist: resolvedArtist,
    title: resolvedTitle,
    version: resolvedVersion,
    creator: resolvedCreator,
    backgroundFilename,
    backgroundPath,
    osuFilePath,
    bpm,
    cs,
    ar,
    od,
    hp
  };
}

function parseDominantBpm(lines: readonly string[]): number {
  const uninherited: Array<{ time: number; beatLength: number }> = [];
  for (const line of lines) {
    const fields = line.split(",");
    if (fields.length < 2) continue;
    const time = Number.parseFloat(fields[0]);
    const beatLength = Number.parseFloat(fields[1]);
    const isUninherited = fields.length < 7 || fields[6].trim() !== "0";
    if (!Number.isFinite(time) || !Number.isFinite(beatLength)) continue;
    if (isUninherited && beatLength > 0) {
      uninherited.push({ time, beatLength });
    }
  }
  if (uninherited.length === 0) return 0;
  if (uninherited.length === 1) {
    return roundStat(60_000 / uninherited[0].beatLength, 1);
  }
  uninherited.sort((a, b) => a.time - b.time);
  const durations = new Map<number, number>();
  for (let i = 0; i < uninherited.length; i++) {
    const cur = uninherited[i];
    const nextTime = i + 1 < uninherited.length ? uninherited[i + 1].time : cur.time + cur.beatLength * 16;
    const dur = Math.max(0, nextTime - cur.time);
    const bpmRounded = Math.round(60_000 / cur.beatLength * 10) / 10;
    durations.set(bpmRounded, (durations.get(bpmRounded) ?? 0) + dur);
  }
  let bestBpm = Math.round((60_000 / uninherited[0].beatLength) * 10) / 10;
  let bestDur = -1;
  for (const [bpm, dur] of durations.entries()) {
    if (dur > bestDur) {
      bestDur = dur;
      bestBpm = bpm;
    }
  }
  return roundStat(bestBpm, 1);
}

function roundStat(value: number, decimals = 1): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export interface ModdedBeatmapStats {
  bpm: number;
  cs: number;
  ar: number;
  od: number;
  hp: number;
  clockRate: number;
}

const MOD_EZ = 1 << 1;
const MOD_HR = 1 << 4;
const MOD_DT = 1 << 6;
const MOD_HT = 1 << 8;
const MOD_NC = 1 << 9;

export function computeModdedBeatmapStats(
  base: { bpm: number; cs: number; ar: number; od: number; hp: number },
  modsBitmask: number,
  overrides?: { ar?: number; od?: number }
): ModdedBeatmapStats {
  const hasHr = (modsBitmask & MOD_HR) !== 0;
  const hasEz = (modsBitmask & MOD_EZ) !== 0;
  const hasDt = (modsBitmask & MOD_DT) !== 0 || (modsBitmask & MOD_NC) !== 0;
  const hasHt = (modsBitmask & MOD_HT) !== 0;

  const clockRate = hasDt ? 1.5 : hasHt ? 0.75 : 1.0;

  let cs = base.cs;
  let hp = base.hp;
  let ar = base.ar;
  let od = base.od;

  if (hasHr) {
    cs = Math.min(10, cs * 1.3);
    hp = Math.min(10, hp * 1.4);
    ar = Math.min(10, ar * 1.4);
    od = Math.min(10, od * 1.4);
  } else if (hasEz) {
    cs *= 0.5;
    hp *= 0.5;
    ar *= 0.5;
    od *= 0.5;
  }

  if (overrides?.ar !== undefined && Number.isFinite(overrides.ar)) {
    ar = overrides.ar;
  } else if (clockRate !== 1.0) {
    const preempt = ar < 5 ? 1800 - 120 * ar : 1200 - 150 * (ar - 5);
    const scaled = preempt / clockRate;
    ar = scaled > 1200 ? (1800 - scaled) / 120 : 5 + (1200 - scaled) / 150;
  }

  if (overrides?.od !== undefined && Number.isFinite(overrides.od)) {
    od = overrides.od;
  } else if (clockRate !== 1.0) {
    const hitWindow300 = 80 - 6 * od;
    const scaled = hitWindow300 / clockRate;
    od = (80 - scaled) / 6;
  }

  return {
    bpm: roundStat(base.bpm * clockRate, 1),
    cs: roundStat(Math.max(0, cs), 1),
    ar: roundStat(Math.max(0, ar), 1),
    od: roundStat(Math.max(0, od), 1),
    hp: roundStat(Math.max(0, hp), 1),
    clockRate
  };
}

export function formatReplayDateDDMMYYYY(isoTimestamp: string | null | undefined): string {
  if (!isoTimestamp) return "";
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const yyyy = String(d.getUTCFullYear());
  return `${dd}/${mm}/${yyyy}`;
}

export async function parseOsuFile(osuFilePath: string): Promise<ParsedOsuMetadata> {
  const buffer = await readFile(osuFilePath);
  return parseOsuContent(buffer, osuFilePath);
}

export interface PpCalculationInput {
  osuContent: string | Uint8Array;
  modsBitmask: number;
  mode?: number;
  clockRate?: number;
  maxCombo?: number;
  n300?: number;
  n100?: number;
  n50?: number;
  nMiss?: number;
  nGeki?: number;
  nKatu?: number;
  legacyTotalScore?: number;
  sliderEndHits?: number;
  largeTickHits?: number;
  smallTickHits?: number;
  passedObjects?: number;
  lazer?: boolean;
}

export type PpCalculationResult = RosuPp202607Result;

export function calculatePpAndStars(input: PpCalculationInput): PpCalculationResult {
  const result = calculateRosuPp202607({
    osuContent: input.osuContent,
    modsBitmask: input.modsBitmask,
    lazer: input.lazer ?? false,
    mode: input.mode,
    clockRate: input.clockRate,
    maxCombo: input.maxCombo,
    n300: input.n300,
    n100: input.n100,
    n50: input.n50,
    nMiss: input.nMiss,
    nGeki: input.nGeki,
    nKatu: input.nKatu,
    legacyTotalScore: input.legacyTotalScore,
    sliderEndHits: input.sliderEndHits,
    largeTickHits: input.largeTickHits,
    smallTickHits: input.smallTickHits,
    passedObjects: input.passedObjects
  });
  return {
    ...result,
    engine: ROSU_PP_ENGINE_ID
  };
}

// ── İlk nota ve müzik dosyası (oyuncu kartı zamanlaması için) ─────────────

export interface BeatmapAudioTiming {
  // Haritanın müzik dosyası (.osu'nun klasörüne göre tam yol); yazmıyorsa null.
  audioPath: string | null;
  // İlk notanın harita zamanı (ms). osu! notaları zamana göre sıralı yazar; yine de en küçüğü alınır.
  firstObjectMs: number | null;
}

/**
 * .osu içeriğinden [General] AudioFilename ve [HitObjects]'teki ilk notanın zamanını okur.
 * Not satırı: "x,y,zaman,tip,...". Kart ilk notada çıkacaksa veya video ilk notadan sonra
 * kesilecekse gerekir.
 */
export function parseBeatmapAudioTiming(content: string, osuDir: string): BeatmapAudioTiming {
  const lines = content.split(/\r?\n/);
  let section = "";
  let audioFilename: string | null = null;
  let firstObjectMs: number | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("//")) continue;
    const header = line.match(/^\[(.+)\]$/);
    if (header) {
      section = header[1];
      continue;
    }
    if (section === "General" && audioFilename === null) {
      const kv = splitMetadataLine(line);
      if (kv && kv[0] === "AudioFilename" && kv[1].length > 0) {
        audioFilename = kv[1];
      }
    } else if (section === "HitObjects") {
      const parts = line.split(",");
      if (parts.length < 4) continue;
      const time = Number(parts[2]);
      if (Number.isFinite(time) && (firstObjectMs === null || time < firstObjectMs)) {
        firstObjectMs = time;
      }
    }
  }

  return {
    audioPath: audioFilename ? path.join(osuDir, audioFilename) : null,
    firstObjectMs
  };
}

export async function readBeatmapAudioTiming(osuFilePath: string): Promise<BeatmapAudioTiming> {
  const content = await readFile(osuFilePath, "utf8");
  return parseBeatmapAudioTiming(content, path.dirname(osuFilePath));
}
