import type { JSX } from "react";

export interface SkipIntroControlProps {
  value: boolean;
  disabled?: boolean;
  onChange: (skip: boolean) => void;
}

export function SkipIntroControl({ value, disabled = false, onChange }: SkipIntroControlProps): JSX.Element {
  return (
    <div className="flex items-center justify-between gap-3">
      <div>
        <div className="text-[11px] font-medium text-[#A6A199]">Şarkı girişini atla</div>
        <div className="text-[10px] text-[#6F6B64]">Video ilk notadan birkaç saniye önce başlar</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={value}
        aria-label="Şarkı girişini atla"
        disabled={disabled}
        onClick={() => onChange(!value)}
        className={[
          "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-150 disabled:opacity-40",
          value ? "bg-[#E41B42]" : "bg-[#2A3138]"
        ].join(" ")}
      >
        <span
          className={[
            "inline-block h-3.5 w-3.5 transform rounded-full bg-[#E9E4DA] transition-transform duration-150",
            value ? "translate-x-4.5" : "translate-x-1"
          ].join(" ")}
        />
      </button>
    </div>
  );
}
