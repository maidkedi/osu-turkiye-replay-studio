import { useEffect, useRef, useState, type JSX } from "react";
import { Loader2, LogIn, LogOut } from "lucide-react";
import type { OsuLoginStatus } from "../../shared/ipc";

/** Browser login for country leaderboards: osu! only gives those to logged-in supporters. */
export function OsuLoginPanel(): JSX.Element | null {
  const [status, setStatus] = useState<OsuLoginStatus | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waitingRef = useRef(false);
  waitingRef.current = waiting;

  useEffect(() => {
    void window.osuStudio.osu.loginStatus().then(setStatus).catch(() => {});
    return () => {
      if (waitingRef.current) {
        void window.osuStudio.osu.cancelLogin().catch(() => {});
      }
    };
  }, []);

  if (!status) return null;

  const login = async (): Promise<void> => {
    setWaiting(true);
    setError(null);
    try {
      setStatus(await window.osuStudio.osu.login());
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, ""));
    } finally {
      setWaiting(false);
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] px-3 py-2.5 text-[11px] text-[#A6A199]">
      {status.user ? (
        <div className="flex items-center justify-between gap-2">
          <span>
            Giriş yapıldı: <strong className="font-medium text-[#E9E4DA]">{status.user.username}</strong>
            {status.user.countryCode && ` · ${status.user.countryCode} sıralaması gösterilir`}
          </span>
          <button
            type="button"
            onClick={() => void window.osuStudio.osu.logout().then(setStatus)}
            className="studio-btn-secondary h-7 shrink-0 px-2.5 text-[11px]"
          >
            <LogOut className="h-3 w-3" strokeWidth={1.5} />
            <span>Çıkış yap</span>
          </button>
        </div>
      ) : !status.hasApiDetails ? (
        <p>Önce Ayarlar sayfasına osu! API bilgilerini girip kaydedin.</p>
      ) : (
        <>
          <p>
            Ülke sıralaması için osu!supporter olan bir hesapla giriş gerekir. Önce osu! hesap ayarlarındaki OAuth
            uygulamanıza şu Callback URL'yi ekleyin:{" "}
            <code className="font-mono text-[#E9E4DA] select-all">{status.callbackUrl}</code>
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={waiting}
              onClick={() => void login()}
              className="studio-btn-secondary h-8 px-3 text-xs"
            >
              {waiting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LogIn className="h-3.5 w-3.5" strokeWidth={1.5} />
              )}
              <span>{waiting ? "Tarayıcıda giriş bekleniyor…" : "osu! ile giriş yap"}</span>
            </button>
            {waiting && (
              <button
                type="button"
                onClick={() => void window.osuStudio.osu.cancelLogin()}
                className="text-[11px] text-[#A6A199] hover:text-[#E9E4DA]"
              >
                Vazgeç
              </button>
            )}
          </div>
        </>
      )}
      {status.user && !status.user.isSupporter && (
        <p className="text-[#E5A84D]">
          Bu hesapta osu!supporter görünmüyor; ülke sıralaması çekilemez, videoda sadece oyuncunun satırı görünür.
        </p>
      )}
      {error && <p className="text-[#E5484D]">{error}</p>}
    </div>
  );
}
