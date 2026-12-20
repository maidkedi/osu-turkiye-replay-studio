// Oyuncu kartı için danser videosunun zaman ölçümleri:
//
// 1) Siyah açılış: LeadInTime 0 olsa da danser videosu kısa bir siyahla başlar ve harita ~1 sn'de
//    tam belirir. Kart en baştan tam parlaklıktaki haritanın üstünde dursun diye bu kısım atılır.
//    Süre sabit yazılmaz, her karenin ortalama parlaklığından (ffmpeg signalstats YAVG) ölçülür.
//
// 2) İlk notanın videodaki yeri: haritada (.osu) ilk notanın zamanı yazar ama video zamanı farklıdır
//    (danser başa bekleme koyar, "intro atla" açıksa müzik ortasından başlar, kullanıcının ses
//    gecikmesi vardır). Tahmin yerine ölçülür: videodaki ses, haritanın müzik dosyasıyla
//    karşılaştırılır (çapraz korelasyon) ve "videonun şu anı = şarkının şu anı" eşleşmesi bulunur.
//
// Prototipte (osu-kart-prototip: render.js/belirmeBitisi, harita.js/ilkNotaVideoda) iki gerçek
// videoda karelere bakılarak doğrulandı. Hesap kısımları burada saf fonksiyonlardır (test edilebilir).

import { spawn } from "node:child_process";

const SAMPLE_RATE = 8000;
const ENVELOPE_HOP = 80; // 8000 Hz'de 10 ms
// Sadece bas sesler (200 Hz altı): vuruş sesleri (hitsound) çoğunlukla tiz, müziğin davulu ve
// basları ise ritmi taşır. Sık notalı haritalarda vuruş sesleri karşılaştırmayı bozmasın.
const LOWPASS = "lowpass=f=200,lowpass=f=200";

// ── 1) Siyah açılış ─────────────────────────────────────────────────────────

/** ffmpeg "metadata=print" çıktısından [zaman, ortalama parlaklık] dizisi. */
export function parseBrightnessSeries(ffmpegStderr: string): Array<[number, number]> {
  return [...ffmpegStderr.matchAll(/pts_time:([\d.]+)[\s\S]*?YAVG=([\d.]+)/g)].map(
    (m) => [Number(m[1]), Number(m[2])] as [number, number]
  );
}

/**
 * Belirmenin bittiği an: önce sabit siyah, sonra parlaklık yükselir, sonra durur. Yükselişin
 * DURDUĞU ve asıl düzlüğün seviyesine gerçekten ulaşılan ilk kare. Ölçülemiyorsa 0 (hiçbir şey atma).
 */
export function findFadeInEnd(series: Array<[number, number]>, fps: number): number {
  if (series.length < fps) return 0;
  const y = series.map(([, v]) => v);
  const rise = y.findIndex((v) => v > y[0] + 1);
  if (rise < 0) return 0; // hiç belirme yok (ya da baştan aydınlık)
  const flat = y.findIndex((v, i) => i >= rise && i + 1 < y.length && Math.abs(y[i + 1] - v) <= v * 0.01);
  if (flat < 0 || y[flat] < 20) return 0; // arka plan neredeyse siyah: ölçülemez
  // Yükseliş sona doğru çok yavaşlar; düzlüğün seviyesine (sonraki yarım saniyenin en parlağı)
  // gerçekten ulaşılan ilk kareyi al.
  const ceiling = Math.max(...y.slice(flat, flat + Math.round(fps / 2)));
  const frame = y.findIndex((v, i) => i >= rise && v >= ceiling * 0.995);
  return frame >= 0 ? series[frame][0] : 0;
}

function runFfmpegCollect(
  ffmpegPath: string,
  args: string[],
  collect: "stdout" | "stderr"
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { shell: false, windowsHide: true });
    const chunks: Buffer[] = [];
    let stderrTail = "";
    child.stdout.on("data", (d: Buffer) => {
      if (collect === "stdout") chunks.push(d);
    });
    child.stderr.on("data", (d: Buffer) => {
      if (collect === "stderr") chunks.push(d);
      else stderrTail = (stderrTail + d.toString()).slice(-2000);
    });
    child.on("error", (e) => reject(new Error(`ffmpeg başlatılamadı (${ffmpegPath}): ${e.message}`)));
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`ffmpeg ${code} koduyla çıktı: ${stderrTail.trim()}`));
      else resolve(Buffer.concat(chunks));
    });
  });
}

/** Videonun ilk 3 saniyesinin parlaklığından siyah açılış + belirmenin bittiği an (sn). */
export async function measureFadeInEnd(ffmpegPath: string, videoPath: string, fps: number): Promise<number> {
  const out = await runFfmpegCollect(
    ffmpegPath,
    [
      "-hide_banner", "-t", "3", "-i", videoPath,
      "-vf", `fps=${fps},signalstats,metadata=print:key=lavfi.signalstats.YAVG`,
      "-f", "null", "-"
    ],
    "stderr"
  );
  return findFadeInEnd(parseBrightnessSeries(out.toString()), fps);
}

// ── 2) İlk nota ─────────────────────────────────────────────────────────────

/** Sesi ham sayılara çevirir: tek kanal, 8000 Hz, 32 bit float. */
async function readMonoPcm(
  ffmpegPath: string,
  input: string,
  opts: { start?: number; duration?: number; filter?: string } = {}
): Promise<Float32Array> {
  const args = ["-hide_banner", "-loglevel", "error", "-ss", String(opts.start ?? 0), "-i", input];
  if (opts.duration) args.push("-t", String(opts.duration));
  args.push("-vn", "-ac", "1", "-ar", String(SAMPLE_RATE));
  if (opts.filter) args.push("-af", opts.filter);
  args.push("-f", "f32le", "-");
  const buf = await runFfmpegCollect(ffmpegPath, args, "stdout");
  // Buffer'ın kendi bölgesini kopyala: hizalama (4 bayt) garanti olsun.
  const copy = new Uint8Array(buf.byteLength - (buf.byteLength % 4));
  copy.set(buf.subarray(0, copy.byteLength));
  return new Float32Array(copy.buffer);
}

/**
 * Ses "zarfı": her 10 ms'deki ses enerjisinin ARTIŞI (vuruşların, notaların başladığı yerler).
 * Ham dalga yerine bunu karşılaştırmak, danser'ın eklediği vuruş seslerine ve DT/HT'de sesin farklı
 * bir yöntemle hızlandırılmasına karşı dayanıklıdır: müziğin ritmi aynı kalır.
 */
export function onsetEnvelope(samples: Float32Array, hop = ENVELOPE_HOP): Float32Array {
  const n = Math.floor(samples.length / hop);
  const energy = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let t = 0;
    for (let j = i * hop; j < (i + 1) * hop; j++) t += samples[j] * samples[j];
    energy[i] = Math.log1p(1000 * Math.sqrt(t / hop));
  }
  const diff = new Float32Array(n);
  for (let i = 1; i < n; i++) diff[i] = Math.max(0, energy[i] - energy[i - 1]);
  return diff;
}

export interface CorrelationResult {
  offset: number; // part'ın song içinde en iyi oturduğu konum (zarf adımı)
  best: number; // normalleştirilmiş korelasyon (en çok 1)
  second: number; // 0,5 sn'den uzaktaki en iyi ikinci aday
}

/** Normalleştirilmiş çapraz korelasyon: parçayı şarkı üstünde kaydırıp en iyi örtüştüğü yeri bulur. */
export function correlateEnvelopes(part: Float32Array, song: Float32Array, minSeparation = 50): CorrelationResult {
  const mean = part.reduce((s, v) => s + v, 0) / Math.max(1, part.length);
  const p = Array.from(part, (v) => v - mean);
  const pNorm = Math.sqrt(p.reduce((s, v) => s + v * v, 0)) || 1;
  const scores: number[] = [];
  let best = -Infinity;
  let offset = 0;
  for (let k = 0; k + p.length <= song.length; k++) {
    let dot = 0;
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < p.length; i++) {
      const v = song[k + i];
      dot += p[i] * v;
      s1 += v;
      s2 += v * v;
    }
    const variance = s2 - (s1 * s1) / p.length;
    const score = variance > 0 ? dot / (pNorm * Math.sqrt(variance)) : 0;
    scores.push(score);
    if (score > best) {
      best = score;
      offset = k;
    }
  }
  let second = -Infinity;
  scores.forEach((s, k) => {
    if (Math.abs(k - offset) > minSeparation && s > second) second = s;
  });
  return { offset, best, second };
}

/**
 * Güven: en iyi eşleşme yeterince yüksek ve en yakın yanlış adaydan belirgin iyi mi? Eşikler
 * prototipte iki videoyla doğrulandı: doğru eşleşmeler 0,33 ve 0,65, en yakın yanlışlar 0,18 ve 0,40.
 */
export function isConfidentMatch(r: CorrelationResult): boolean {
  return r.best >= 0.2 && r.best >= r.second * 1.25;
}

/** DT/NC 1,5 kat, HT 0,75 kat (osu! mod bitleri: DT 64, HT 256, NC 512 + DT). */
export function speedFromModsBitmask(bitmask: number): number {
  if (bitmask & 64 || bitmask & 512) return 1.5;
  if (bitmask & 256) return 0.75;
  return 1;
}

export interface FirstNoteMeasurement {
  // İlk notanın videonun KENDİ zamanındaki yeri (sn). Kırpma (trim) bundan sonra çıkarılır.
  videoSec: number;
  similarity: number;
  secondSimilarity: number;
  strategy: string;
}

/** Videoda müziğin başladığı an: baştaki sessizliğin (-45 dB) bittiği yer. */
function firstAudibleSec(samples: Float32Array): number | null {
  const threshold = 10 ** (-45 / 20);
  for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]) > threshold) return i / SAMPLE_RATE;
  return null;
}

// Denenecek ayarlar, sırayla. İlki prototipte iki gerçek videoyla doğrulanan ayar. Sakin/tekrarlı
// girişi olan şarkılarda (ör. Hybrid Minds - Lost VIP) 10 sn'lik bas parça yanlış adaydan yeterince
// ayrışmıyor (0,50'ye 0,41); daha uzun parça ve biraz daha geniş bant aynı yeri net buluyor (0,51'e
// 0,33). Eşikler gevşetilmez: sadece ilk ayar güvenilir değilse daha fazla bilgi kullanılır.
export const FIRST_NOTE_STRATEGIES: ReadonlyArray<{ name: string; sampleSec: number; filter?: string }> = [
  { name: "bas-10sn", sampleSec: 10, filter: LOWPASS },
  { name: "bant-20sn", sampleSec: 20, filter: "highpass=f=40,lowpass=f=300" },
  { name: "tam-20sn", sampleSec: 20 }
];

export async function measureFirstNoteInVideo(options: {
  ffmpegPath: string;
  videoPath: string;
  audioPath: string;
  firstObjectMs: number;
  speed?: number;
}): Promise<FirstNoteMeasurement> {
  const speed = options.speed ?? 1;
  const head = await readMonoPcm(options.ffmpegPath, options.videoPath, { duration: 120 });
  const audioStart = firstAudibleSec(head);
  if (audioStart === null) throw new Error("Oynanış videosunda ses bulunamadı.");
  const partStart = audioStart + 0.2;

  const tried: string[] = [];
  for (const strategy of FIRST_NOTE_STRATEGIES) {
    const part = onsetEnvelope(
      await readMonoPcm(options.ffmpegPath, options.videoPath, {
        start: partStart,
        duration: strategy.sampleSec,
        filter: strategy.filter
      })
    );
    // Müzik dosyası video hızına getirilir. Arama aralığı: şarkının başından ilk notanın biraz sonrasına.
    const tempo = [speed === 1 ? null : `atempo=${speed}`, strategy.filter ?? null].filter(Boolean).join(",");
    const song = onsetEnvelope(
      await readMonoPcm(options.ffmpegPath, options.audioPath, {
        duration: options.firstObjectMs / 1000 / speed + strategy.sampleSec + 10,
        filter: tempo || undefined
      })
    );
    const match = correlateEnvelopes(part, song);
    tried.push(`${strategy.name}: ${match.best.toFixed(2)}/${match.second.toFixed(2)}`);
    if (!isConfidentMatch(match)) continue;

    const songSecAtPart = (match.offset * ENVELOPE_HOP) / SAMPLE_RATE; // hızlandırılmış şarkı saniyesi
    const shift = partStart - songSecAtPart; // video zamanı = şarkı zamanı + shift
    return {
      videoSec: options.firstObjectMs / 1000 / speed + shift,
      similarity: match.best,
      secondSimilarity: match.second,
      strategy: strategy.name
    };
  }
  throw new Error(
    `Video sesi harita müziğiyle güvenilir şekilde eşleşmedi (benzerlik/ikinci aday: ${tried.join(", ")}).`
  );
}
