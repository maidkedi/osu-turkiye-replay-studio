import { useCallback, useEffect, useState } from "react";
import type { UpdaterStatus } from "../shared/ipc";

type Props = { activeJobCount: number };

const HIDDEN_PHASES = new Set(["idle", "checking", "up-to-date"]);

function formatSpeed(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
  return `${(bytes / 1024 / 1024).toFixed(1)} MB/s`;
}

export function UpdateBanner({ activeJobCount }: Props) {
  const [status, setStatus] = useState<UpdaterStatus | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [inlineMessage, setInlineMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!window.osuStudio?.updater) return;
    let alive = true;
    window.osuStudio.updater
      .getStatus()
      .then((s) => {
        if (alive) setStatus(s ?? null);
      })
      .catch(() => undefined);

    const unsubscribe = window.osuStudio.updater.onStateChange((next) => {
      if (!alive) return;
      setStatus(next ?? null);
      setDismissed(false);
      setInlineMessage(null);
    });

    return () => {
      alive = false;
      if (typeof unsubscribe === "function") unsubscribe();
    };
  }, []);

  const restart = useCallback(async () => {
    const result = await window.osuStudio.updater.installNow();
    if (result && result.ok === false && result.message) {
      setInlineMessage(result.message);
    }
  }, []);

  if (!status || dismissed || HIDDEN_PHASES.has(status.phase)) return null;

  const version = status.latestVersion ?? "";
  const percent = Math.max(0, Math.min(100, Math.round(status.percent ?? 0)));
  const speed = formatSpeed(status.bytesPerSecond);
  const busy = activeJobCount > 0;

  let body: React.ReactNode = null;
  let progress: number | null = null;

  if (status.phase === "available") {
    body = (
      <>
        <span className="text-[#E9E4DA]">
          Yeni sürüm <span className="font-semibold">v{version}</span> mevcut
        </span>
        <button
          type="button"
          onClick={() => window.osuStudio.updater.download()}
          className="rounded bg-[#E41B42] px-2.5 py-1 text-[11px] font-medium text-[#E9E4DA] transition hover:bg-[#c8153a]"
        >
          İndir
        </button>
      </>
    );
  } else if (status.phase === "downloading") {
    body = (
      <span className="text-[#E9E4DA]">
        v{version} indiriliyor: <span className="font-semibold">%{percent}</span>
        {speed ? <span className="ml-2 text-[#A6A199]">{speed}</span> : null}
      </span>
    );
    progress = percent;
  } else if (status.phase === "downloaded") {
    body = (
      <>
        <span className="text-[#E9E4DA]">
          v{version} indirildi
        </span>
        {busy ? (
          <span className="text-[11px] text-amber-400/90">Aktif render bitince yükleyin</span>
        ) : null}
        <button
          type="button"
          disabled={busy}
          onClick={() => void restart()}
          className="rounded bg-[#E41B42] px-2.5 py-1 text-[11px] font-medium text-[#E9E4DA] transition hover:bg-[#c8153a] disabled:cursor-not-allowed disabled:opacity-40"
        >
          Yeniden Başlat ve Güncelle
        </button>
      </>
    );
  } else if (status.phase === "portable-available") {
    body = (
      <>
        <span className="text-[#E9E4DA]">
          Yeni sürüm <span className="font-semibold">v{version}</span> mevcut
        </span>
        <button
          type="button"
          onClick={() => window.osuStudio.updater.download()}
          className="rounded bg-[#E41B42] px-2.5 py-1 text-[11px] font-medium text-[#E9E4DA] transition hover:bg-[#c8153a]"
        >
          GitHub'dan İndir
        </button>
      </>
    );
  } else if (status.phase === "error" && status.error) {
    body = <span className="text-[#E9E4DA]">{status.error}</span>;
  } else {
    return null;
  }

  return (
    <div
      className="fixed inset-x-0 top-0 z-50 border-b bg-[#1B1F23]/95 backdrop-blur"
      style={{ borderColor: "rgba(233,228,218,0.08)" }}
    >
      <div className="flex h-9 items-center gap-3 px-3 text-xs">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#E41B42]" />
        <div className="flex min-w-0 flex-1 items-center gap-3 truncate">{body}</div>
        {inlineMessage ? (
          <span className="truncate text-[11px] text-[#A6A199]">{inlineMessage}</span>
        ) : null}
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Kapat"
          className="shrink-0 rounded px-1.5 text-sm leading-none text-[#A6A199] transition hover:text-[#E9E4DA]"
        >
          ✕
        </button>
      </div>
      {progress !== null ? (
        <div className="h-0.5 w-full bg-[#E9E4DA]/10">
          <div
            className="h-full bg-[#E41B42] transition-all duration-300"
            style={{ width: `${progress}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}

export default UpdateBanner;
