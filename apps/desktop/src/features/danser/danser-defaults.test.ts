import { describe, expect, it } from "vitest";
import { readCursorScale } from "./CursorSizeControl";
import { danserDefaults, matchPreset, presetOverrides } from "./danser-defaults";
import { deepMergeOverrides, setAtPath } from "./danser-helpers";
import { readLeaderboardMode } from "./leaderboard";
import { copyToRight } from "../versus/VersusPlayerSettings";

const layouts = ["landscape_16_9", "shorts_9_16"] as const;

describe("default danser files", () => {
  it("start each render from the file made for it", () => {
    const cursor = (config: Record<string, unknown>) => readCursorScale({}, config);
    expect(cursor(danserDefaults("solo"))).toBe(2);
    expect(cursor(danserDefaults("landscape_16_9", "left"))).toBe(0.6);
    expect(cursor(danserDefaults("shorts_9_16", "left"))).toBe(2);
    expect(cursor(danserDefaults("shorts_9_16", "right"))).toBe(0.67);
    expect(danserDefaults("landscape_16_9", "left")).toMatchObject({ Gameplay: { HitCounter: { XPosition: 1020 } } });
    expect(danserDefaults("landscape_16_9", "right")).toMatchObject({ Gameplay: { HitCounter: { XPosition: 140 } } });
  });

  it.each(layouts)("can give a player the other player's file (%s)", (layout) => {
    const overrides = presetOverrides(layout, "left", "right");
    const applied = deepMergeOverrides(danserDefaults(layout, "left"), overrides);
    const source = danserDefaults(layout, "right");
    for (const section of ["Gameplay", "Playfield", "Audio", "Objects"]) expect(applied[section]).toEqual(source[section]);
    expect(overrides).not.toHaveProperty("General");
    expect(overrides).not.toHaveProperty("Skin.CurrentSkin");

    expect(matchPreset(layout, "left", {})).toBe("left");
    expect(matchPreset(layout, "left", overrides)).toBe("right");
    expect(matchPreset(layout, "left", setAtPath(overrides, ["Skin", "Cursor", "Scale"], 1.23))).toBe("custom");
    expect(presetOverrides(layout, "left", "left")).toEqual({});
  });

  it.each(layouts)("copies what the left player shows, not only what was changed (%s)", (layout) => {
    const left = { Audio: { SampleVolume: 0.1 } };
    const right = copyToRight(left, layout);
    expect(right).toMatchObject(left);
    expect(readCursorScale(right, danserDefaults(layout, "right"))).toBe(readCursorScale(left, danserDefaults(layout, "left")));
    expect(readLeaderboardMode(right, danserDefaults(layout, "right"))).toBe(readLeaderboardMode(left, danserDefaults(layout, "left")));
  });
});
