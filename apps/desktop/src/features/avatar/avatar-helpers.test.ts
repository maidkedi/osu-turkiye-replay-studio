import { describe, expect, it } from "vitest";
import { createInitialRenderContext } from "../dashboard/defaults";
import { withManualAvatar } from "./avatar-helpers";

describe("withManualAvatar", () => {
  const base = createInitialRenderContext();
  const context = { ...base, player: { ...base.player, avatarPath: "C:/cache/avatars/1.png" } };

  it("replaces only the avatar and leaves the source context untouched", () => {
    const result = withManualAvatar(context, "C:/cache/avatars/manual/a.png");
    expect(result.player).toEqual({ ...context.player, avatarPath: "C:/cache/avatars/manual/a.png" });
    expect(context.player.avatarPath).toBe("C:/cache/avatars/1.png");
  });

  it("falls back to the osu! avatar when no manual picture is set", () => {
    expect(withManualAvatar(context, null).player.avatarPath).toBe("C:/cache/avatars/1.png");
  });
});
