import { describe, expect, it } from "vitest";
import {
  countOverrideLeaves,
  deleteAtPath,
  hsvToHex,
  pruneMatchingOverrides,
  setAtPath
} from "./danser-helpers";

describe("danser-helpers", () => {
  const base = {
    Gameplay: {
      PPCounter: { Show: true, XPosition: 1355, Scale: 1 },
      HitCounter: { Show: true, Opacity: 1 }
    },
    Playfield: {
      Background: {
        Dim: { Normal: 0.88 }
      }
    }
  };

  it("prunes overrides that match base config and counts remaining leaves", () => {
    const draft = setAtPath(
      setAtPath({}, ["Gameplay", "PPCounter", "Show"], true),
      ["Playfield", "Background", "Dim", "Normal"],
      0.95
    );
    const pruned = pruneMatchingOverrides(draft, base);
    expect(pruned).toEqual({
      Playfield: { Background: { Dim: { Normal: 0.95 } } }
    });
    expect(countOverrideLeaves(pruned)).toBe(1);

    const cleared = deleteAtPath(pruned, ["Playfield", "Background", "Dim", "Normal"]);
    expect(cleared).toEqual({});
    expect(countOverrideLeaves(cleared)).toBe(0);
  });

  it("converts HSV colors to hex cleanly", () => {
    expect(hsvToHex(0, 1, 1)).toBe("#ff0000");
    expect(hsvToHex(0, 0, 1)).toBe("#ffffff");
    expect(hsvToHex(0, 0, 0)).toBe("#000000");
  });
});
