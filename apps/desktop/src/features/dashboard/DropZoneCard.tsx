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
      setDropError("Dosya yolu alınamadı. Seçici ile tekrar deneyin.");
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
        "group relative flex flex-col justify-between rounded-xl border p-3.5 transition-colors",
        dragging
          ? "border-[#FF66AA] bg-[#FF66AA]/10"
          : hasFile
            ? "border-[#FF66AA]/40 bg-[#121722]"
            : "border-[#1F2937] bg-[#121722] hover:border-[#374151]"
      ].join(" ")}
    >
      <div>
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={[
                "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border",
                hasFile
                  ? "border-[#FF66AA]/40 bg-[#FF66AA]/15 text-[#FF66AA]"
                  : "border-[#1F2937] bg-[#0B0E14] text-slate-400"
              ].join(" ")}
            >
              {icon}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-xs font-semibold text-slate-100">{title}</span>
                <span className="rounded bg-[#0B0E14] px-1.5 py-0.5 font-mono text-[10px] text-slate-400 border border-[#1F2937]">
                  {extensionLabel}
                </span>
              </div>
              <span className="text-[11px] text-slate-500">
                {required ? "Zorunlu" : "Opsiyonel"}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1">
            {hasFile && onClear && (
              <button
                type="button"
                onClick={onClear}
                title="Temizle"
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#1F2937] bg-[#0B0E14] text-slate-400 transition-colors hover:border-rose-500/40 hover:text-rose-400"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleBrowse()}
              disabled={busy}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 text-xs font-medium text-slate-200 transition-colors hover:border-[#FF66AA]/50 hover:text-white disabled:opacity-50"
            >
              <FolderOpen className="h-3.5 w-3.5 text-[#FF66AA]" />
              Seç
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleBrowse()}
          disabled={busy}
          className={[
            "flex w-full items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-left transition-colors",
            dragging
              ? "border-[#FF66AA] bg-[#FF66AA]/10 text-white"
              : hasFile
                ? "border-[#1F2937] bg-[#0B0E14]/90 text-slate-200 hover:border-[#374151]"
                : "border-[#1F2937] bg-[#0B0E14]/60 text-slate-500 hover:border-[#374151] hover:text-slate-300"
          ].join(" ")}
        >
          <Upload className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          <div className="min-w-0 flex-1">
            {hasFile ? (
              <>
                <div className="truncate text-xs font-medium text-slate-100" title={filePath ?? undefined}>
                  {getBaseName(filePath)}
                </div>
                <div className="truncate font-mono text-[10px] text-slate-500" title={filePath ?? undefined}>
                  {filePath}
                </div>
              </>
            ) : (
              <div className="truncate text-xs">
                {dragging ? "Dosyayı buraya bırakın..." : placeholder}
              </div>
            )}
          </div>
        </button>

        {dropError && (
          <p className="mt-1.5 text-[11px] font-medium text-rose-400">{dropError}</p>
        )}
      </div>

      {footer && <div className="mt-2.5 pt-2.5 border-t border-[#1F2937]/80">{footer}</div>}
    </div>
  );
}
