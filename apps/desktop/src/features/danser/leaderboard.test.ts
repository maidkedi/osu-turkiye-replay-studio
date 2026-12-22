import { describe, expect, it } from "vitest";
import { danserDefaults } from "./danser-defaults";
import { applyLeaderboardMode, readLeaderboardMode } from "./leaderboard";

const solo = danserDefaults("solo");
const all = [solo, danserDefaults("landscape_16_9"), danserDefaults("shorts_9_16", "right")];

describe("leaderboard", () => {
  it("shows the default file's own choice until the user picks one", () => {
    expect(readLeaderboardMode(undefined, solo)).toBe("country");
    expect(readLeaderboardMode({}, danserDefaults("landscape_16_9", "left"))).toBe("off");
    expect(readLeaderboardMode({}, danserDefaults("shorts_9_16", "right"))).toBe("off");
  });

  it("reads back every mode it writes, over any defaults, without touching other settings", () => {
    const profile = { Gameplay: { ScoreBoard: { Scale: 0.5 } }, Skin: { Cursor: { Scale: 1 } } };
    for (const mode of ["off", "player", "global", "country"] as const) {
      const next = applyLeaderboardMode(profile, mode);
      for (const defaults of all) expect(readLeaderboardMode(next, defaults)).toBe(mode);
      expect(next).toMatchObject(profile);
    }
    expect(profile).toEqual({ Gameplay: { ScoreBoard: { Scale: 0.5 } }, Skin: { Cursor: { Scale: 1 } } });
  });

  it("returns to global from a mode picked in the danser window", () => {
    const friends = { Gameplay: { ScoreBoard: { HideOthers: false, Mode: "Friends" } } };
    expect(readLeaderboardMode(friends, solo)).toBe("custom");
    expect(readLeaderboardMode(applyLeaderboardMode(friends, "global"), solo)).toBe("global");
  });
});
