import { useCallback, useEffect, useRef, useState } from "react";
import type { BootstrapStatus } from "@osu-render/contracts";
import type { DependenciesStatus, DependencyId, DependencyProgressEvent, UpdaterStatus } from "../../shared/ipc";
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  Film,
  Loader2,
  RefreshCw,
  Terminal,
  XCircle
} from "lucide-react";

interface NvencResult {
  ok: boolean;
  message: string;
  encoder: string;
}

function StatusBadge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-medium ${
        ok
          ? "bg-emerald-500/15 text-emerald-300"
          : "bg-red-500/15 text-red-300"
      }`}
    >
      {ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
      <span>{label}</span>
    </span>
  );
}

export function DependencyHealthCard() {
  const [status, setStatus] = useState<BootstrapStatus | null>(null);
  const [depsStatus, setDepsStatus] = useState<DependenciesStatus | null>(null);
  const [updaterStatus, setUpdaterStatus] = useState<UpdaterStatus | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [installingId, setInstallingId] = useState<DependencyId | null>(null);
  const [depProgress, setDepProgress] = useState<DependencyProgressEvent | null>(null);
  const [nvencResult, setNvencResult] = useState<NvencResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const unsubRef = useRef<(() => void) | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [data, deps, upd] = await Promise.all([
        window.osuStudio.bootstrap.getStatus(),
        window.osuStudio.deps?.status ? window.osuStudio.deps.status().catch(() => null) : Promise.resolve(null),
        window.osuStudio.updater?.getStatus ? window.osuStudio.updater.getStatus().catch(() => null) : Promise.resolve(null)
      ]);
      setStatus(data);
      setDepsStatus(deps);
      setUpdaterStatus(upd);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    const unsubUpd = window.osuStudio.updater?.onStateChange
      ? window.osuStudio.updater.onStateChange((next) => setUpdaterStatus(next))
      : undefined;
    return () => {
      unsubRef.current?.();
      unsubUpd?.();
    };
  }, [loadStatus]);

  const handleCheckUpdate = async () => {
    if (!window.osuStudio.updater?.check) return;
    setCheckingUpdate(true);
    try {
      const res = await window.osuStudio.updater.check();
      setUpdaterStatus(res);
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleInstallComponent = async (componentId: DependencyId) => {
    if (!window.osuStudio.deps?.install) return;
    setInstallingId(componentId);
    setDepProgress(null);
    setError(null);
    try {
      unsubRef.current?.();
      unsubRef.current = window.osuStudio.deps.onProgress((ev) => {
        if (ev.componentId === componentId) {
          setDepProgress(ev);
        }
      });
      const updated = await window.osuStudio.deps.install([componentId]);
      setDepsStatus(updated);
      const fresh = await window.osuStudio.bootstrap.getStatus().catch(() => null);
      if (fresh) setStatus(fresh);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      unsubRef.current?.();
      unsubRef.current = null;
      setInstallingId(null);
    }
  };

  const handleVerifyAndTest = async () => {
    setVerifying(true);
    setError(null);
    setNvencResult(null);
    try {
      const verified = await window.osuStudio.bootstrap.runVerify();
      setStatus(verified);
      const nvenc = await window.osuStudio.bootstrap.testNvenc();
      setNvencResult(nvenc);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setVerifying(false);
    }
  };

  const danserOk = Boolean(status?.danser.installed);
  const ffmpegOk = Boolean(status?.ffmpeg.installed && status?.ffmpeg.ffmpegPath);
  const ffprobeOk = Boolean(status?.ffmpeg.installed && status?.ffmpeg.ffprobePath);
  const nvencOk = Boolean(
    nvencResult
      ? nvencResult.ok
      : status?.ffmpeg.nvencSupported && status?.ffmpeg.nvencSmokeTestPassed
  );

  return (
    <section className="rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-white">
            Bağımlılık ve Donanım Sağlığı
          </h2>
          <p className="mt-0.5 text-xs text-[#A6A199]">
            danser-go, FFmpeg, FFprobe, NVENC ve Taiko/Catch/Mania motorları.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {updaterStatus && (
            <button
              type="button"
              disabled={checkingUpdate || updaterStatus.phase === "checking" || updaterStatus.phase === "downloading"}
              onClick={() => void handleCheckUpdate()}
              className="studio-btn-secondary h-8 px-3 text-xs"
            >
              {checkingUpdate || updaterStatus.phase === "checking" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              <span>
                v{updaterStatus.currentVersion} ·{" "}
                {updaterStatus.phase === "up-to-date"
                  ? "Güncel"
                  : updaterStatus.phase === "available" || updaterStatus.phase === "portable-available"
                    ? `v${updaterStatus.latestVersion} mevcut`
                    : "Güncelleme Denetle"}
              </span>
            </button>
          )}
          <button
            type="button"
            disabled={verifying}
            onClick={handleVerifyAndTest}
            className="flex items-center gap-2 rounded-md bg-[#E41B42] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#C81639] disabled:opacity-50"
          >
            {verifying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span>
              {verifying ? "Doğrulanıyor..." : "Doğrula / NVENC Test Et"}
            </span>
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-4 flex items-center gap-2 rounded-md border border-red-500/30 bg-red-950/50 px-3 py-2 text-xs text-red-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {nvencResult && (
        <div
          className={`mb-4 flex items-center justify-between rounded-md border px-3 py-2 text-xs ${
            nvencResult.ok
              ? "border-emerald-500/30 bg-emerald-950/40 text-emerald-200"
              : "border-amber-500/30 bg-amber-950/40 text-amber-200"
          }`}
        >
          <span className="flex items-center gap-2">
            {nvencResult.ok ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-amber-400" />
            )}
            <span>
              <strong>{nvencResult.encoder}</strong>: {nvencResult.message}
            </span>
          </span>
        </div>
      )}

      {loading && !status ? (
        <div className="flex items-center gap-2 py-4 text-xs text-[#A6A199]">
          <Loader2 className="h-4 w-4 animate-spin text-[#E41B42]" />
          <span>Bağımlılık durumu kontrol ediliyor...</span>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
          {/* danser-go */}
          <div className="rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-[#E9E4DA]">
                <Terminal className="h-3.5 w-3.5 text-[#E41B42]" />
                danser-go
              </span>
              <StatusBadge ok={danserOk} label={danserOk ? "Hazır" : "Eksik"} />
            </div>
            <p className="truncate font-mono text-[11px] text-[#A6A199]" title={status?.danser.binaryPath}>
              {status?.danser.binaryPath || "Kurulu değil"}
            </p>
            {status?.danser.supportedFlags && (
              <p className="mt-1 text-[10px] text-[#6F6B64] tabular-nums">
                {status.danser.supportedFlags.length} CLI bayrağı algılandı
              </p>
            )}
          </div>

          {/* ffmpeg */}
          <div className="rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-[#E9E4DA]">
                <Film className="h-3.5 w-3.5 text-[#A6A199]" />
                ffmpeg
              </span>
              <StatusBadge ok={ffmpegOk} label={ffmpegOk ? "Hazır" : "Eksik"} />
            </div>
            <p className="truncate font-mono text-[11px] text-[#A6A199]" title={status?.ffmpeg.ffmpegPath}>
              {status?.ffmpeg.ffmpegPath || "Kurulu değil"}
            </p>
            <p className="mt-1 truncate text-[10px] text-[#6F6B64]" title={status?.ffmpeg.version}>
              {status?.ffmpeg.version || "Sürüm bilinmiyor"}
            </p>
          </div>

          {/* ffprobe */}
          <div className="rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-[#E9E4DA]">
                <Film className="h-3.5 w-3.5 text-[#A6A199]" strokeWidth={1.5} />
                ffprobe
              </span>
              <StatusBadge ok={ffprobeOk} label={ffprobeOk ? "Hazır" : "Eksik"} />
            </div>
            <p className="truncate font-mono text-[11px] text-[#A6A199]" title={status?.ffmpeg.ffprobePath}>
              {status?.ffmpeg.ffprobePath || "Kurulu değil"}
            </p>
            <p className="mt-1 text-[10px] text-[#6F6B64]">
              Süre ve akış analizi
            </p>
          </div>

          {/* RTX 4060 h264_nvenc */}
          <div className="rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-[#E9E4DA]">
                <Cpu className="h-3.5 w-3.5 text-emerald-400" />
                h264_nvenc
              </span>
              <StatusBadge ok={nvencOk} label={nvencOk ? "Aktif" : "Pasif"} />
            </div>
            <p className="text-[11px] text-[#A6A199]">
              RTX 4060 GPU Kodlama
            </p>
            <p className="mt-1 text-[10px] text-[#6F6B64]">
              {status?.ffmpeg.libx264Supported
                ? "Yedek libx264 hazır"
                : "Yedek kodlayıcı doğrulanmadı"}
            </p>
          </div>

          {/* Python multi-mode renderers */}
          <div className="rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-[#E9E4DA]">
                <Terminal className="h-3.5 w-3.5 shrink-0 text-[#A6A199]" strokeWidth={1.5} />
                <span className="truncate">Mod Motorları</span>
              </span>
              <StatusBadge
                ok={Boolean(status?.pyRenderers?.installed)}
                label={status?.pyRenderers?.installed ? "Hazır" : "Eksik"}
              />
            </div>
            <p className="truncate font-mono text-[11px] text-[#A6A199]" title={status?.pyRenderers?.pythonPath}>
              Python 3.12 (Taiko/Catch/Mania)
            </p>
            <p className="mt-1 text-[10px] text-[#6F6B64]">
              {[
                status?.pyRenderers?.taikoReady ? "Taiko ✓" : "Taiko ×",
                status?.pyRenderers?.catchReady ? "Catch ✓" : "Catch ×",
                status?.pyRenderers?.maniaReady ? "Mania ✓" : "Mania ×"
              ].join(" · ")}
            </p>
          </div>
        </div>
      )}

      {depsStatus && (
        <div className="mt-4 border-t border-[rgba(233,228,218,0.08)] pt-4">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="text-xs font-semibold text-[#E9E4DA]">
              İsteğe Bağlı Bileşen Yönetimi (Kalıcı Kullanıcı Dizini)
            </span>
            <span className="truncate font-mono text-[10px] text-[#6F6B64]" title={depsStatus.binRoot}>
              {depsStatus.binRoot}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {depsStatus.components.map((comp) => {
              const busy = installingId === comp.id;
              return (
                <div
                  key={comp.id}
                  className="flex flex-col justify-between gap-2 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] p-3"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-medium text-[#E9E4DA]">{comp.label}</span>
                      <StatusBadge ok={comp.installed} label={comp.installed ? comp.installedVersion ?? "Hazır" : "Eksik"} />
                    </div>
                    <p className="mt-1 text-[10px] text-[#6F6B64]">
                      Hedef: {comp.targetVersion}
                      {comp.sizeBytes > 0 ? ` · ${(comp.sizeBytes / (1024 * 1024)).toFixed(1)} MB` : ""}
                    </p>
                  </div>
                  {busy && depProgress && (
                    <div>
                      <div className="flex justify-between text-[10px] text-[#A6A199]">
                        <span className="truncate">{depProgress.message}</span>
                        <span className="tabular-nums">%{depProgress.percent}</span>
                      </div>
                      <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-[#1B1F23]">
                        <div
                          className="h-full rounded-full bg-[#E41B42]"
                          style={{ width: `${Math.min(100, Math.max(0, depProgress.percent))}%` }}
                        />
                      </div>
                    </div>
                  )}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={installingId !== null || !comp.availableForPlatform}
                      onClick={() => void handleInstallComponent(comp.id)}
                      className="studio-btn-secondary h-7 flex-1 justify-center text-[11px] disabled:opacity-40"
                    >
                      {busy ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Download className="h-3 w-3" />
                      )}
                      <span>{comp.installed ? "Yeniden İndir / Onar" : "İndir"}</span>
                    </button>
                    {busy && (
                      <button
                        type="button"
                        onClick={() => void window.osuStudio.deps.cancel()}
                        className="studio-btn-ghost h-7 px-2 text-[11px] text-[#E5484D]"
                      >
                        İptal
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
