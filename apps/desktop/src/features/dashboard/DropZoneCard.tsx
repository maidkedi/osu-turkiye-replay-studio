import { useState, type DragEvent, type ReactElement, type ReactNode } from "react";
import { FolderOpen, Upload, X } from "lucide-react";
import type { DialogFileFilter } from "../../shared/ipc";
import { getBaseName } from "./defaults";

export interface DropZoneCardProps {
  title: string;
  extensionLabel: string;
  required?: boolean;
  filePath: string | null;
  acceptExtensions: string[];
  dialogFilters: DialogFileFilter[];
  dialogTitle: string;
  icon: ReactNode;
  placeholder: string;
  busy?: boolean;
  onSelect: (filePath: string) => void;
  onClear?: () => void;
  footer?: ReactNode;
}

export function DropZoneCard({
  title,
  extensionLabel,
  required = false,
  filePath,
  acceptExtensions,
  dialogFilters,
  dialogTitle,
  icon,
  placeholder,
  busy = false,
  onSelect,
  onClear,
  footer
}: DropZoneCardProps): ReactElement {
  const [dragging, setDragging] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);

  const handleDragOver = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    if (!dragging) setDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    setDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    setDragging(false);
    setDropError(null);

    const file = event.dataTransfer.files?.[0];
    if (!file) return;

    const resolvedPath = window.osuStudio.getPathForFile(file);
    if (!resolvedPath) {
      setDropError("Dosya yolu alınamadı. Seçici ile tekrar deneyin");
      return;
    }

    const lower = resolvedPath.toLowerCase();
    const matches = acceptExtensions.some((ext) => lower.endsWith(ext.toLowerCase()));
    if (!matches) {
      setDropError(`Beklenen uzantı: ${acceptExtensions.join(", ")}`);
      return;
    }

    onSelect(resolvedPath);
  };

  const handleBrowse = async (): Promise<void> => {
    setDropError(null);
    const chosen = await window.osuStudio.dialog.openFile({
      title: dialogTitle,
      filters: dialogFilters
    });
    if (chosen) {
      onSelect(chosen);
    }
  };

  const hasFile = Boolean(filePath);

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={[
        "flex min-w-0 flex-col justify-between rounded-xl border p-3 transition-colors duration-150",
        dragging
          ? "border-[#E41B42] bg-[#E41B42]/5"
          : hasFile
            ? "border-[rgba(233,228,218,0.16)] bg-[#1B1F23]"
            : "border-[rgba(233,228,218,0.08)] bg-[#1B1F23] hover:border-[rgba(233,228,218,0.16)]"
      ].join(" ")}
    >
      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={[
                "flex h-4 w-4 shrink-0 items-center justify-center",
                hasFile ? "text-[#E9E4DA]" : "text-[#6F6B64]"
              ].join(" ")}
            >
              {icon}
            </span>
            <span className="truncate text-[13px] font-medium text-[#E9E4DA]">{title}</span>
            <span className="font-mono text-[11px] text-[#6F6B64]">{extensionLabel}</span>
            {required && !hasFile && (
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#E41B42]" title="Zorunlu" />
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {hasFile && onClear && (
              <button
                type="button"
                onClick={onClear}
                title="Temizle"
                aria-label={`${title} temizle`}
                className="studio-btn-ghost h-7 w-7 p-0 hover:text-[#E5484D]"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.5} />
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleBrowse()}
              disabled={busy}
              className="studio-btn-secondary h-7 px-2.5 text-xs"
            >
              <FolderOpen className="h-3.5 w-3.5 text-[#A6A199]" strokeWidth={1.5} />
              Seç
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleBrowse()}
          disabled={busy}
          className={[
            "flex w-full items-center gap-2.5 rounded-lg border border-dashed px-3 py-2 text-left transition-colors duration-150",
            dragging
              ? "border-[#E41B42] bg-[#E41B42]/10 text-[#E9E4DA]"
              : hasFile
                ? "border-[rgba(233,228,218,0.12)] bg-[#141619] text-[#E9E4DA] hover:border-[rgba(233,228,218,0.2)]"
                : "border-[rgba(233,228,218,0.10)] bg-[#141619] text-[#6F6B64] hover:border-[rgba(233,228,218,0.18)] hover:text-[#A6A199]"
          ].join(" ")}
        >
          <Upload className="h-3.5 w-3.5 shrink-0 text-[#6F6B64]" strokeWidth={1.5} />
          <div className="min-w-0 flex-1">
            {hasFile ? (
              <>
                <div
                  className="truncate text-xs font-medium text-[#E9E4DA]"
                  title={filePath ?? undefined}
                >
                  {getBaseName(filePath)}
                </div>
                <div
                  className="truncate font-mono text-[10px] text-[#6F6B64]"
                  title={filePath ?? undefined}
                >
                  {filePath}
                </div>
              </>
            ) : (
              <div className="truncate text-xs">
                {dragging ? "Dosyayı bırakın" : placeholder}
              </div>
            )}
          </div>
        </button>

        {dropError && (
          <p className="mt-1.5 text-[11px] font-medium text-[#E5484D]">{dropError}</p>
        )}
      </div>

      {footer && (
        <div className="mt-2.5 min-w-0 border-t border-[rgba(233,228,218,0.08)] pt-2.5">
          {footer}
        </div>
      )}
    </div>
  );
}
