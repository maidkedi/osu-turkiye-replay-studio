import type { JSX } from "react";
import { Copy } from "lucide-react";
import {
  resolveVersusProfile,
  withVersusProfile,
  type DanserProfiles,
  type VersusLayout,
  type VersusSide
} from "@osu-render/contracts";
import { CursorSizeControl, applyCursorScale, readCursorScale } from "../danser/CursorSizeControl";
import { danserDefaults } from "../danser/danser-defaults";
import { LeaderboardControl } from "../danser/LeaderboardControl";
import { applyLeaderboardMode, readLeaderboardMode } from "../danser/leaderboard";
import { SkipIntroControl } from "../danser/SkipIntroControl";
import { applySkipIntro, readSkipIntro } from "../danser/skip-intro";
import { versusSideLabel } from "./versus-helpers";

export interface VersusPlayerSettingsProps {
  profiles: DanserProfiles | undefined;
  layout: VersusLayout;
  disabled?: boolean;
  disabledReason?: string;
  onChange: (update: (profiles: DanserProfiles | undefined) => DanserProfiles) => void;
}

/** The two players start from different files, so what is shown on the left has to be written out. */
export function copyToRight(left: Record<string, unknown>, layout: VersusLayout): Record<string, unknown> {
  const defaults = danserDefaults(layout, "left");
  const copy = applyCursorScale(left, readCursorScale(left, defaults));
  const mode = readLeaderboardMode(left, defaults);
  return mode === "custom" ? copy : applyLeaderboardMode(copy, mode);
}

/** Cursor size and leaderboard for each 1v1 player, and one intro switch shared by both. */
export function VersusPlayerSettings({
  profiles,
  layout,
  disabled = false,
  disabledReason,
  onChange
}: VersusPlayerSettingsProps): JSX.Element {
  const vertical = layout === "shorts_9_16";
  const modeOf = (side: VersusSide) =>
    readLeaderboardMode(resolveVersusProfile(profiles, layout, side), danserDefaults(layout, side));

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-[#E9E4DA]">
          Oyuncu ayarları ({vertical ? "Dikey" : "Yatay"} 1v1)
        </span>
        <button
          type="button"
          disabled={disabled}
          title="İmleç, skor tablosu ve değiştirdiğiniz Danser ayarlarını kopyalar; sayaçların varsayılan yerleri aynı kalır"
          onClick={() =>
            onChange((p) => withVersusProfile(p, layout, "right", copyToRight(resolveVersusProfile(p, layout, "left"), layout)))
          }
          className="inline-flex items-center gap-1.5 rounded border border-[rgba(233,228,218,0.12)] bg-[#1B1F23] px-2 py-0.5 text-[10px] font-medium text-[#A6A199] hover:text-[#E9E4DA] disabled:opacity-40"
        >
          <Copy className="h-3 w-3" strokeWidth={1.5} />
          <span>{vertical ? "Üsttekini alta kopyala" : "Soldakini sağa kopyala"}</span>
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {(["left", "right"] as const).map((side) => {
          const profile = resolveVersusProfile(profiles, layout, side);
          const save = (edit: (current: Record<string, unknown>) => Record<string, unknown>) =>
            onChange((p) => withVersusProfile(p, layout, side, edit(resolveVersusProfile(p, layout, side))));
          const label = versusSideLabel(layout, side);
          return (
            <div key={side} data-side={side} className="min-w-0 space-y-2.5">
              <CursorSizeControl
                label={`${label} · imleç`}
                compact
                value={readCursorScale(profile, danserDefaults(layout, side))}
                defaultValue={readCursorScale(undefined, danserDefaults(layout, side))}
                disabled={disabled}
                onChange={(scale) => save((current) => applyCursorScale(current, scale))}
              />
              <LeaderboardControl
                value={modeOf(side)}
                disabled={disabled}
                showDetails={side === "left" || modeOf("left") !== modeOf("right")}
                onChange={(mode) => save((current) => applyLeaderboardMode(current, mode))}
              />
            </div>
          );
        })}
      </div>
      {/* One switch for both: the render takes this setting from the left (top) player. */}
      <SkipIntroControl
        value={readSkipIntro(resolveVersusProfile(profiles, layout, "left"), danserDefaults(layout, "left"))}
        disabled={disabled}
        onChange={(skip) =>
          onChange((p) => withVersusProfile(p, layout, "left", applySkipIntro(resolveVersusProfile(p, layout, "left"), skip)))
        }
      />
      {disabled && disabledReason && <p className="text-[10px] text-[#6F6B64]">{disabledReason}</p>}
    </div>
  );
}
