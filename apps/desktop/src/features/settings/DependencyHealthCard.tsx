import { useCallback, useEffect, useState } from "react";
import type { BootstrapStatus } from "@osu-render/contracts";
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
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
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [nvencResult, setNvencResult] = useState<NvencResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await window.osuStudio.bootstrap.getStatus();
      setStatus(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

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
            {verifying ? "Doğrulanıyor..." : "İndir / Doğrula / NVENC Test Et"}
          </span>
        </button>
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
    </section>
  );
}
