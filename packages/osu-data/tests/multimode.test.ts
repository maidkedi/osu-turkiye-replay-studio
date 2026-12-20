import { describe, expect, it } from "vitest";
import {
  calculateAccuracyForMode,
  calculateGradeForMode,
  decodeModsBitmask,
  encodeModsBitmask,
  gameModeToLabel,
  gameModeToSlug
} from "../src/mods-and-grade.js";

describe("multi-mode mods, accuracy, and grades", () => {
  it("decodes and encodes mania/taiko/catch/cinema mod flags", () => {
    const bitmask = encodeModsBitmask(["FI", "MR", "7K", "CN"]);
    const decoded = decodeModsBitmask(bitmask);
    expect(decoded).toContain("FI");
    expect(decoded).toContain("MR");
    expect(decoded).toContain("7K");
    expect(decoded).toContain("CN");
    expect(decoded).not.toContain("AT");
    expect(decodeModsBitmask(encodeModsBitmask(["RD", "CO", "4K"]))).toEqual(["RD", "CO", "4K"]);
  });

  it("computes taiko accuracy and silver/gold grades", () => {
    const acc = calculateAccuracyForMode(1, { n300: 95, n100: 5, n50: 0, nMiss: 0 });
    expect(acc).toBe(97.5);
    expect(calculateGradeForMode(1, { n300: 95, n100: 5, n50: 0, nMiss: 0, mods: ["HD"] })).toBe("SH");
    expect(calculateGradeForMode(1, { n300: 100, n100: 0, n50: 0, nMiss: 0 })).toBe("SS");
  });

  it("computes catch accuracy and grades", () => {
    const acc = calculateAccuracyForMode(2, { n300: 180, n100: 10, n50: 6, nMiss: 2, nKatu: 2 });
    expect(acc).toBe(98);
    expect(calculateGradeForMode(2, { n300: 199, n100: 0, n50: 0, nMiss: 1, mods: ["FL"] })).toBe("SH");
  });

  it("computes mania accuracy and grades (including FI silver)", () => {
    const acc = calculateAccuracyForMode(3, { nGeki: 100, n300: 80, nKatu: 15, n100: 5, n50: 0, nMiss: 0 });
    expect(acc).toBeGreaterThan(95);
    expect(calculateGradeForMode(3, { nGeki: 100, n300: 80, nKatu: 15, n100: 5, n50: 0, nMiss: 0, mods: ["FI"] })).toBe("SH");
    expect(calculateGradeForMode(3, { nGeki: 100, n300: 100, nKatu: 0, n100: 0, n50: 0, nMiss: 0 })).toBe("SS");
  });

  it("maps gameMode integers to labels and API slugs", () => {
    expect(gameModeToLabel(0)).toBe("osu!standard");
    expect(gameModeToLabel(1)).toBe("osu!taiko");
    expect(gameModeToLabel(2)).toBe("osu!catch");
    expect(gameModeToLabel(3)).toBe("osu!mania");
    expect(gameModeToSlug(2)).toBe("fruits");
  });
});
