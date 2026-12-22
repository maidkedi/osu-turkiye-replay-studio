import type { JSX } from "react";
import { OsuLoginPanel } from "./OsuLoginPanel";
import { LEADERBOARD_OPTIONS, type LeaderboardMode } from "./leaderboard";

export interface LeaderboardControlProps {
  value: LeaderboardMode;
  disabled?: boolean;
  /** Off for the second of two players with the same choice, so notes and login show once. */
  showDetails?: boolean;
  onChange: (mode: Exclude<LeaderboardMode, "custom">) => void;
}

export function LeaderboardControl({ value, disabled = false, showDetails = true, onChange }: LeaderboardControlProps): JSX.Element {
  return (
    <div className="space-y-1.5">
      <label className="block space-y-1.5">
        <span className="text-[11px] font-medium text-[#A6A199]">Skor tablosu (leaderboard)</span>
        <select
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value as Exclude<LeaderboardMode, "custom">)}
          className="studio-select h-9 w-full disabled:opacity-40"
        >
          {LEADERBOARD_OPTIONS.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
          {value === "custom" && (
            <option value="custom" disabled>
              Özel (Danser ayarları)
            </option>
          )}
        </select>
      </label>
      {showDetails && value === "global" && (
        <p className="text-[10px] text-[#6F6B64]">
          Ayarlar'daki osu! API bilgilerini kullanır. Bilgiler yoksa veya yanlışsa sadece oyuncunun satırı görünür.
        </p>
      )}
      {showDetails && value === "country" && <OsuLoginPanel />}
    </div>
  );
}
