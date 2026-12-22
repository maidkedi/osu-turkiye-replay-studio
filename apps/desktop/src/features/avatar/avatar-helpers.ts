import type { RenderContext } from "@osu-render/contracts";

/** Returns the context with the manual picture in place of the osu! avatar, if one is set. */
export function withManualAvatar(
  context: RenderContext,
  manualAvatarPath: string | null
): RenderContext {
  if (!manualAvatarPath) return context;
  return { ...context, player: { ...context.player, avatarPath: manualAvatarPath } };
}
