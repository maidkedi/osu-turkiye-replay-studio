// Oyuncu kartı için osu! API cevabından gereken alanları çıkarır.
//
// Kart, uygulamanın zaten attığı /users/{id}/osu isteğinin cevabını kullanır: yeni bir API isteği
// yoktur. Bu dosyadaki fonksiyonlar saftır (ağa veya diske dokunmaz); rozet resimlerinin indirilmesi
// osu-api-client.ts'te yapılır. Böylece çevirici, taklit edilmiş cevaplarla internetsiz test edilir.

import {
  PlayerCardDataSchema,
  type PlayerCardData,
  type PlayerCardMonth,
  type PlayerCardRuleset
} from "@osu-render/contracts";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finiteNonNegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * API sadece oynanan ayları döndürür ({ start_date: "2016-03-01", count }). Aradaki boş aylar
 * 0 ile doldurulmazsa grafikte 2017'den 2019'a atlayan iki nokta yan yana çizilir ve zaman
 * ekseni yanlış olur. Son ay "bugün"ün ayıdır (son aylarda oynamamış oyuncunun grafiği 0'a iner).
 */
export function fillMonthlyPlaycounts(raw: unknown, today: Date = new Date()): PlayerCardMonth[] {
  if (!Array.isArray(raw)) return [];
  const counts = new Map<string, number>();
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (!rec || typeof rec.start_date !== "string") continue;
    const month = rec.start_date.slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) continue;
    counts.set(month, (counts.get(month) ?? 0) + Math.round(finiteNonNegative(rec.count)));
  }
  if (counts.size === 0) return [];

  const first = [...counts.keys()].sort()[0];
  let [year, month] = first.split("-").map(Number);
  const lastYear = today.getUTCFullYear();
  const lastMonth = today.getUTCMonth() + 1;
  const result: PlayerCardMonth[] = [];
  // Güvenlik sınırı: bozuk bir tarih yüzünden sonsuz döngü olmasın (100 yıl).
  while ((year < lastYear || (year === lastYear && month <= lastMonth)) && result.length < 1200) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    result.push({ month: key, count: counts.get(key) ?? 0 });
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return result;
}

export interface ExtractedPlayerCard {
  data: PlayerCardData;
  // data.badges ile aynı sırada: her rozetin indirilecek adresi (yoksa null).
  badgeUrls: (string | null)[];
}

/** /users/{id}/{mode} cevabı -> kart verisi. Gerekli alanlar yoksa null (kart çizilmez). */
export function extractPlayerCardData(
  payload: unknown,
  ruleset: PlayerCardRuleset = "osu",
  today: Date = new Date()
): ExtractedPlayerCard | null {
  const record = asRecord(payload);
  const stats = asRecord(record?.statistics);
  if (!record || !stats) return null;

  const badgeUrls: (string | null)[] = [];
  const badges: PlayerCardData["badges"] = [];
  if (Array.isArray(record.badges)) {
    for (const entry of record.badges) {
      const badge = asRecord(entry);
      if (!badge) continue;
      // @2x: kart 2x süper örneklemeyle çizildiğinde rozet bulanık görünmesin.
      const url =
        (typeof badge["image@2x_url"] === "string" && badge["image@2x_url"]) ||
        (typeof badge.image_url === "string" && badge.image_url) ||
        null;
      badges.push({
        description: typeof badge.description === "string" ? badge.description : "",
        imagePath: null
      });
      badgeUrls.push(url || null);
    }
  }

  const data = PlayerCardDataSchema.parse({
    ruleset,
    pp: finiteNonNegative(stats.pp),
    // play_time saniye cinsinden gelir; kart saat gösterir.
    playTimeHours: Math.round(finiteNonNegative(stats.play_time) / 3600),
    playCount: Math.round(finiteNonNegative(stats.play_count)),
    badges,
    monthlyPlaycounts: fillMonthlyPlaycounts(record.monthly_playcounts, today)
  });
  return { data, badgeUrls };
}
