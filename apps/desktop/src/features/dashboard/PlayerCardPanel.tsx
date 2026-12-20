import { useEffect, useRef, useState, type ReactElement } from "react";
import { AlertTriangle, IdCard } from "lucide-react";
import {
  PLAYER_CARD_MAX_SEC,
  PLAYER_CARD_MIN_SEC,
  PlayerCardOptionsSchema,
  type PlayerCardOptions
} from "@osu-render/contracts";

// Oyuncu kartı intro'sunun ayarları (Tekli Render). Değerler ayarlara "varsayılan" olarak
// kaydedilir (playerCardDefaults): bir sonraki açılışta ve Aşırı Basit Mod'da aynıları kullanılır.

interface PlayerCardPanelProps {
  // Bu replay için osu! API profil verisi var mı? Yoksa kart çizilemez.
  hasCardData: boolean;
  onChange: (options: PlayerCardOptions) => void;
}

const inputClass =
  "h-8 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 text-xs text-[#E9E4DA] focus:border-[#E41B42]/60 focus:outline-none disabled:opacity-50";

export function PlayerCardPanel({ hasCardData, onChange }: PlayerCardPanelProps): ReactElement {
  const [opts, setOpts] = useState<PlayerCardOptions>(() => PlayerCardOptionsSchema.parse({}));
  const loadedRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);

  // Ayarlardan yükle
  useEffect(() => {
    let cancelled = false;
    void window.osuStudio.settings.get().then((settings) => {
      if (cancelled) return;
      const parsed = PlayerCardOptionsSchema.safeParse(settings.playerCardDefaults ?? {});
      const next = parsed.success ? parsed.data : PlayerCardOptionsSchema.parse({});
      loadedRef.current = true;
      setOpts(next);
      onChange(next);
    });
    return () => {
      cancelled = true;
    };
    // onChange'i bağımlılığa koymuyoruz: sadece ilk yüklemede bir kez bildir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const update = (patch: Partial<PlayerCardOptions>): void => {
    const parsed = PlayerCardOptionsSchema.safeParse({ ...opts, ...patch });
    if (!parsed.success) return; // ör. aralık dışı sayı: yok say
    setOpts(parsed.data);
    onChange(parsed.data);
    if (!loadedRef.current) return;
    // Her tuş vuruşunda diske yazmamak için kısa bir bekleme (debounce).
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void window.osuStudio.settings
        .get()
        .then((settings) => window.osuStudio.settings.save({ ...settings, playerCardDefaults: parsed.data }))
        .catch(() => {});
    }, 600);
  };

  const disabled = !opts.enabled;
  const firstNote = opts.start.mode === "first_note";

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] p-3">
      <label className="flex cursor-pointer items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-xs font-semibold text-[#E9E4DA]">
          <IdCard className="h-4 w-4 text-[#E41B42]" />
          Oyuncu kartı intro'su
        </span>
        <input
          type="checkbox"
          checked={opts.enabled}
          onChange={(e) => update({ enabled: e.target.checked })}
          className="h-4 w-4 accent-[#E41B42]"
        />
      </label>

      {opts.enabled && !hasCardData && (
        <p className="flex items-start gap-1.5 text-[11px] text-[#E5A93B]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-none" />
          Bu replay için osu! API profil verisi yok. Kart çizilemez; Ayarlar'dan osu! API bilgilerini girip replay'i yeniden yükleyin.
        </p>
      )}

      <div className={`grid grid-cols-2 gap-x-3 gap-y-2 text-[11px] text-[#A6A199] ${disabled ? "opacity-50" : ""}`}>
        <label className="col-span-2 flex flex-col gap-1">
          <span>
            Kartın süresi: <span className="font-mono text-[#E9E4DA]">{opts.durationSec.toFixed(1)} sn</span>
          </span>
          <input
            type="range"
            min={PLAYER_CARD_MIN_SEC}
            max={PLAYER_CARD_MAX_SEC}
            step={0.5}
            value={opts.durationSec}
            disabled={disabled}
            onChange={(e) => update({ durationSec: Number(e.target.value) })}
            className="accent-[#E41B42]"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span>Kartın çıkış anı</span>
          <select
            value={opts.start.mode}
            disabled={disabled}
            onChange={(e) =>
              update({
                start:
                  e.target.value === "first_note"
                    ? { mode: "first_note", offsetSec: 0 }
                    : { mode: "video_start" }
              })
            }
            className={inputClass}
          >
            <option value="video_start">Videonun başı</option>
            <option value="first_note">İlk nota</option>
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span>İlk notaya göre (sn)</span>
          <input
            type="number"
            step={0.5}
            min={-10}
            max={30}
            value={firstNote && opts.start.mode === "first_note" ? opts.start.offsetSec : 0}
            disabled={disabled || !firstNote}
            onChange={(e) => update({ start: { mode: "first_note", offsetSec: Number(e.target.value) } })}
            className={inputClass}
          />
        </label>

        <label className="flex flex-col gap-1">
          <span title="Kart ekrandayken danser notaları bekletir. Otomatik: kart baştaysa kart süresi, değilse 0.">
            danser beklemesi (sn)
          </span>
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={opts.danserHoldSec === null}
              disabled={disabled}
              onChange={(e) => update({ danserHoldSec: e.target.checked ? null : opts.durationSec })}
              className="h-3.5 w-3.5 accent-[#E41B42]"
            />
            <span>Otomatik</span>
            <input
              type="number"
              step={0.5}
              min={0}
              max={30}
              value={opts.danserHoldSec ?? ""}
              placeholder="—"
              disabled={disabled || opts.danserHoldSec === null}
              onChange={(e) => update({ danserHoldSec: Number(e.target.value) })}
              className={`${inputClass} w-16`}
            />
          </div>
        </label>

        <label className="flex flex-col gap-1">
          <span title="Kısa paylaşım için: video ilk notadan bu kadar saniye sonra biter.">İlk notadan sonra bitir</span>
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={opts.cutAfterFirstNoteSec !== null}
              disabled={disabled}
              onChange={(e) => update({ cutAfterFirstNoteSec: e.target.checked ? 30 : null })}
              className="h-3.5 w-3.5 accent-[#E41B42]"
            />
            <input
              type="number"
              step={1}
              min={1}
              value={opts.cutAfterFirstNoteSec ?? ""}
              placeholder="kapalı"
              disabled={disabled || opts.cutAfterFirstNoteSec === null}
              onChange={(e) => update({ cutAfterFirstNoteSec: Number(e.target.value) })}
              className={`${inputClass} w-16`}
            />
            <span>sn</span>
          </div>
        </label>

        <label className="col-span-2 flex flex-col gap-1">
          <span>Kart kalitesi</span>
          <select
            value={opts.supersample}
            disabled={disabled}
            onChange={(e) => update({ supersample: Number(e.target.value) === 1 ? 1 : 2 })}
            className={inputClass}
          >
            <option value={2}>2x süper örnekleme (pürüzsüz, yavaş)</option>
            <option value={1}>Normal (hızlı)</option>
          </select>
        </label>
      </div>
    </div>
  );
}
