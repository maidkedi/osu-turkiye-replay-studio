import { describe, expect, it } from "vitest";
import { danserDefaults } from "./danser-defaults";
import { applySkipIntro, readSkipIntro } from "./skip-intro";

const solo = danserDefaults("solo");

describe("skip intro", () => {
  it("is off by default for solo and 1v1", () => {
    expect(readSkipIntro(undefined, solo)).toBe(false);
    expect(readSkipIntro({}, danserDefaults("landscape_16_9", "left"))).toBe(false);
    expect(readSkipIntro({}, danserDefaults("shorts_9_16", "left"))).toBe(false);
  });

  it("reads back what it writes, without touching other settings", () => {
    const profile = { Gameplay: { ScoreBoard: { Show: true } }, Skin: { Cursor: { Scale: 1 } } };
    const on = applySkipIntro(profile, true);
    expect(readSkipIntro(on, solo)).toBe(true);
    expect(on).toMatchObject(profile);
    expect(readSkipIntro(applySkipIntro(on, false), solo)).toBe(false);
    expect(profile).toEqual({ Gameplay: { ScoreBoard: { Show: true } }, Skin: { Cursor: { Scale: 1 } } });
  });
});
