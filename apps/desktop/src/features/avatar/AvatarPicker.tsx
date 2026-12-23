import { useEffect, useState, type DragEvent, type ReactElement } from "react";
import { ImagePlus, Loader2, User, X } from "lucide-react";

export interface AvatarPickerProps {
  label?: string;
  /** Avatar downloaded from the osu! API, shown while no manual picture is set. */
  autoAvatarPath?: string | null;
  manualAvatarPath: string | null;
  disabled?: boolean;
  onChange: (avatarPath: string | null) => void;
}

function describeError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  // Electron prefixes errors that cross the IPC boundary.
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
}

export function AvatarPicker({
  label = "Profil fotoğrafı",
  autoAvatarPath = null,
  manualAvatarPath,
  disabled = false,
  onChange
}: AvatarPickerProps): ReactElement {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const shownPath = manualAvatarPath ?? autoAvatarPath;
  const locked = disabled || importing;

  useEffect(() => {
    setPreviewUrl(null);
    if (!shownPath || !window.osuStudio?.assets?.getPreviewUrl) return;
    let active = true;
    void window.osuStudio.assets
      .getPreviewUrl(shownPath)
      .then((url) => {
        if (active) setPreviewUrl(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [shownPath]);

  const importAvatar = async (sourcePath?: string): Promise<void> => {
    setError(null);
    setImporting(true);
    try {
      const avatarPath = await window.osuStudio.assets.importAvatar(sourcePath);
      if (avatarPath) onChange(avatarPath);
    } catch (err: unknown) {
      setError(describeError(err));
    } finally {
      setImporting(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    setDragging(false);
    if (locked) return;
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    const sourcePath = window.osuStudio.getPathForFile(file);
    if (!sourcePath) {
      setError("Dosya yolu alınamadı. Seçici ile tekrar deneyin");
      return;
    }
    void importAvatar(sourcePath);
  };

  return (
    <div
      onDragOver={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!locked) setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragging(false);
        }
      }}
      onDrop={handleDrop}
      className={`min-w-0 rounded-lg border px-2.5 py-2 transition-colors duration-150 ${
        dragging
          ? "border-[#E41B42] bg-[#E41B42]/5"
          : "border-[rgba(233,228,218,0.08)] bg-[#141619]"
      }`}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-[#23292E] text-[#6F6B64]">
          {previewUrl ? (
            <img
              src={previewUrl}
              alt=""
              onError={() => setPreviewUrl(null)}
              className="h-full w-full object-cover"
            />
          ) : (
            <User className="h-4 w-4" strokeWidth={1.5} />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="truncate text-[11px] text-[#A6A199]">{label}</div>
          <div className="truncate text-xs text-[#E9E4DA]">
            {manualAvatarPath ? "Elle seçildi" : "Otomatik (osu! profili)"}
          </div>
        </div>

        {manualAvatarPath && (
          <button
            type="button"
            disabled={locked}
            onClick={() => {
              setError(null);
              onChange(null);
            }}
            title="Otomatik fotoğrafa dön"
            aria-label={`${label}: otomatik fotoğrafa dön`}
            className="studio-btn-ghost h-7 w-7 shrink-0 p-0 hover:text-[#E5484D]"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.5} />
          </button>
        )}
        <button
          type="button"
          disabled={locked}
          onClick={() => void importAvatar()}
          aria-label={`${label} seç`}
          className="studio-btn-secondary h-7 shrink-0 px-2.5 text-xs"
        >
          {importing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <ImagePlus className="h-3.5 w-3.5 text-[#A6A199]" strokeWidth={1.5} />
          )}
          Seç
        </button>
      </div>

      {error && <p className="mt-1.5 text-[11px] font-medium text-[#E5484D]">{error}</p>}
    </div>
  );
}
