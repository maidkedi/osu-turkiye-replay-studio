// Oyuncu kartı intro'su: HTML/CSS/SVG kartı (assets/player-card) görünmez bir Chromium'da kare kare
// çizip videoya çevirir.
//
// Neden tarayıcı? Kart Hasan'ın HTML/CSS tasarımı; buzlu cam (backdrop-filter), SVG grafik ve
// yazılar en doğru şekilde tarayıcıda çizilir. Animasyonlar sayfada Web Animations API ile kurulup
// DURDURULUR; zamanı sayfa değil biz veririz (window.seekTo(t)). Böylece render ne kadar yavaş olursa
// olsun her kare tam doğru anı gösterir, kare atlamaz.
//
// Sayfa sözleşmesi (assets/player-card/kart.js): KART_VERISI, KART_SURE, SURE, KAPAK_ANI,
// seekTo(t), arkaPlanAyarla(cfg), hazir.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  PLAYER_CARD_MAX_SEC,
  PLAYER_CARD_MIN_SEC,
  type RenderPlayer
} from "@osu-render/contracts";

// puppeteer-core'un (24.x) kendi test ettiği sürüm. scripts/bootstrap-deps.ts bunu indirir.
// Sabit sürüm = her makinede ve her güncellemeden sonra aynı görüntü.
export const CHROME_HEADLESS_SHELL_VERSION = "148.0.7778.97";

// Sayfanın CSS boyutu (videonun 1080p hali). Çıktı çözünürlüğü deviceScaleFactor ile ayarlanır.
export const CARD_PAGE_WIDTH = 1920;
export const CARD_PAGE_HEIGHT = 1080;

// ── Yardımcılar ────────────────────────────────────────────────────────────

/** Kartın süresi: sayfadaki kart.js ile aynı kural (3–15 sn, varsayılan 5). */
export function clampCardDuration(sec?: number | null): number {
  const value = Number(sec);
  if (!Number.isFinite(value) || value <= 0) return 5;
  return Math.min(PLAYER_CARD_MAX_SEC, Math.max(PLAYER_CARD_MIN_SEC, value));
}

/** bin/chrome altındaki chrome-headless-shell'in beklenen yolu (bootstrap'ın koyduğu yer). */
export function defaultChromeBinPath(binRoot: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    return path.join(binRoot, "chrome", "chrome-headless-shell-win64", "chrome-headless-shell.exe");
  }
  if (platform === "darwin") {
    return path.join(binRoot, "chrome", "chrome-headless-shell-mac-x64", "chrome-headless-shell");
  }
  return path.join(binRoot, "chrome", "chrome-headless-shell-linux64", "chrome-headless-shell");
}

/** Kart sayfasının yolu: uygulamanın assets klasöründe (paketlenmiş uygulamada runtime/assets). */
export function cardPagePath(assetsRoot: string): string {
  return path.join(assetsRoot, "player-card", "kart.html");
}

// ── Veri: RenderPlayer -> sayfanın beklediği KART_VERISI ───────────────────

export interface CardPageData {
  mod: string;
  oyuncu: {
    ad: string;
    ulke: string;
    ulkeSirasi: number | null;
    globalSira: number | null;
    pp: number;
    oynamaSuresiSaat: number;
    oyunSayisi: number;
    avatar: string | null;
    bayrak: string | null;
  };
  rozetler: { ad: string; resim: string | null }[];
  aylikOyun: { ay: string; sayi: number }[];
}

const toFileUrl = (p: string | null | undefined): string | null =>
  p && existsSync(p) ? pathToFileURL(p).href : null;

/**
 * Sayfanın kendi (Türkçe alan adlı) veri biçimine çevirir. player.card yoksa (osu! API bilgisi
 * girilmemiş) null: pp/oyun sayısı/grafik olmadan kart anlamsız olur.
 *
 * Bayrağın var olup olmadığına burada (Node'da) bakılır: tarayıcıda "yüklenemezse yazı göster"
 * yapılsaydı sonuç yüklenmenin ne zaman bittiğine bağlı olurdu.
 */
export function buildCardPageData(player: RenderPlayer, assetsRoot: string): CardPageData | null {
  const card = player.card;
  if (!card) return null;
  const code = (player.countryCode ?? "").toLowerCase();
  const flagPath = /^[a-z]{2}$/.test(code) ? path.join(assetsRoot, "flags", `${code}.svg`) : null;
  return {
    mod: card.ruleset,
    oyuncu: {
      ad: player.username,
      ulke: player.countryCode,
      ulkeSirasi: player.countryRank,
      globalSira: player.globalRank,
      pp: card.pp,
      oynamaSuresiSaat: card.playTimeHours,
      oyunSayisi: card.playCount,
      avatar: toFileUrl(player.avatarPath),
      bayrak: toFileUrl(flagPath)
    },
    rozetler: card.badges.map((b) => ({ ad: b.description, resim: toFileUrl(b.imagePath) })),
    aylikOyun: card.monthlyPlaycounts.map((m) => ({ ay: m.month, sayi: m.count }))
  };
}

// ── ffmpeg ─────────────────────────────────────────────────────────────────

interface FfmpegHandle {
  child: ChildProcess;
  done: Promise<void>;
}

// ffmpeg ayrı süreç olarak çağrılır (uygulamaya gömülmez): basit, ve lisans açısından temiz ayrım.
function startFfmpeg(ffmpegPath: string, args: string[], withStdin: boolean): FfmpegHandle {
  const child = spawn(ffmpegPath, ["-hide_banner", "-loglevel", "error", ...args], {
    stdio: [withStdin ? "pipe" : "ignore", "ignore", "pipe"],
    windowsHide: true,
    shell: false
  });
  let stderr = "";
  child.stderr?.on("data", (d: Buffer) => {
    stderr = (stderr + d.toString()).slice(-4000);
  });
  child.stdin?.on("error", () => {}); // ffmpeg erken ölürse EPIPE; asıl hata "done"da görünür
  const done = new Promise<void>((resolve, reject) => {
    child.on("error", (e) => reject(new Error(`ffmpeg başlatılamadı (${ffmpegPath}): ${e.message}`)));
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`ffmpeg ${code} koduyla çıktı: ${stderr.trim()}`))
    );
  });
  return { child, done };
}

// Akışa yaz; tampon doluysa ffmpeg yetişene kadar bekle ("backpressure"). Beklemezsek yüzlerce
// büyük PNG RAM'de birikir.
function writeChunk(stream: NodeJS.WritableStream, chunk: Uint8Array): Promise<void> {
  return new Promise((resolve) => {
    if (stream.write(chunk)) resolve();
    else stream.once("drain", () => resolve());
  });
}

export interface CardBackground {
  framesDir: string;
  frameCount: number;
  fps: number;
}

/**
 * Kartın arkasındaki oynanışı kare kare JPEG olarak çıkarır. Buzlu cam (backdrop-filter) ancak
 * gerçek kareler sayfada kartın arkasında durursa oynanışı bulanıklaştırabilir. <video> etiketi
 * yerine resim: video etiketini tam bir kareye sarmak güvenilir değil, resim her zaman o karedir.
 */
export async function extractBackgroundFrames(options: {
  ffmpegPath: string;
  videoPath: string;
  startSec: number;
  durationSec: number;
  fps: number;
  outDir: string;
}): Promise<CardBackground> {
  await rm(options.outDir, { recursive: true, force: true });
  await mkdir(options.outDir, { recursive: true });
  const seek = options.startSec > 0 ? ["-ss", options.startSec.toFixed(3)] : [];
  await startFfmpeg(
    options.ffmpegPath,
    [
      "-y", ...seek, "-i", options.videoPath,
      "-t", options.durationSec.toFixed(3),
      "-vf", `fps=${options.fps}`,
      "-q:v", "2",
      path.join(options.outDir, "%04d.jpg")
    ],
    false
  ).done;
  const frameCount = (await readdir(options.outDir)).filter((f) => f.endsWith(".jpg")).length;
  return { framesDir: options.outDir, frameCount, fps: options.fps };
}

// ── Render ─────────────────────────────────────────────────────────────────

export interface RenderCardIntroOptions {
  chromePath: string;
  ffmpegPath: string;
  pageHtmlPath: string;
  data: CardPageData;
  durationSec: number;
  fps: number;
  // Çıktı boyutu (danser videosuyla aynı olmalı). 16:9 olmalı: sayfa 1920x1080 CSS pikseli.
  width: number;
  height: number;
  // 2: kare 2 kat büyük çizilip lanczos ile küçültülür (kenarlar/yazılar pürüzsüz, ~4 kat yavaş).
  supersample: 1 | 2;
  background?: CardBackground;
  outputDir: string;
  introFileName?: string;
  coverFileName?: string;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

export interface RenderCardIntroResult {
  introPath: string;
  coverPngPath: string;
  durationSec: number;
  coverAtSec: number;
  frameCount: number;
  msPerFrame: number;
  warnings: string[];
}

export function isSixteenByNine(width: number, height: number): boolean {
  return Math.abs(width / height - 16 / 9) < 0.01;
}

export async function renderCardIntro(options: RenderCardIntroOptions): Promise<RenderCardIntroResult> {
  if (!existsSync(options.chromePath)) {
    throw new Error(
      `Kart için tarayıcı (chrome-headless-shell) bulunamadı: ${options.chromePath}. "pnpm bootstrap" ile indirin.`
    );
  }
  if (!isSixteenByNine(options.width, options.height)) {
    throw new Error(`Kart 16:9 video için tasarlandı; video ${options.width}x${options.height}.`);
  }

  const warnings: string[] = [];
  const scale = (options.height / CARD_PAGE_HEIGHT) * options.supersample;
  const downscale = `scale=${options.width}:${options.height}:flags=lanczos`;
  await mkdir(options.outputDir, { recursive: true });
  const introPath = path.join(options.outputDir, options.introFileName ?? "card_intro.mp4");
  const coverPngPath = path.join(options.outputDir, options.coverFileName ?? "card_cover.png");

  // puppeteer-core sadece burada yüklenir: kart kapalıyken uygulama onu hiç açmaz.
  const puppeteer = (await import("puppeteer-core")).default;
  const browser = await puppeteer.launch({
    executablePath: options.chromePath,
    headless: true,
    defaultViewport: { width: CARD_PAGE_WIDTH, height: CARD_PAGE_HEIGHT, deviceScaleFactor: scale },
    args: [
      // Sayfa file:// adresinden açılıyor; gömülü yazı tipi (assets/fonts) başka bir file://
      // dosyası olduğu için Chrome bu izin olmadan yüklemeyi reddeder.
      "--allow-file-access-from-files",
      "--font-render-hinting=none",
      "--hide-scrollbars",
      "--mute-audio"
    ]
  });

  const abortError = (): Error => Object.assign(new Error("Kart render'ı iptal edildi."), { name: "AbortError" });
  let encoder: FfmpegHandle | null = null;
  try {
    const page = (await browser.pages())[0] ?? (await browser.newPage());
    // Veriyi sayfa yüklenmeden ÖNCE koy; kart.js açılır açılmaz onu okur.
    // (Tarayıcıda çalışan küçük ifadeler metin olarak gönderilir: bu paket DOM tiplerine bağlı olmasın.)
    await page.evaluateOnNewDocument(
      `window.KART_VERISI = ${JSON.stringify(options.data)}; window.KART_SURE = ${Number(options.durationSec)};`
    );
    await page.goto(pathToFileURL(options.pageHtmlPath).href, { waitUntil: "load" });
    await page.waitForFunction("window.hazir === true", { timeout: 30_000 });
    await page.evaluate("document.fonts.ready");
    // Avatar, rozet, bayrak: ilk kare çekilmeden önce hepsi çizilmeye hazır olsun. (Yüklenemeyen
    // resim render'ı durdurmaz; sayfa onu gri kutu/yazıyla değiştirir.)
    await page.evaluate(
      "Promise.all([...document.images].filter((i) => i.getAttribute('src')).map((i) => i.decode().catch(() => {})))"
    );
    const fontOk = (await page.evaluate("document.fonts.check('26px Metropolis')")) as boolean;
    if (!fontOk) warnings.push("Kartın yazı tipi (Metropolis) yüklenemedi; yedek yazı tipi kullanıldı.");

    const total = (await page.evaluate("window.SURE")) as number;
    const coverAtSec = (await page.evaluate("window.KAPAK_ANI")) as number;
    const frameCount = Math.max(1, Math.round(total * options.fps));

    if (options.background) {
      const cfg = {
        klasor: pathToFileURL(options.background.framesDir).href,
        fps: options.background.fps,
        kareSayisi: options.background.frameCount
      };
      await page.evaluate(`window.arkaPlanAyarla(${JSON.stringify(cfg)})`);
    }

    // Kareleri PNG olarak doğrudan ffmpeg'e akıt. Ara çıktı çok yüksek kalitede (crf 12):
    // final videoda bir kez daha kodlanacak, kalite iki kere düşmesin.
    encoder = startFfmpeg(
      options.ffmpegPath,
      [
        "-y", "-f", "image2pipe", "-c:v", "png", "-framerate", String(options.fps), "-i", "-",
        "-vf", `${downscale},format=yuv420p`,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "12",
        introPath
      ],
      true
    );

    const started = performance.now();
    for (let i = 0; i < frameCount; i++) {
      if (options.signal?.aborted) throw abortError();
      await page.evaluate(`window.seekTo(${i / options.fps})`);
      const png = await page.screenshot({ type: "png", optimizeForSpeed: true });
      await writeChunk(encoder.child.stdin!, png);
      options.onProgress?.(i + 1, frameCount);
    }
    encoder.child.stdin!.end();
    await encoder.done;
    const msPerFrame = (performance.now() - started) / frameCount;
    encoder = null;

    // Thumbnail/kapak: aynı sayfadan tek kare. Tasarım iki kere yapılmaz.
    await page.evaluate(`window.seekTo(${Number(coverAtSec)})`);
    const cover = startFfmpeg(
      options.ffmpegPath,
      ["-y", "-f", "image2pipe", "-c:v", "png", "-i", "-", "-vf", downscale, coverPngPath],
      true
    );
    await writeChunk(cover.child.stdin!, await page.screenshot({ type: "png" }));
    cover.child.stdin!.end();
    await cover.done;

    return { introPath, coverPngPath, durationSec: total, coverAtSec, frameCount, msPerFrame, warnings };
  } finally {
    if (encoder) {
      encoder.child.stdin?.destroy();
      encoder.child.kill();
      await encoder.done.catch(() => {});
    }
    await browser.close().catch(() => {});
  }
}
