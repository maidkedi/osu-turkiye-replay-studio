import { DanserProfilesSchema, resolveVersusProfile, withVersusProfile, type VersusLayout } from "@osu-render/contracts";
import { describe, expect, it } from "vitest";
import { versusSideLabel } from "./versus-helpers";

const H = "landscape_16_9" as const;
const V = "shorts_9_16" as const;
const size = (scale: number) => ({ Skin: { Cursor: { Scale: scale } } });
const all = (p: Parameters<typeof resolveVersusProfile>[0]) =>
  ([H, V] as VersusLayout[]).flatMap((l) => [resolveVersusProfile(p, l, "left"), resolveVersusProfile(p, l, "right")]);

describe("1v1 danser profiles", () => {
  it("uses the old shared profile for every player until something is saved", () => {
    const old = DanserProfilesSchema.parse({ solo: {}, versus: size(1) });
    expect(all(old)).toEqual([size(1), size(1), size(1), size(1)]);
    expect(all(undefined)).toEqual([{}, {}, {}, {}]);
  });

  it("changes one player without changing the other", () => {
    const old = DanserProfilesSchema.parse({ solo: size(9), versus: size(1) });
    const left = withVersusProfile(old, H, "left", size(2));
    expect(all(left).slice(0, 2)).toEqual([size(2), size(1)]);
    const right = withVersusProfile(old, H, "right", size(3));
    expect(all(right).slice(0, 2)).toEqual([size(1), size(3)]);
    expect(right.solo).toEqual(size(9));
  });

  it("keeps all four apart, through saving and loading", () => {
    let p = withVersusProfile(undefined, V, "right", size(4));
    p = withVersusProfile(p, V, "left", size(3));
    p = withVersusProfile(p, H, "right", size(2));
    p = withVersusProfile(p, H, "left", size(1));
    expect(all(DanserProfilesSchema.parse(JSON.parse(JSON.stringify(p))))).toEqual([size(1), size(2), size(3), size(4)]);
    expect(resolveVersusProfile(withVersusProfile(p, V, "right", {}), V, "right")).toEqual({});
  });

  it("calls the players top and bottom in vertical", () => {
    expect([versusSideLabel(V, "left"), versusSideLabel(V, "right")]).toEqual(["Üst oyuncu (P1)", "Alt oyuncu (P2)"]);
  });
});
