import { RotateCcw } from "lucide-react";
import type { JSX } from "react";

export const DEFAULT_CURSOR_SCALE = 0.69;
export const MIN_CURSOR_SCALE = 0.3;
export const MAX_CURSOR_SCALE = 2.0;

export function readCursorScale(profile: Record<string, unknown> | undefined): number {
  const skin = profile?.Skin;
  if (skin && typeof skin === "object") {
    const cursor = (skin as Record<string, unknown>).Cursor;
    if (cursor && typeof cursor === "object") {
      const scale = (cursor as Record<string, unknown>).Scale;
      if (typeof scale === "number" && Number.isFinite(scale) && scale > 0) {
        return Math.min(MAX_CURSOR_SCALE, Math.max(MIN_CURSOR_SCALE, Number(scale.toFixed(2))));
      }
    }
  }
  return DEFAULT_CURSOR_SCALE;
}

export function applyCursorScale(
  profile: Record<string, unknown> | undefined,
  scale: number
): Record<string, unknown> {
  const clamped = Math.min(MAX_CURSOR_SCALE, Math.max(MIN_CURSOR_SCALE, Number(scale.toFixed(2))));
  const base = profile ? structuredClone(profile) : {};
  const skin =
    base.Skin && typeof base.Skin === "object"
      ? (base.Skin as Record<string, unknown>)
      : {};
  const cursor =
    skin.Cursor && typeof skin.Cursor === "object"
      ? (skin.Cursor as Record<string, unknown>)
      : {};
  cursor.Scale = clamped;
  skin.Cursor = cursor;
  base.Skin = skin;
  return base;
}

export interface CursorSizeControlProps {
  label?: string;
  value: number;
  disabled?: boolean;
  disabledReason?: string;
  compact?: boolean;
  onChange: (nextScale: number) => void;
}

export function CursorSizeControl({
  label = "İmleç boyutu",
  value,
  disabled = false,
  disabledReason,
  compact = false,
  onChange
}: CursorSizeControlProps): JSX.Element {
  const clamped = Math.min(MAX_CURSOR_SCALE, Math.max(MIN_CURSOR_SCALE, value));
  const isModified = Math.abs(clamped - DEFAULT_CURSOR_SCALE) >= 0.005;

  return (
    <div className={compact ? "space-y-1.5" : "space-y-2"}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-[#A6A199]">{label}</span>
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[11px] font-semibold tabular-nums text-[#E9E4DA]">
            {clamped.toFixed(2)}×
          </span>
          {isModified && !disabled && (
            <button
              type="button"
              onClick={() => onChange(DEFAULT_CURSOR_SCALE)}
              title={`Varsayılana dön (${DEFAULT_CURSOR_SCALE.toFixed(2)}×)`}
              className="inline-flex h-5 w-5 items-center justify-center rounded border border-[rgba(233,228,218,0.12)] bg-[#141619] text-[#A6A199] hover:text-[#E9E4DA]"
            >
              <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2.5">
        <input
          type="range"
          min={MIN_CURSOR_SCALE}
          max={MAX_CURSOR_SCALE}
          step={0.01}
          value={clamped}
          disabled={disabled}
          onChange={(e) => onChange(Number(e.target.value))}
          aria-label={label}
          className="h-1 flex-1 accent-[#E41B42] disabled:cursor-not-allowed disabled:opacity-40"
        />
        <input
          type="number"
          min={MIN_CURSOR_SCALE}
          max={MAX_CURSOR_SCALE}
          step={0.05}
          value={clamped}
          disabled={disabled}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n)) onChange(n);
          }}
          aria-label={`${label} sayı`}
          className="studio-input h-7 w-16 px-1.5 text-center font-mono text-[11px] tabular-nums disabled:opacity-40"
        />
      </div>

      {disabled && disabledReason && (
        <p className="text-[10px] text-[#6F6B64]">{disabledReason}</p>
      )}
    </div>
  );
}

export function formatGameModeBadge(gameMode: number | undefined): {
  label: string;
  engine: string;
  isStandard: boolean;
} {
  switch (gameMode) {
    case 1:
      return { label: "osu!taiko", engine: "taiko-renderer", isStandard: false };
    case 2:
      return { label: "osu!catch", engine: "catch-renderer", isStandard: false };
    case 3:
      return { label: "osu!mania", engine: "mania-renderer", isStandard: false };
    default:
      return { label: "osu!standard", engine: "danser", isStandard: true };
  }
}
