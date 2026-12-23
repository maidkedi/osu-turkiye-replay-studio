import { describe, expect, it } from "vitest";

import { parseOsuDbBuffer } from "../src/osu-db-reader.js";

function le32(value: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeInt32LE(value, 0);
  return buf;
}

function emptyOsuString(): Buffer {
  return Buffer.from([0x00]);
}

describe("parseOsuDbBuffer", () => {
  it("throws when an osu! string ULEB128 length overflows 32 bits", () => {
    const buffer = Buffer.concat([
      le32(20240101),
      le32(0), // folderCount
      Buffer.from([0x01]), // accountUnlocked
      Buffer.alloc(8), // dateAccountUnlocked
      Buffer.from([0x0b, 0x80, 0x80, 0x80, 0x80, 0x10]), // playerName with overflowing length
      le32(0)
    ]);

    expect(() => parseOsuDbBuffer(buffer)).toThrow(/32-bit overflow/);
  });

  it("parses a valid minimal osu!.db buffer into an empty Map", () => {
    const buffer = Buffer.concat([
      le32(20240101),
      le32(0),
      Buffer.from([0x01]),
      Buffer.alloc(8),
      emptyOsuString(),
      le32(0)
    ]);

    const index = parseOsuDbBuffer(buffer);

    expect(index).toBeInstanceOf(Map);
    expect(index.size).toBe(0);
  });
});
