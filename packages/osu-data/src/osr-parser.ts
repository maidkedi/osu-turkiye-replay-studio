import { readFile } from "node:fs/promises";
import {
  ParsedReplaySchema,
  type ParsedReplay,
  type PpRuleset,
  type PpRulesetMode
} from "@osu-render/contracts";
import { decodeModsBitmask, hasClassicMod } from "./mods-and-grade.js";

/**
 * osu!lazer exports legacy `.osr` files with gameVersion >= 30_000_000 (30000001+).
 * Standard osu!stable uses YYYYMMDD integer versions (< 30_000_000).
 */
export const OSU_LAZER_VERSION_THRESHOLD = 30_000_000;

export function isLazerReplay(
  replay: Pick<ParsedReplay, "gameVersion" | "mods">
): boolean {
  if (hasClassicMod(replay.mods)) {
    return false;
  }
  return replay.gameVersion >= OSU_LAZER_VERSION_THRESHOLD;
}

export function resolveReplayRuleset(
  replay: Pick<ParsedReplay, "gameVersion" | "mods">,
  mode: PpRulesetMode = "auto"
): { isLazer: boolean; ruleset: PpRuleset; detectedRuleset: PpRuleset } {
  const detectedLazer = isLazerReplay(replay);
  const detectedRuleset: PpRuleset = detectedLazer ? "lazer" : "stable";
  if (mode === "stable") {
    return { isLazer: false, ruleset: "stable", detectedRuleset };
  }
  if (mode === "lazer") {
    return { isLazer: true, ruleset: "lazer", detectedRuleset };
  }
  return { isLazer: detectedLazer, ruleset: detectedRuleset, detectedRuleset };
}

const OSU_STRING_EMPTY = 0x00;
const OSU_STRING_ULEB128 = 0x0b;

const DOTNET_EPOCH_TICKS_AT_UNIX_EPOCH = 621355968000000000n;
const TICKS_PER_MILLISECOND = 10_000n;
const FALLBACK_TIMESTAMP = "1970-01-01T00:00:00.000Z";

export class OsrParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OsrParseError";
  }
}

class Cursor {
  public offset = 0;

  public constructor(private readonly buffer: Buffer) {}

  public get remaining(): number {
    return this.buffer.length - this.offset;
  }

  private requireBytes(count: number, label: string): void {
    if (count < 0 || this.remaining < count) {
      throw new OsrParseError(
        `Truncated .osr data: need ${count} bytes for "${label}" but only ${this.remaining} bytes remain at offset ${this.offset}.`
      );
    }
  }

  public readUint8(label: string): number {
    this.requireBytes(1, label);
    const value = this.buffer.readUInt8(this.offset);
    this.offset += 1;
    return value;
  }

  public readInt8(label: string): number {
    this.requireBytes(1, label);
    const value = this.buffer.readInt8(this.offset);
    this.offset += 1;
    return value;
  }

  public readUint16LE(label: string): number {
    this.requireBytes(2, label);
    const value = this.buffer.readUInt16LE(this.offset);
    this.offset += 2;
    return value;
  }

  public readInt16LE(label: string): number {
    this.requireBytes(2, label);
    const value = this.buffer.readInt16LE(this.offset);
    this.offset += 2;
    return value;
  }

  public readInt32LE(label: string): number {
    this.requireBytes(4, label);
    const value = this.buffer.readInt32LE(this.offset);
    this.offset += 4;
    return value;
  }

  public readUint32LE(label: string): number {
    this.requireBytes(4, label);
    const value = this.buffer.readUInt32LE(this.offset);
    this.offset += 4;
    return value;
  }

  public readBigInt64LE(label: string): bigint {
    this.requireBytes(8, label);
    const value = this.buffer.readBigInt64LE(this.offset);
    this.offset += 8;
    return value;
  }

  public readUleb128(label: string): number {
    let result = 0;
    let shift = 0;
    let bytesRead = 0;
    for (;;) {
      this.requireBytes(1, `${label} (uleb128 length)`);
      const byte = this.buffer.readUInt8(this.offset);
      this.offset += 1;
      bytesRead += 1;
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) {
        return result;
      }
      shift += 7;
      if (bytesRead > 5 || shift > 35) {
        throw new OsrParseError(
          `Invalid uleb128 length for "${label}" at offset ${this.offset}: value is too large to be a string length.`
        );
      }
    }
  }

  public readOsuString(label: string): string {
    this.requireBytes(1, `${label} (prefix)`);
    const prefix = this.buffer.readUInt8(this.offset);
    this.offset += 1;

    if (prefix === OSU_STRING_EMPTY) {
      return "";
    }

    if (prefix !== OSU_STRING_ULEB128) {
      throw new OsrParseError(
        `Invalid osu! string prefix 0x${prefix.toString(16).padStart(2, "0")} for "${label}" at offset ${this.offset - 1}; expected 0x00 or 0x0b.`
      );
    }

    const length = this.readUleb128(label);
    this.requireBytes(length, `${label} (utf-8 payload)`);
    const value = this.buffer.toString("utf8", this.offset, this.offset + length);
    this.offset += length;
    return value;
  }

  public skip(bytes: number): void {
    const bounded = Math.min(bytes, this.remaining);
    this.offset += Math.max(0, bounded);
  }
}

function ticksToIsoTimestamp(ticks: bigint): string {
  try {
    if (ticks <= 0n) {
      return FALLBACK_TIMESTAMP;
    }
    const ticksFromEpoch = ticks - DOTNET_EPOCH_TICKS_AT_UNIX_EPOCH;
    const millis = Number(ticksFromEpoch / TICKS_PER_MILLISECOND);
    if (!Number.isFinite(millis)) {
      return FALLBACK_TIMESTAMP;
    }
    const date = new Date(millis);
    if (Number.isNaN(date.getTime())) {
      return FALLBACK_TIMESTAMP;
    }
    return date.toISOString();
  } catch {
    return FALLBACK_TIMESTAMP;
  }
}

function isoTimestampToTicks(value: string | undefined): bigint {
  if (typeof value === "string" && value.length > 0) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return (
        DOTNET_EPOCH_TICKS_AT_UNIX_EPOCH +
        BigInt(Math.trunc(parsed)) * 10_000n
      );
    }
  }
  return (
    DOTNET_EPOCH_TICKS_AT_UNIX_EPOCH + BigInt(Date.now()) * 10_000n
  );
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function encodeOsuString(value: string | undefined): Buffer {
  const payload = value ?? "";
  if (payload.length === 0) {
    return Buffer.from([OSU_STRING_EMPTY]);
  }
  const bytes = Buffer.from(payload, "utf8");
  const lengthBytes: number[] = [];
  let remaining = bytes.length;
  for (;;) {
    let byte = remaining & 0x7f;
    remaining >>>= 7;
    if (remaining > 0) {
      byte |= 0x80;
    }
    lengthBytes.push(byte);
    if (remaining === 0) {
      break;
    }
  }
  return Buffer.concat([
    Buffer.from([OSU_STRING_ULEB128]),
    Buffer.from(lengthBytes),
    bytes
  ]);
}

function writeUInt16(target: number[], value: number): void {
  const v = clampInt(value, 0, 0, 0xffff);
  target.push(v & 0xff, (v >>> 8) & 0xff);
}

function writeInt32(target: number[], value: number): void {
  const v = clampInt(value, 0, -0x80000000, 0x7fffffff);
  const u = v >>> 0;
  target.push(u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff);
}

function writeUInt32(target: number[], value: number): void {
  const u = clampInt(value, 0, 0, 0xffffffff) >>> 0;
  target.push(u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff);
}

function writeBigInt64(target: number[], value: bigint): void {
  const masked = value & 0xffffffffffffffffn;
  for (let index = 0; index < 8; index += 1) {
    target.push(Number((masked >> BigInt(index * 8)) & 0xffn));
  }
}

export function parseOsrBuffer(buffer: Buffer): ParsedReplay {
  if (!Buffer.isBuffer(buffer)) {
    throw new OsrParseError("parseOsrBuffer requires a Node.js Buffer instance.");
  }

  const cursor = new Cursor(buffer);

  const gameMode = cursor.readUint8("gameMode");
  if (gameMode < 0 || gameMode > 3) {
    throw new OsrParseError(
      `Invalid game mode ${gameMode} at offset 0; expected a value between 0 and 3.`
    );
  }

  const gameVersion = cursor.readInt32LE("gameVersion");
  const beatmapMd5 = cursor.readOsuString("beatmapMd5");
  const playerName = cursor.readOsuString("playerName");
  const replayMd5 = cursor.readOsuString("replayMd5");

  const n300 = cursor.readUint16LE("n300");
  const n100 = cursor.readUint16LE("n100");
  const n50 = cursor.readUint16LE("n50");
  const nGeki = cursor.readUint16LE("nGeki");
  const nKatu = cursor.readUint16LE("nKatu");
  const nMiss = cursor.readUint16LE("nMiss");

  const totalScore = Math.max(0, cursor.readInt32LE("totalScore"));
  const maxCombo = cursor.readUint16LE("maxCombo");
  const perfect = cursor.readUint8("perfect") !== 0;
  const modsBitmask = cursor.readUint32LE("modsBitmask");

  cursor.readOsuString("lifeBarGraph");

  const ticks = cursor.readBigInt64LE("ticks");
  const timestamp = ticksToIsoTimestamp(ticks);

  const compressedLength = cursor.readInt32LE("compressedLength");
  if (compressedLength > 0) {
    cursor.skip(compressedLength);
  }

  const onlineScoreId =
    cursor.remaining >= 8 ? cursor.readBigInt64LE("onlineScoreId").toString() : "0";

  const mods = decodeModsBitmask(modsBitmask);
  const isLazer = isLazerReplay({ gameVersion, mods });

  return ParsedReplaySchema.parse({
    gameMode,
    gameVersion,
    beatmapMd5,
    playerName,
    replayMd5,
    n300,
    n100,
    n50,
    nGeki,
    nKatu,
    nMiss,
    totalScore,
    maxCombo,
    perfect,
    modsBitmask,
    mods,
    timestamp,
    onlineScoreId,
    isLazer
  });
}

export async function parseOsrFile(filePath: string): Promise<ParsedReplay> {
  if (typeof filePath !== "string" || filePath.length === 0) {
    throw new OsrParseError("parseOsrFile requires a non-empty file path.");
  }
  const buffer = await readFile(filePath);
  return parseOsrBuffer(buffer);
}

export function serializeOsrBuffer(
  input: Partial<Omit<ParsedReplay, "mods">> & {
    beatmapMd5: string;
    playerName: string;
    lifeBarGraph?: string;
    compressedData?: Buffer;
  }
): Buffer {
  const bytes: number[] = [];

  const gameMode = clampInt(input.gameMode, 0, 0, 3);
  bytes.push(gameMode);

  writeInt32(bytes, input.gameVersion ?? 20220101);

  bytes.push(...encodeOsuString(input.beatmapMd5));
  bytes.push(...encodeOsuString(input.playerName));
  bytes.push(...encodeOsuString(input.replayMd5 ?? ""));

  writeUInt16(bytes, input.n300 ?? 0);
  writeUInt16(bytes, input.n100 ?? 0);
  writeUInt16(bytes, input.n50 ?? 0);
  writeUInt16(bytes, input.nGeki ?? 0);
  writeUInt16(bytes, input.nKatu ?? 0);
  writeUInt16(bytes, input.nMiss ?? 0);

  writeInt32(bytes, input.totalScore ?? 0);
  writeUInt16(bytes, input.maxCombo ?? 0);
  bytes.push(input.perfect ? 1 : 0);

  const modsBitmask = clampInt(input.modsBitmask, 0, 0, 0xffffffff);
  writeUInt32(bytes, modsBitmask);

  bytes.push(...encodeOsuString(input.lifeBarGraph));

  writeBigInt64(bytes, isoTimestampToTicks(input.timestamp));

  const compressedData = input.compressedData;
  const compressedLength =
    Buffer.isBuffer(compressedData) ? compressedData.length : 0;
  writeInt32(bytes, compressedLength);

  const trailerBytes: number[] = [];
  let scoreIdBig = 0n;
  try {
    if (input.onlineScoreId) {
      scoreIdBig = BigInt(input.onlineScoreId);
    }
  } catch {
    scoreIdBig = 0n;
  }
  writeBigInt64(trailerBytes, scoreIdBig);

  const encoded = Buffer.from(bytes);
  const trailer = Buffer.from(trailerBytes);
  if (Buffer.isBuffer(compressedData) && compressedData.length > 0) {
    return Buffer.concat([encoded, compressedData, trailer]);
  }
  return Buffer.concat([encoded, trailer]);
}

export default parseOsrBuffer;
