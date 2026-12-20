import { EventEmitter } from "node:events";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  AppSettingsSchema,
  RenderJobProgressSchema,
  RenderJobRequestSchema,
  RenderManifestSchema,
  TemplateSchema,
  type AppSettings,
  type RenderContext,
  type RenderJobProgress,
  type RenderJobRequest,
  type RenderManifest
} from "@osu-render/contracts";

import { buildRenderContext, readBeatmapAudioTiming, type BeatmapAudioTiming } from "@osu-render/osu-data";
import { composeTemplate } from "@osu-render/composer";
import {
  buildCardPageData,
  cardPagePath,
  defaultChromeBinPath,
  extractBackgroundFrames,
  isSixteenByNine,
  renderCardIntro,
  type CardPageData
} from "@osu-render/player-card";
import { resolveSkinSelection } from "./osk-manager.js";
import { stageSingleBeatmapSongsDir } from "./songs-staging.js";
import { createPatchedDanserConfig } from "./config-patcher.js";
import { runDanserPass1 } from "./danser-runner.js";
import { computeOverlayTiming, probeVideoInfo } from "./timing.js";
import { runFfmpegOverlayPass, type OverlayInputSpec as FfmpegOverlayInputSpec } from "./ffmpeg-compositor.js";
import { measureFadeInEnd, measureFirstNoteInVideo, speedFromModsBitmask } from "./intro-sync.js";
import {
  mergeDanserOverrides,
  planCardDanser,
  resolveCardTimeline,
  type CardDanserPlan,
  type CardTimeline
} from "./player-card-plan.js";
import { existsSync } from "node:fs";

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/** Kart tarayıcısının yolu: ayarlarda verilmişse o, yoksa ffmpeg'in yanındaki bin/chrome. */
export function resolveChromeBinPath(settings: AppSettings): string {
  if (settings.chromeBinPath && settings.chromeBinPath.trim().length > 0) return settings.chromeBinPath;
  return defaultChromeBinPath(path.dirname(path.dirname(settings.ffmpegBinPath)));
}

export function slugifyRenderJob(context: RenderContext, explicitSlug?: string): string {
  if (explicitSlug && explicitSlug.trim().length > 0) {
    const sanitized = explicitSlug.trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    return sanitized.length > 0 ? sanitized : "render";
  }

  const raw = `${context.player.username}_${context.beatmap.title}_${context.beatmap.version}`;
  const sanitized = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "_")
    .slice(0, 64);

  return sanitized.length > 0 ? sanitized : "render";
}

export interface ExecuteRenderJobOptions {
  request: RenderJobRequest;
  settings: AppSettings;
  assetsRoot: string;
  signal?: AbortSignal;
  emitter?: EventEmitter;
  rawVideoOverridePath?: string;
  contextOverride?: RenderContext;
}

export async function executeRenderJob(options: ExecuteRenderJobOptions): Promise<RenderManifest> {
  const startedAtMs = Date.now();
  const req = RenderJobRequestSchema.parse(options.request);
  const settings = AppSettingsSchema.parse(options.settings);

  const emitStage = (
    stage: RenderJobProgress["stage"],
    stagePercent: number,
    overallPercent: number,
    message: string
  ): void => {
    if (!options.emitter) return;
    const progress = RenderJobProgressSchema.parse({
      jobId: req.jobId,
      stage,
      percent: Math.round(Math.min(100, Math.max(0, overallPercent)) * 10) / 10,
      stagePercent: Math.round(Math.min(100, Math.max(0, stagePercent)) * 10) / 10,
      message,
      timestamp: new Date().toISOString()
    });
    options.emitter.emit("job-progress", progress);
  };

  // ── Stage 1: resolving_data (0..10%) ──────────────────────────────────
  emitStage("resolving_data", 0, 0, "Resolving replay and beatmap data…");

  const context: RenderContext = options.contextOverride ?? await buildRenderContext({
    replayPath: req.replayPath,
    settings,
    osuFilePath: req.osuFilePath,
    skinPath: req.skinPath,
    customMessage: req.customMessage,
    profileOverride: req.profileOverride,
    ppRulesetMode: req.ppRulesetMode
  });

  emitStage("resolving_data", 50, 5, "Beatmap and replay data resolved.");

  const slug = slugifyRenderJob(context, req.slug);
  await mkdir(req.outputDir, { recursive: true });

  const finalVideoPath = path.join(req.outputDir, `${slug}_final.mp4`);
  const hudPngPath = path.join(req.outputDir, `${slug}_hud.png`);
  const thumbnailPngPath = path.join(req.outputDir, `${slug}_thumbnail.png`);
  const manifestPath = path.join(req.outputDir, `${slug}_manifest.json`);

  emitStage("resolving_data", 100, 10, "Data resolution complete.");

  // ── Stage 2: unpacking_skin (10..15%) ────────────────────────────────
  emitStage("unpacking_skin", 0, 10, "Preparing skin…");

  let fallbackSkin = "default";
  try {
    const configRaw = await readFile(settings.renderConfigPath, "utf-8");
    const configObj = JSON.parse(configRaw) as Record<string, unknown>;
    const skinSection = configObj.Skin;
    if (skinSection && typeof skinSection === "object" && skinSection !== null) {
      const currentSkin = (skinSection as Record<string, unknown>).CurrentSkin;
      if (typeof currentSkin === "string" && currentSkin.trim().length > 0) {
        fallbackSkin = currentSkin.trim();
      }
    }
  } catch {
    // Use default fallback skin
  }

  const preparedSkin = await resolveSkinSelection(
    req.skinPath,
    settings.osuSkinsDir,
    fallbackSkin
  );

  emitStage("unpacking_skin", 50, 12.5, `Skin ready: ${preparedSkin.skinName}`);

  // Prepare temp output directory for danser pass 1 intermediate files
  const tempOutputDir = path.join(req.outputDir, `_tmp_${req.jobId.replace(/[^a-zA-Z0-9_-]/g, "_")}`);
  await mkdir(tempOutputDir, { recursive: true });

  // Stage only this beatmap folder so danser-cli never scans thousands of maps on startup.
  const stagedSongs = await stageSingleBeatmapSongsDir(
    context.beatmap.osuFilePath,
    tempOutputDir,
    settings.osuSongsDir
  );

  // ── Oyuncu kartı: danser'dan önceki kararlar ───────────────────────────
  const cardOpts = req.playerCard?.enabled ? req.playerCard : null;
  const cardWarnings: string[] = [];
  let cardPlan: CardDanserPlan | null = null;
  let cardPageData: CardPageData | null = null;
  let beatmapTiming: BeatmapAudioTiming | null = null;
  const chromePath = resolveChromeBinPath(settings);
  if (cardOpts) {
    cardPageData = buildCardPageData(context.player, options.assetsRoot);
    if (!cardPageData) {
      cardWarnings.push("Oyuncu kartı çizilmedi: osu! API profil verisi yok (Ayarlar'da osu! API bilgilerini girin).");
    } else if (!existsSync(chromePath)) {
      cardWarnings.push(`Oyuncu kartı çizilmedi: tarayıcı bulunamadı (${chromePath}). "pnpm bootstrap" ile indirin.`);
      cardPageData = null;
    } else {
      try {
        beatmapTiming = await readBeatmapAudioTiming(context.beatmap.osuFilePath);
      } catch (err) {
        cardWarnings.push(`Harita dosyası okunamadı (${String(err)}); ilk nota ölçülemeyecek.`);
      }
      cardPlan = planCardDanser(
        cardOpts,
        beatmapTiming?.firstObjectMs ?? null,
        speedFromModsBitmask(context.score.modsBitmask)
      );
      cardWarnings.push(...cardPlan.warnings);
    }
  }

  const patched = await createPatchedDanserConfig({
    jobId: req.jobId,
    baseRenderConfigPath: settings.renderConfigPath,
    danserDir: path.dirname(settings.danserBinPath),
    osuSongsDir: stagedSongs.songsDir,
    osuSkinsDir: settings.osuSkinsDir,
    osuReplaysDir: settings.osuReplaysDir,
    skinName: preparedSkin.skinName,
    tempOutputDir,
    platformProfile: req.platformProfile,
    nvencAvailable:
      settings.preferredEncoder === "h264_nvenc" ||
      (settings.preferredEncoder === "auto" && process.platform === "win32"),
    resolutionOverride: req.resolutionOverride,
    danserOverrides: cardPlan
      ? mergeDanserOverrides(req.danserOverrides, cardPlan.danserOverrides)
      : req.danserOverrides
  });

  emitStage("unpacking_skin", 100, 15, "Skin and config prepared.");

  // ── Stages 3–6 wrapped in try/finally for cleanup ────────────────────
  try {
    let rawVideoPath: string;

    // Stage 3: danser_pass1 (15..60%)
    if (options.rawVideoOverridePath) {
      rawVideoPath = options.rawVideoOverridePath;
      emitStage("danser_pass1", 100, 60, "Using provided raw video override.");
    } else {
      emitStage("danser_pass1", 0, 15, "Starting danser recording pass…");

      const pass1Emitter = new EventEmitter();
      let lastStartupLogMs = 0;
      pass1Emitter.on("progress", (payload: { percent: number }) => {
        const p = Math.min(100, Math.max(0, payload.percent));
        emitStage("danser_pass1", p, 15 + p * 0.45, `Danser recording: ${p.toFixed(1)}%`);
      });
      pass1Emitter.on("log", (payload: { line: string }) => {
        const now = Date.now();
        if (now - lastStartupLogMs < 1500) return;
        if (/(?:Database|Importing|Loading|Initializing|Starting encoding|Audio|Skin)/i.test(payload.line)) {
          lastStartupLogMs = now;
          const clean = payload.line.trim().slice(0, 120);
          emitStage("danser_pass1", 0, 15, `Danser: ${clean}`);
        }
      });

      const pass1Res = await runDanserPass1(
        {
          danserBinPath: settings.danserBinPath,
          ffmpegBinDir: path.dirname(settings.ffmpegBinPath),
          replayPath: req.replayPath,
          settingsName: patched.settingsName,
          outBaseName: `${slug}_raw`,
          tempOutputDir,
          extraArgs: cardPlan?.extraArgs,
          // -nodbcheck kullanılmaz: geçici Songs klasöründe tek harita olduğu için tam tarama
          // zaten anında biter ve danser veritabanındaki artık var olmayan eski kayıtları temizler.
          // nodbcheck açıkken danser bu eski kayıtlara güvenip yanlış klasörü açmaya çalışıyordu.
          signal: options.signal
        },
        pass1Emitter
      );
      rawVideoPath = pass1Res.rawVideoPath;

      emitStage("danser_pass1", 100, 60, "Danser recording complete.");
    }

    // Probe raw video info
    const probed = await probeVideoInfo(settings.ffprobeBinPath, rawVideoPath);

    // ── Oyuncu kartı: ölçümler (siyah açılış, ilk nota) ──────────────────
    let trimSec = 0;
    let firstNoteSimilarity: number | null = null;
    let cardTimeline: CardTimeline | null = null;
    if (cardPlan && cardOpts && !isSixteenByNine(probed.width, probed.height)) {
      cardWarnings.push(`Oyuncu kartı çizilmedi: kart 16:9 video için tasarlandı (video ${probed.width}x${probed.height}).`);
      cardPlan = null;
    }
    if (cardPlan && cardOpts) {
      emitStage("card_intro", 0, 60, "Kart: danser açılışı ölçülüyor…");
      try {
        trimSec = await measureFadeInEnd(settings.ffmpegBinPath, rawVideoPath, probed.fps);
      } catch (err) {
        cardWarnings.push(`danser'ın siyah açılışı ölçülemedi (${String(err)}); kırpılmadı.`);
      }
      let firstNoteRawSec: number | null = null;
      const needsFirstNote = cardOpts.start.mode === "first_note" || cardOpts.cutAfterFirstNoteSec != null;
      if (needsFirstNote && beatmapTiming?.audioPath && beatmapTiming.firstObjectMs != null) {
        emitStage("card_intro", 5, 60, "Kart: ilk nota ses eşleşmesiyle aranıyor…");
        try {
          const m = await measureFirstNoteInVideo({
            ffmpegPath: settings.ffmpegBinPath,
            videoPath: rawVideoPath,
            audioPath: beatmapTiming.audioPath,
            firstObjectMs: beatmapTiming.firstObjectMs,
            speed: speedFromModsBitmask(context.score.modsBitmask)
          });
          firstNoteRawSec = m.videoSec;
          firstNoteSimilarity = m.similarity;
        } catch (err) {
          cardWarnings.push(String(err instanceof Error ? err.message : err));
        }
      }
      cardTimeline = resolveCardTimeline({
        opts: cardOpts,
        durationSec: cardPlan.durationSec,
        rawVideoDurationSec: probed.durationSec,
        trimSec,
        firstNoteRawSec
      });
      cardWarnings.push(...cardTimeline.warnings);
    }
    // Final videonun süresi (kart yoksa ham videonun süresi: eski davranış).
    const outputDurationSec = cardTimeline?.outputDurationSec ?? probed.durationSec;
    // Video ilk notadan sonra kesiliyorsa sonuç ekranı yok: HUD videoyla birlikte kapansın.
    const hudResultsOffsetOverride = cardTimeline?.cutAtSec != null ? 0.5 : undefined;

    // Stage 4: composing_assets (60..70%)
    emitStage("composing_assets", 0, 60, "Composing overlay assets…");

    const overlays: FfmpegOverlayInputSpec[] = [];

    // HUD template
    const hudTemplatePath = req.hudTemplatePath
      ?? path.join(options.assetsRoot, "templates", "hud_default.json");
    const hudTemplateRaw = await readFile(hudTemplatePath, "utf-8");
    const hudTemplate = TemplateSchema.parse(JSON.parse(hudTemplateRaw));

    const hudVideoResolution = { width: probed.width, height: probed.height };
    const hudComposed = await composeTemplate(hudTemplate, context, {
      assetsRoot: options.assetsRoot,
      videoResolution: hudVideoResolution
    });
    await writeFile(hudPngPath, hudComposed.pngBuffer);

    overlays.push({
      pngPath: hudPngPath,
      width: hudComposed.width,
      height: hudComposed.height,
      placement: {
        ...hudTemplate.placement,
        offsetX: Math.round(hudTemplate.placement.offsetX * hudComposed.scaleX),
        offsetY: Math.round(hudTemplate.placement.offsetY * hudComposed.scaleY)
      },
      timing: computeOverlayTiming({
        videoDurationSec: outputDurationSec,
        leadInHold: patched.leadInHold,
        resultsScreenTime: patched.resultsScreenTime,
        timeline: hudTemplate.timeline,
        resultsOffsetOverride: hudResultsOffsetOverride
      })
    });

    emitStage("composing_assets", 33, 63.3, "HUD overlay composed.");

    // Thumbnail template
    const thumbnailTemplatePath = req.thumbnailTemplatePath
      ?? path.join(options.assetsRoot, "templates", "thumbnail_default.json");
    const thumbnailTemplateRaw = await readFile(thumbnailTemplatePath, "utf-8");
    const thumbnailTemplate = TemplateSchema.parse(JSON.parse(thumbnailTemplateRaw));

    const thumbnailComposed = await composeTemplate(thumbnailTemplate, context, {
      assetsRoot: options.assetsRoot
    });
    await writeFile(thumbnailPngPath, thumbnailComposed.pngBuffer);

    emitStage("composing_assets", 66, 66.6, "Thumbnail overlay composed.");

    // Extra overlays
    for (let i = 0; i < req.extraOverlays.length; i++) {
      const extraOverlayPath = req.extraOverlays[i];
      const extraRaw = await readFile(extraOverlayPath, "utf-8");
      const extraTemplate = TemplateSchema.parse(JSON.parse(extraRaw));

      const extraPngPath = path.join(
        req.outputDir,
        `${slug}_extra_${i}.png`
      );

      const extraComposed = await composeTemplate(extraTemplate, context, {
        assetsRoot: options.assetsRoot,
        videoResolution: hudVideoResolution
      });
      await writeFile(extraPngPath, extraComposed.pngBuffer);

      overlays.push({
        pngPath: extraPngPath,
        width: extraComposed.width,
        height: extraComposed.height,
        placement: {
          ...extraTemplate.placement,
          offsetX: Math.round(extraTemplate.placement.offsetX * extraComposed.scaleX),
          offsetY: Math.round(extraTemplate.placement.offsetY * extraComposed.scaleY)
        },
        timing: computeOverlayTiming({
          videoDurationSec: outputDurationSec,
          leadInHold: patched.leadInHold,
          resultsScreenTime: patched.resultsScreenTime,
          timeline: extraTemplate.timeline,
          resultsOffsetOverride: hudResultsOffsetOverride
        })
      });

      emitStage(
        "composing_assets",
        66 + Math.round(((i + 1) / req.extraOverlays.length) * 34),
        66.6 + ((i + 1) / req.extraOverlays.length) * 3.4,
        `Extra overlay ${i + 1}/${req.extraOverlays.length} composed.`
      );
    }

    emitStage("composing_assets", 100, 70, "All overlay assets composed.");

    // Stage 4b: card_intro (70..85%) — sadece kart açıksa
    let cardIntroPath: string | undefined;
    let cardCoverPngPath: string | undefined;
    if (cardPlan && cardTimeline && cardPageData) {
      emitStage("card_intro", 10, 70, "Kart: arka plan kareleri çıkarılıyor…");
      try {
        const background = await extractBackgroundFrames({
          ffmpegPath: settings.ffmpegBinPath,
          videoPath: rawVideoPath,
          startSec: trimSec + cardTimeline.cardStartSec,
          durationSec: cardPlan.durationSec,
          fps: probed.fps,
          outDir: path.join(tempOutputDir, "card_frames")
        });
        const result = await renderCardIntro({
          chromePath,
          ffmpegPath: settings.ffmpegBinPath,
          pageHtmlPath: cardPagePath(options.assetsRoot),
          data: cardPageData,
          durationSec: cardPlan.durationSec,
          fps: probed.fps,
          width: probed.width,
          height: probed.height,
          supersample: cardOpts?.supersample ?? 2,
          background,
          outputDir: req.outputDir,
          introFileName: `${slug}_card_intro.mp4`,
          coverFileName: `${slug}_card.png`,
          signal: options.signal,
          onProgress: (done, total) => {
            // Saniyede bir bildir (her kare için bir kayıt satırı olmasın).
            if (done % Math.max(1, Math.round(probed.fps)) !== 0 && done !== total) return;
            const p = (done / total) * 100;
            emitStage("card_intro", 10 + p * 0.9, 70 + p * 0.15, `Kart çiziliyor: ${done}/${total} kare`);
          }
        });
        cardIntroPath = result.introPath;
        cardCoverPngPath = result.coverPngPath;
        cardWarnings.push(...result.warnings);
      } catch (err) {
        if (isAbortError(err) || options.signal?.aborted) throw err;
        // Kart isteğe bağlı: çizilemezse render kartsız tamamlanır, sebep manifest'te yazar.
        cardWarnings.push(`Oyuncu kartı çizilemedi: ${err instanceof Error ? err.message : String(err)}`);
      }
      emitStage("card_intro", 100, 85, cardIntroPath ? "Kart hazır." : "Kart atlandı.");
    }

    // Stage 5: ffmpeg_pass2 (70..99%, kart varsa 85..99%)
    const pass2Base = cardPlan ? 85 : 70;
    const pass2Span = 99 - pass2Base;
    emitStage("ffmpeg_pass2", 0, pass2Base, "Starting FFmpeg overlay pass…");

    const pass2Emitter = new EventEmitter();
    pass2Emitter.on("progress", (payload: { percent: number }) => {
      const p = Math.min(100, Math.max(0, payload.percent));
      emitStage("ffmpeg_pass2", p, pass2Base + (p / 100) * pass2Span, `FFmpeg overlay: ${p.toFixed(1)}%`);
    });

    await runFfmpegOverlayPass(
      {
        ffmpegPath: settings.ffmpegBinPath,
        inputVideoPath: rawVideoPath,
        outputVideoPath: finalVideoPath,
        videoDurationSec: outputDurationSec,
        inputStartSec: trimSec,
        introVideo: cardIntroPath && cardTimeline
          ? { path: cardIntroPath, startSec: cardTimeline.cardStartSec }
          : undefined,
        endFade: cardTimeline?.cutAtSec != null
          ? { atSec: cardTimeline.cutAtSec, durationSec: 0.5 }
          : undefined,
        videoWidth: probed.width,
        videoHeight: probed.height,
        fps: probed.fps,
        overlays,
        encoder: patched.encoder,
        cq: 22,
        preset: patched.encoder === "h264_nvenc" ? "p5" : "veryfast",
        signal: options.signal
      },
      pass2Emitter
    );

    emitStage("ffmpeg_pass2", 100, 99, "FFmpeg overlay pass complete.");

    // Stage 6: completed (100%)
    const timing = computeOverlayTiming({
      videoDurationSec: outputDurationSec,
      leadInHold: patched.leadInHold,
      resultsScreenTime: patched.resultsScreenTime,
      timeline: hudTemplate.timeline,
      resultsOffsetOverride: hudResultsOffsetOverride
    });

    const manifest: RenderManifest = RenderManifestSchema.parse({
      jobId: req.jobId,
      slug,
      createdAt: new Date().toISOString(),
      durationMs: Math.max(0, Date.now() - startedAtMs),
      videoDurationSec: outputDurationSec,
      encoder: patched.encoder,
      resolution: {
        width: probed.width,
        height: probed.height,
        fps: probed.fps
      },
      timing,
      outputs: {
        finalVideoPath,
        hudPngPath,
        thumbnailPngPath,
        manifestPath,
        ...(cardIntroPath ? { cardIntroPath } : {}),
        ...(cardCoverPngPath ? { cardCoverPngPath } : {})
      },
      ...(cardOpts
        ? {
            playerCard: {
              rendered: Boolean(cardIntroPath),
              trimStartSec: Number(trimSec.toFixed(3)),
              cardStartSec: cardIntroPath && cardTimeline ? Number(cardTimeline.cardStartSec.toFixed(3)) : null,
              cardDurationSec: cardPlan?.durationSec ?? 0,
              danserHoldSec: cardPlan?.holdSec ?? 0,
              firstNoteSec: cardTimeline?.firstNoteSec != null ? Number(cardTimeline.firstNoteSec.toFixed(3)) : null,
              firstNoteSimilarity: firstNoteSimilarity != null ? Number(firstNoteSimilarity.toFixed(3)) : null,
              cutAtSec: cardTimeline?.cutAtSec != null ? Number(cardTimeline.cutAtSec.toFixed(3)) : null,
              warnings: cardWarnings
            }
          }
        : {}),
      context
    });

    await writeFile(manifestPath, JSON.stringify(manifest, null, "\t"), "utf-8");

    emitStage("completed", 100, 100, "Render job completed successfully.");

    return manifest;
  } finally {
    await patched.cleanup();
    await stagedSongs.cleanup();
    await rm(tempOutputDir, { recursive: true, force: true }).catch(() => {});
  }
}
