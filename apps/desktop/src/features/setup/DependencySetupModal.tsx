import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DependenciesStatus, DependencyId, DependencyProgressEvent } from "../../shared/ipc";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Loader2,
  RefreshCw,
  X,
  XCircle
} from "lucide-react";

const MB = 1024 * 1024;

const PHASE_LABEL: Record<DependencyProgressEvent["phase"], string> = {
  downloading: "İndiriliyor",
  verifying: "SHA-256 doğrulanıyor",
  extracting: "Çıkarılıyor",
  done: "Hazır",
  error: "Hata"
};

function formatMB(bytes: number): string {
  return `${(bytes / MB).toFixed(1)} MB`;
}

export function DependencySetupModal({
  status,
  onCompleted,
  onClose
}: {
  status: DependenciesStatus;
  onCompleted: (updated: DependenciesStatus) => void;
  onClose?: () => void;
}) {
  const [selected, setSelected] = useState<Set<DependencyId>>(() => {
    const initial = new Set<DependencyId>();
    for (const c of status.components) {
      if (!c.installed && c.availableForPlatform) initial.add(c.id);
    }
    return initial;
  });
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<Partial<Record<DependencyId, DependencyProgressEvent>>>({});
  const unsubRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      unsubRef.current?.();
    };
  }, []);

  const toggle = useCallback(
    (id: DependencyId, locked: boolean) => {
      if (locked || installing) return;
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    [installing]
  );

  const totalBytes = useMemo(() => {
    let total = 0;
    for (const c of status.components) {
      if (selected.has(c.id) && !c.installed) total += c.sizeBytes;
    }
    return total;
  }, [selected, status.components]);

  const handleInstall = useCallback(async () => {
    const toInstall = Array.from(selected).filter((id) => {
      const comp = status.components.find((c) => c.id === id);
      return Boolean(comp && !comp.installed && comp.availableForPlatform);
    });
    if (toInstall.length === 0) return;
    setError(null);
    setInstalling(true);
    setProgress({});
    try {
      unsubRef.current?.();
      unsubRef.current = window.osuStudio.deps.onProgress((ev) => {
        setProgress((prev) => ({ ...prev, [ev.componentId]: ev }));
      });
      const updated = await window.osuStudio.deps.install(toInstall);
      if (updated.ready) onCompleted(updated);
      else setError("Bileşenler kuruldu ama bazı zorunlu bağımlılıklar eksik.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      unsubRef.current?.();
      unsubRef.current = null;
      setInstalling(false);
    }
  }, [onCompleted, selected, status.components]);

  const handleCancel = useCallback(() => {
    void window.osuStudio.deps.cancel();
  }, []);

  const dismissable = Boolean(status.ready) || installing === false && selected.size === 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="flex w-full max-w-2xl max-h-[85vh] flex-col rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] p-5">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white">Bağımlılık Kurulumu</h2>
            <p className="mt-0.5 text-xs text-[#A6A199]">
              Gerekli bileşenleri seçin ve indirin. Zorunlu olanlar kilitlidir.
            </p>
          </div>
          {dismissable && onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 text-[#A6A199] transition-colors hover:bg-[#141619] hover:text-[#E9E4DA]"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {error && (
          <div className="mb-4 flex items-center gap-2 rounded-md border border-red-500/30 bg-red-950/50 px-3 py-2 text-xs text-red-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex-1 space-y-2 overflow-y-auto pr-1">
          {status.components.map((c) => {
            const locked = Boolean(c.required || c.installed || !c.availableForPlatform);
            const checked = Boolean(c.installed) || selected.has(c.id);
            const p = progress[c.id];
            return (
              <div
                key={c.id}
                className="rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] p-3"
              >
                <div className="flex items-center justify-between gap-3">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={locked || installing}
                      onChange={() => toggle(c.id, locked)}
                      className="h-3.5 w-3.5 accent-[#E41B42]"
                    />
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-[#E9E4DA]">
                        {c.label}
                      </div>
                      <div className="truncate text-[11px] text-[#6F6B64]">{c.description}</div>
                    </div>
                  </label>
                  {c.installed ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                      <CheckCircle2 className="h-3 w-3" /> Hazır
                    </span>
                  ) : (
                    <span className="shrink-0 text-[11px] text-[#6F6B64] tabular-nums">
                      {formatMB(c.sizeBytes)}
                    </span>
                  )}
                </div>
                {!c.availableForPlatform && (
                  <p className="mt-1 text-[10px] text-[#6F6B64]">Bu platform için otomatik paket henüz mevcut değil.</p>
                )}
                {p && (
                  <div className="mt-2">
                    <div className="flex items-center justify-between text-[10px] text-[#A6A199]">
                      <span>{PHASE_LABEL[p.phase]}</span>
                      <span className="tabular-nums">
                        {formatMB(p.bytesDownloaded)} / {formatMB(p.totalBytes)}
                        {p.speedBps > 0 && ` · ${formatMB(p.speedBps)}/sn`}
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#1B1F23]">
                      <div
                        className="h-full rounded-full bg-[#E41B42] transition-all"
                        style={{ width: `${Math.min(100, Math.max(0, p.percent))}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-[#A6A199] tabular-nums">
            Tahmini indirme: <strong className="text-[#E9E4DA]">{formatMB(totalBytes)}</strong>
          </span>
          <div className="flex items-center gap-2">
            {installing ? (
              <button
                type="button"
                onClick={handleCancel}
                className="flex items-center gap-2 rounded-md border border-[rgba(233,228,218,0.08)] px-3.5 py-2 text-xs font-semibold text-[#E9E4DA] transition-colors hover:bg-[#141619]"
              >
                <XCircle className="h-3.5 w-3.5" />
                <span>İptal Et</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={selected.size === 0 || totalBytes === 0}
                onClick={handleInstall}
                className="flex items-center gap-2 rounded-md bg-[#E41B42] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#C81639] disabled:opacity-50"
              >
                {error ? (
                  <RefreshCw className="h-3.5 w-3.5" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                <span>{error ? "Tekrar Dene" : "Bileşenleri İndir"}</span>
              </button>
            )}
          </div>
        </div>

        {installing && (
          <div className="mt-3 flex items-center gap-2 text-[11px] text-[#A6A199]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E41B42]" />
            <span>Kurulum sürüyor, bu pencereyi kapatmayın.</span>
          </div>
        )}
      </div>
    </div>
  );
}
