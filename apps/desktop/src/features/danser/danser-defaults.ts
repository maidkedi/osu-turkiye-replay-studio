import type { VersusLayout, VersusSide } from "@osu-render/contracts";
import solo from "../../../../../config/Render.json";
import versusLeft from "../../../../../config/render 1v1 sol.json";
import versusRight from "../../../../../config/render 1v1 sag.json";
import verticalLeft from "../../../../../config/render 1v1 sol - shorts.json";
import verticalRight from "../../../../../config/render 1v1 sag - shorts.json";
import { deepCloneJson, isPlainObject, pruneMatchingOverrides, valuesEqual, type JsonRecord } from "./danser-helpers";

const VERSUS: Record<VersusLayout, Record<VersusSide, JsonRecord>> = {
  landscape_16_9: { left: versusLeft, right: versusRight },
  shorts_9_16: { left: verticalLeft, right: verticalRight }
};

/** The danser settings a render starts from. The renderer reads these same files from config/. */
export function danserDefaults(target: "solo" | VersusLayout, side: VersusSide = "left"): JsonRecord {
  return target === "solo" ? solo : VERSUS[target][side];
}

/**
 * What one 1v1 player has to override to look like `source`, one of the two default files of that
 * layout. Folders, window, skin and frame size are left out: the app sets those itself.
 */
export function presetOverrides(layout: VersusLayout, side: VersusSide, source: VersusSide): JsonRecord {
  const config = deepCloneJson(VERSUS[layout][source]);
  for (const section of ["General", "Graphics", "Input", "Debug"]) delete config[section];
  if (isPlainObject(config.Skin)) {
    delete config.Skin.CurrentSkin;
    delete config.Skin.FallbackSkin;
  }
  return pruneMatchingOverrides(config, VERSUS[layout][side]);
}

/** Which of the two files a player's settings are equal to, or "custom" once something was edited. */
export function matchPreset(layout: VersusLayout, side: VersusSide, overrides: JsonRecord): VersusSide | "custom" {
  const current = pruneMatchingOverrides(overrides, VERSUS[layout][side]);
  const other = side === "left" ? "right" : "left";
  if (Object.keys(current).length === 0) return side;
  return valuesEqual(current, presetOverrides(layout, side, other)) ? other : "custom";
}
