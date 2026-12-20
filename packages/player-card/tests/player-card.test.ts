import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { RenderPlayer } from "@osu-render/contracts";
import {
  buildCardPageData,
  cardPagePath,
  clampCardDuration,
  defaultChromeBinPath,
  extractBackgroundFrames,
  isSixteenByNine,
  renderCardIntro
} from "../src/index.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const ASSETS = path.join(REPO_ROOT, "assets");
const BIN = path.join(REPO_ROOT, "bin");
const FFMPEG = path.join(BIN, "ffmpeg", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
const FFPROBE = path.join(BIN, "ffmpeg", process.platform === "win32" ? "ffprobe.exe" : "ffprobe");
const CHROME = defaultChromeBinPath(BIN);

const PLAYER: RenderPlayer = {
  userId: 1,
  username: "kart_test",
  avatarPath: null,
  countryCode: "TR",
  globalRank: 1234,
  countryRank: 12,
  card: {
    ruleset: "osu",
    pp: 7000.5,
    playTimeHours: 900,
    playCount: 50000,
    badges: [{ description: "Rozet", imagePath: null }],
    monthlyPlaycounts: [
      { month: "2025-12", count: 100 },
      { month: "2026-01", count: 0 },
      { month: "2026-02", count: 340 }
    ]
  }
};

describe("player-card data", () => {
  it("clamps card duration like the page does", () => {
    expect(clampCardDuration(undefined)).toBe(5);
    expect(clampCardDuration(1)).toBe(3);
    expect(clampCardDuration(99)).toBe(15);
    expect(clampCardDuration(7.5)).toBe(7.5);
  });

  it("maps RenderPlayer to the page's KART_VERISI and resolves the bundled flag", () => {
    const data = buildCardPageData(PLAYER, ASSETS)!;
    expect(data.mod).toBe("osu");
    expect(data.oyuncu.ad).toBe("kart_test");
    expect(data.oyuncu.oyunSayisi).toBe(50000);
    expect(data.oyuncu.bayrak).toMatch(/^file:.*flags\/tr\.svg$/);
    expect(data.oyuncu.avatar).toBeNull();
    expect(data.rozetler).toEqual([{ ad: "Rozet", resim: null }]);
    expect(data.aylikOyun[2]).toEqual({ ay: "2026-02", sayi: 340 });
  });

  it("returns null without card data and gives no flag for unknown countries", () => {
    expect(buildCardPageData({ ...PLAYER, card: undefined }, ASSETS)).toBeNull();
    expect(buildCardPageData({ ...PLAYER, countryCode: "ZQ" }, ASSETS)!.oyuncu.bayrak).toBeNull();
  });

  it("checks the 16:9 requirement", () => {
    expect(isSixteenByNine(2560, 1440)).toBe(true);
    expect(isSixteenByNine(1440, 1080)).toBe(false);
  });

  it("ships the card page in assets", () => {
    expect(existsSync(cardPagePath(ASSETS))).toBe(true);
  });
});

const canRender = existsSync(CHROME) && existsSync(FFMPEG) && existsSync(FFPROBE);

describe.skipIf(!canRender)("renderCardIntro (integration: chrome-headless-shell + ffmpeg)", () => {
  let tmp: string;
  beforeAll(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), "osu-card-render-"));
  });
  afterAll(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it("renders a short intro over gameplay frames and a cover image", async () => {
    // Sahte "oynanış": ffmpeg'in test deseni.
    const bg = path.join(tmp, "bg.mp4");
    const gen = spawnSync(FFMPEG, [
      "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi",
      "-i", "testsrc2=size=640x360:rate=10:duration=4", "-pix_fmt", "yuv420p", bg
    ]);
    expect(gen.status).toBe(0);

    const background = await extractBackgroundFrames({
      ffmpegPath: FFMPEG, videoPath: bg, startSec: 0.5, durationSec: 3, fps: 10, outDir: path.join(tmp, "frames")
    });
    expect(background.frameCount).toBe(30);

    let lastProgress = 0;
    const res = await renderCardIntro({
      chromePath: CHROME,
      ffmpegPath: FFMPEG,
      pageHtmlPath: cardPagePath(ASSETS),
      data: buildCardPageData(PLAYER, ASSETS)!,
      durationSec: 3,
      fps: 10,
      width: 640,
      height: 360,
      supersample: 1,
      background,
      outputDir: tmp,
      onProgress: (done) => { lastProgress = done; }
    });

    expect(res.durationSec).toBe(3);
    expect(res.frameCount).toBe(30);
    expect(lastProgress).toBe(30);
    expect(res.warnings).toEqual([]); // yazı tipi yüklendi
    expect((await stat(res.coverPngPath)).size).toBeGreaterThan(1000);

    const probe = spawnSync(FFPROBE, [
      "-v", "error", "-select_streams", "v:0", "-count_frames",
      "-show_entries", "stream=width,height,nb_read_frames", "-of", "csv=p=0", res.introPath
    ], { encoding: "utf8" });
    expect(probe.stdout.trim()).toBe("640,360,30");
  });
});
