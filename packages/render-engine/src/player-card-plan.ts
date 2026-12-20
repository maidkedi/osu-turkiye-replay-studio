// Oyuncu kartının zamanlama kararları (saf fonksiyonlar: test edilebilir, yan etkisiz).
//
// İki aşamada karar verilir:
//  1) danser'dan ÖNCE (planCardDanser): danser'a ne söylenecek? Kart ekrandayken notalar
//     bekletilsin mi (LeadInHold), baştaki siyah ekran kapatılsın (LeadInTime 0), ortadaki danser
//     logosu kapatılsın (kartın arkasında bulanık bir leke olurdu), ve video kesilecekse danser
//     haritayı erken bitirsin (-end: kesilecek kısım hiç render edilmez).
//  2) danser'dan SONRA, ölçümlerle (resolveCardTimeline): kart final videonun hangi saniyesinde
//     çıkacak, video nerede bitecek.

import type { PlayerCardOptions } from "@osu-render/contracts";
import { clampCardDuration } from "@osu-render/player-card";

export interface CardDanserPlan {
  durationSec: number;
  holdSec: number;
  danserOverrides: Record<string, unknown>;
  extraArgs: string[];
  warnings: string[];
}

// Kesme noktasından sonra biraz daha oynanış render edilsin (sondaki kararma bunun içinde).
const END_MARGIN_SEC = 3;

export function planCardDanser(
  opts: PlayerCardOptions,
  firstObjectMs: number | null,
  speed: number
): CardDanserPlan {
  const durationSec = clampCardDuration(opts.durationSec);
  // Kart videonun başındaysa notalar kart bitene kadar beklesin; kart sonradan çıkıyorsa
  // (oyunun üstünde) beklemeye gerek yok.
  const holdSec = opts.danserHoldSec ?? (opts.start.mode === "video_start" ? durationSec : 0);
  const warnings: string[] = [];
  const extraArgs: string[] = [];

  if (opts.cutAfterFirstNoteSec != null) {
    if (firstObjectMs == null) {
      warnings.push("İlk nota haritadan okunamadı; video kesilmeden render edilecek.");
    } else {
      // -end harita zamanıdır (sn). DT/HT'de harita zamanı video zamanından hızlı/yavaş akar.
      const endMapSec = firstObjectMs / 1000 + (opts.cutAfterFirstNoteSec + END_MARGIN_SEC) * speed;
      extraArgs.push(`-end=${endMapSec.toFixed(3)}`);
    }
  }

  return {
    durationSec,
    holdSec,
    danserOverrides: {
      Playfield: {
        LeadInTime: 0,
        LeadInHold: holdSec,
        Logo: { Enabled: false }
      }
    },
    extraArgs,
    warnings
  };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Kullanıcının danser ayarlarının üstüne kartın şart olan ayarlarını koyar (kopyalayarak). */
export function mergeDanserOverrides(
  base: Record<string, unknown> | undefined,
  top: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = isPlainObject(base) ? JSON.parse(JSON.stringify(base)) : {};
  const merge = (target: Record<string, unknown>, src: Record<string, unknown>): void => {
    for (const [k, v] of Object.entries(src)) {
      if (isPlainObject(v)) {
        if (!isPlainObject(target[k])) target[k] = {};
        merge(target[k] as Record<string, unknown>, v);
      } else {
        target[k] = v;
      }
    }
  };
  merge(out, top);
  return out;
}

export interface CardTimelineInput {
  opts: PlayerCardOptions;
  durationSec: number;
  rawVideoDurationSec: number;
  trimSec: number;
  // İlk notanın HAM videodaki yeri (ölçülemediyse null).
  firstNoteRawSec: number | null;
}

export interface CardTimeline {
  cardStartSec: number; // final videoda
  firstNoteSec: number | null; // final videoda
  cutAtSec: number | null;
  outputDurationSec: number;
  warnings: string[];
}

export function resolveCardTimeline(input: CardTimelineInput): CardTimeline {
  const { opts, durationSec, trimSec } = input;
  const warnings: string[] = [];
  const available = Math.max(0.1, input.rawVideoDurationSec - trimSec);
  const firstNoteSec = input.firstNoteRawSec == null ? null : input.firstNoteRawSec - trimSec;

  let cutAtSec: number | null = null;
  if (opts.cutAfterFirstNoteSec != null) {
    if (firstNoteSec == null) {
      warnings.push("İlk notanın videodaki yeri ölçülemedi; video kesilmedi.");
    } else {
      cutAtSec = Math.min(available, firstNoteSec + opts.cutAfterFirstNoteSec);
    }
  }
  const outputDurationSec = cutAtSec ?? available;

  let cardStartSec = 0;
  if (opts.start.mode === "first_note") {
    if (firstNoteSec == null) {
      warnings.push("İlk notanın videodaki yeri ölçülemedi; kart videonun başına alındı.");
    } else {
      cardStartSec = Math.max(0, firstNoteSec + opts.start.offsetSec);
    }
  }
  // Kart videonun sonundan taşmasın.
  if (cardStartSec + durationSec > outputDurationSec) {
    const shifted = Math.max(0, outputDurationSec - durationSec);
    if (shifted !== cardStartSec) {
      warnings.push(`Kart video bitmeden sığsın diye ${shifted.toFixed(2)}. saniyeye alındı.`);
    }
    cardStartSec = shifted;
  }

  return { cardStartSec, firstNoteSec, cutAtSec, outputDurationSec, warnings };
}
