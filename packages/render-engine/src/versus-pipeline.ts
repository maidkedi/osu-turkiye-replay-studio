import { EventEmitter } from "node:events";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  VERSUS_SHARED_SETTINGS,
  VERSUS_CONFIG_FILES,
  AppSettingsSchema,
  RenderJobProgressSchema,
  RenderManifestSchema,
  VersusRenderJobRequestSchema,
  type AppSettings,
  type RenderJobProgress,
  type RenderManifest,
  type VersusRenderContext,
  type VersusRenderJobRequest
} from "@osu-render/contracts";
import {
  buildRenderContext,
  formatReplayDateDDMMYYYY
} from "@osu-render/osu-data";
import {
  composeVersusOverlay,
  composeVersusShortsOverlay,
  composeVersusThumbnail,
  getVersusShortsVideoSlots,
  getVersusVideoSlots
} from "@osu-render/composer";
import { resolveSkinSelection } from "./osk-manager.js";
import { introSkipsForBothPlayers } from "./skip-intro.js";
import { stageSingleBeatmapSongsDir } from "./songs-staging.js";
import { createPatchedDanserConfig } from "./config-patcher.js";
import {
  clearDanserCredentials,
  scoreboardWarningFromLog,
  syncDanserCredentials,
  type DanserLoginProvider
} from "./danser-credentials.js";
import { probeNvencSupport } from "./process-utils.js";
import { runDanserPass1 } from "./danser-runner.js";
import {
  getEngineNameForMode,
  resolvePythonRendererPaths,
  runPythonModeRenderPass,
  type PythonGameMode
} from "./py-renderer-runner.js";

function deepMergeOverrides(
  base?: Record<string, unknown>,
  extra?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!base && !extra) return undefined;
  const out: Record<string, unknown> = base ? structuredClone(base) : {};
  if (!extra) return out;
  for (const [key, val] of Object.entries(extra)) {
    const cur = out[key];
    if (
      val &&
      typeof val === "object" &&
      !Array.isArray(val) &&
      cur &&
      typeof cur === "object" &&
      !Array.isArray(cur)
    ) {
      out[key] = deepMergeOverrides(cur as Record<string, unknown>, val as Record<string, unknown>);
    } else {
      out[key] = val;
    }
  }
  return out;
}
import { computeOverlayTiming, probeVideoInfo } from "./timing.js";
import { runFfmpegVersusPass } from "./ffmpeg-versus-compositor.js";

export function pickSharedSettings(config: Record<string, unknown>): Record<string, Record<string, unknown>> {
  const shared: Record<string, Record<string, unknown>> = {};
  for (const [section, key] of VERSUS_SHARED_SETTINGS) {
    const value = (config[section] as Record<string, unknown> | undefined)?.[key];
    if (value !== undefined) (shared[section] ??= {})[key] = value;
  }
  return shared;
}

export interface ExecuteVersusRenderJobOptions {
  request: VersusRenderJobRequest;
  settings: AppSettings;
  assetsRoot: string;
  signal?: AbortSignal;
  emitter?: EventEmitter;
  /** The user's osu! login, asked for only when a country leaderboard is rendered. */
  getDanserLogin?: DanserLoginProvider;
  leftRawVideoOverridePath?: string;
  rightRawVideoOverridePath?: string;
  contextOverride?: VersusRenderContext;
}

function slugifyVersus(leftUser: string, rightUser: string, title: string, explicitSlug?: string): string {
  if (explicitSlug && explicitSlug.trim().length > 0) {
    const clean = explicitSlug.trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    return clean.length > 0 ? clean : "versus_render";
  }
  const raw = `${leftUser}_vs_${rightUser}_${title}`.toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 64);
  return raw.length > 0 ? raw : "versus_render";
}

async function readFallbackSkin(renderConfigPath: string): Promise<string> {
  try {
    const raw = await readFile(renderConfigPath, "utf-8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const skin = parsed.Skin;
    if (skin && typeof skin === "object") {
      const cur = (skin as Record<string, unknown>).CurrentSkin;
      if (typeof cur === "string" && cur.trim().length > 0) {
        return cur.trim();
      }
    }
  } catch {
    // fallback to default
  }
  return "default";
}

export async function executeVersusRenderJob(
  options: ExecuteVersusRenderJobOptions
): Promise<RenderManifest> {
  const startedAtMs = Date.now();
  const req = VersusRenderJobRequestSchema.parse(options.request);
  const settings = AppSettingsSchema.parse(options.settings);

  const emitStage = (
    stage: RenderJobProgress["stage"],
    stagePercent: number,
    overallPercent: number,
    message: string
  ): void => {
    if (!options.emitter) return;
    options.emitter.emit(
      "job-progress",
      RenderJobProgressSchema.parse({
        jobId: req.jobId,
        stage,
        percent: Math.round(Math.min(100, Math.max(0, overallPercent)) * 10) / 10,
        stagePercent: Math.round(Math.min(100, Math.max(0, stagePercent)) * 10) / 10,
        message,
        timestamp: new Date().toISOString()
      })
    );
  };

  // ── Stage 1: resolving_data (0..10%) ──────────────────────────────────
  emitStage("resolving_data", 0, 0, "1v1 replay verileri çözülüyor…");

  let versusContext: VersusRenderContext;
  if (options.contextOverride ?? req.contextOverride) {
    versusContext = (options.contextOverride ?? req.contextOverride)!;
  } else {
    const [leftCtx, rightCtx] = await Promise.all([
      buildRenderContext({
        replayPath: req.leftReplayPath,
        settings,
        osuFilePath: req.osuFilePath,
        skinPath: req.leftSkinPath,
        ppRulesetMode: req.ppRulesetMode
      }),
      buildRenderContext({
        replayPath: req.rightReplayPath,
        settings,
        osuFilePath: req.osuFilePath,
        skinPath: req.rightSkinPath,
        ppRulesetMode: req.ppRulesetMode
      })
    ]);
    const statsCtx = req.statsSource === "right" ? rightCtx : leftCtx;
    versusContext = {
      left: {
        context: leftCtx,
        replayPath: req.leftReplayPath,
        skinPath: req.leftSkinPath,
        playstyle: leftCtx.player.playstyle?.length ? leftCtx.player.playstyle : ["keyboard", "mouse"],
        replayDateText: formatReplayDateDDMMYYYY(leftCtx.score.playedAt)
      },
      right: {
        context: rightCtx,
        replayPath: req.rightReplayPath,
        skinPath: req.rightSkinPath,
        playstyle: rightCtx.player.playstyle?.length ? rightCtx.player.playstyle : ["keyboard", "mouse"],
        replayDateText: formatReplayDateDDMMYYYY(rightCtx.score.playedAt)
      },
      statsSource: req.statsSource,
      beatmapStats: {
        starRating: statsCtx.beatmap.starRating,
        bpm: statsCtx.beatmap.bpm ?? 0,
        cs: statsCtx.beatmap.cs ?? 4,
        ar: statsCtx.beatmap.ar ?? 5,
        od: statsCtx.beatmap.od ?? 5,
        hp: statsCtx.beatmap.hp ?? 5,
        mods: req.statsSource === "nomod" ? [] : statsCtx.score.mods
      },
      backgroundPreset: req.backgroundPreset,
      customBackgroundPath: req.customBackgroundPath,
      resolution: req.resolution
    };
  }

  const slug = slugifyVersus(
    versusContext.left.context.player.username,
    versusContext.right.context.player.username,
    versusContext.left.context.beatmap.title,
    req.slug
  );
  await mkdir(req.outputDir, { recursive: true });

  const finalVideoPath = path.join(req.outputDir, `${slug}_1v1_final.mp4`);
  const overlayPngPath = path.join(req.outputDir, `${slug}_1v1_overlay.png`);
  const thumbnailPngPath = path.join(req.outputDir, `${slug}_1v1_thumbnail.png`);
  const manifestPath = path.join(req.outputDir, `${slug}_1v1_manifest.json`);

  emitStage("resolving_data", 100, 10, "1v1 veriler hazır.");

  // ── Stage 2: unpacking_skin (10..15%) ─────────────────────────────────
  emitStage("unpacking_skin", 0, 10, "Skinler hazırlanıyor…");
  const configFiles = VERSUS_CONFIG_FILES[req.layout ?? "landscape_16_9"];
  const configDir = path.dirname(settings.renderConfigPath);
  const leftConfigPath = path.join(configDir, configFiles.left);
  const rightConfigPath = path.join(configDir, configFiles.right);
  const [leftDefaultSkin, rightDefaultSkin] = await Promise.all([
    readFallbackSkin(leftConfigPath),
    readFallbackSkin(rightConfigPath)
  ]);
  const [leftSkin, rightSkin] = await Promise.all([
    resolveSkinSelection(req.leftSkinPath, settings.osuSkinsDir, leftDefaultSkin),
    resolveSkinSelection(req.rightSkinPath, settings.osuSkinsDir, rightDefaultSkin)
  ]);

  const safeJobId = req.jobId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const tempOutputDir = path.join(req.outputDir, `_tmp_1v1_${safeJobId}`);
  let stagedSongs: Awaited<ReturnType<typeof stageSingleBeatmapSongsDir>> | null = null;
  let leftPatched: Awaited<ReturnType<typeof createPatchedDanserConfig>> | null = null;
  let rightPatched: Awaited<ReturnType<typeof createPatchedDanserConfig>> | null = null;
  let credentialsWritten = false;

  try {
    await mkdir(tempOutputDir, { recursive: true });

    const osuFilePath =
      versusContext.left.context.beatmap.osuFilePath ?? versusContext.right.context.beatmap.osuFilePath;

    // Stage only this beatmap folder so both danser passes skip scanning thousands of maps.
    stagedSongs = await stageSingleBeatmapSongsDir(
      osuFilePath,
      tempOutputDir,
      settings.osuSongsDir
    );

    const isShorts = req.layout === "shorts_9_16";
    const slots = isShorts
      ? getVersusShortsVideoSlots(req.resolution)
      : getVersusVideoSlots(req.resolution);
    const nvencAvailable =
      settings.preferredEncoder === "h264_nvenc"
        ? true
        : settings.preferredEncoder === "libx264"
          ? false
          : await probeNvencSupport(settings.ffmpegBinPath);

    leftPatched = await createPatchedDanserConfig({
      jobId: `${safeJobId}_left`,
      baseRenderConfigPath: leftConfigPath,
      danserDir: path.dirname(settings.danserBinPath),
      osuSongsDir: stagedSongs.songsDir,
      osuSkinsDir: settings.osuSkinsDir,
      osuReplaysDir: settings.osuReplaysDir,
      skinName: leftSkin.skinName,
      tempOutputDir,
      platformProfile: req.platformProfile,
      nvencAvailable,
      resolutionOverride: {
        width: slots.left.width,
        height: slots.left.height,
        fps: req.resolution.fps
      },
      danserOverrides: deepMergeOverrides(
        deepMergeOverrides(req.danserOverrides, req.leftDanserOverrides),
        // The right player takes this from the left one, so it turns the skip off for both
        (await introSkipsForBothPlayers(osuFilePath)) ? undefined : { Gameplay: { AlwaysSkipIntro: false } }
      )
    });
    const sharedWithLeft = pickSharedSettings(leftPatched.rawConfig);
    rightPatched = await createPatchedDanserConfig({
      jobId: `${safeJobId}_right`,
      baseRenderConfigPath: rightConfigPath,
      danserDir: path.dirname(settings.danserBinPath),
      osuSongsDir: stagedSongs.songsDir,
      osuSkinsDir: settings.osuSkinsDir,
      osuReplaysDir: settings.osuReplaysDir,
      skinName: rightSkin.skinName,
      tempOutputDir,
      platformProfile: req.platformProfile,
      nvencAvailable,
      resolutionOverride: {
        width: slots.right.width,
        height: slots.right.height,
        fps: req.resolution.fps
      },
      danserOverrides: deepMergeOverrides(
        deepMergeOverrides(req.danserOverrides, req.rightDanserOverrides),
        sharedWithLeft
      ),
      ...(req.audioMode === "stereo_hitsounds" ? { audioOverride: { musicVolume: 0 } } : {})
    });
    const scoreboard = await syncDanserCredentials({
      danserDir: path.dirname(settings.danserBinPath),
      osuApi: settings.osuApi,
      getLogin: options.getDanserLogin,
      configs: [leftPatched.rawConfig, rightPatched.rawConfig]
    });
    credentialsWritten = scoreboard.written;
    if (scoreboard.warning) options.emitter?.emit("job-warning", scoreboard.warning);

    emitStage("unpacking_skin", 100, 15, "Skin ve Danser profilleri hazır.");
    // ── Stage 3: danser_pass1 / python mode renderer (15..65%: Left 15..40%, Right 40..65%) ──
    const leftMode = versusContext.left.context.score.gameMode ?? 0;
    const rightMode = versusContext.right.context.score.gameMode ?? 0;
    const pyPaths = resolvePythonRendererPaths({
      pythonBinPath: settings.pythonBinPath,
      pyRenderersDir: settings.pyRenderersDir,
      binRoot: path.resolve(path.dirname(settings.ffmpegBinPath), "..")
    });

    let leftRawPath: string;
    if (options.leftRawVideoOverridePath) {
      leftRawPath = options.leftRawVideoOverridePath;
      emitStage("danser_pass1", 50, 40, "Sol oyuncu video override kullanılıyor.");
    } else if (leftMode === 1 || leftMode === 2 || leftMode === 3) {
      const pyMode = leftMode as PythonGameMode;
      const engineName = getEngineNameForMode(pyMode);
      emitStage("danser_pass1", 0, 15, `Sol oyuncu ${engineName} kaydı başlıyor…`);
      const leftEmitter = new EventEmitter();
      leftEmitter.on("progress", (payload: { percent: number }) => {
        const p = Math.min(100, Math.max(0, payload.percent));
        emitStage("danser_pass1", p * 0.5, 15 + p * 0.25, `Sol ${engineName}: ${p.toFixed(1)}%`);
      });
      const skinCandidate =
        leftSkin.skinName && leftSkin.skinName !== "default"
          ? path.join(settings.osuSkinsDir, leftSkin.skinName)
          : null;
      const leftRes = await runPythonModeRenderPass(
        {
          gameMode: pyMode,
          pythonBinPath: pyPaths.pythonBinPath,
          renderersDir: pyPaths.renderersDir,
          ffmpegBinDir: path.dirname(settings.ffmpegBinPath),
          replayPath: req.leftReplayPath,
          osuFilePath: versusContext.left.context.beatmap.osuFilePath,
          outputMp4Path: path.join(tempOutputDir, `${slug}_left_raw.mp4`),
          width: slots.left.width,
          height: slots.left.height,
          fps: req.resolution.fps,
          encoder: settings.preferredEncoder,
          skinDir: skinCandidate,
          pp: versusContext.left.context.score.pp,
          starRating: versusContext.beatmapStats.starRating,
          showResults: false,
          signal: options.signal
        },
        leftEmitter
      );
      leftRawPath = leftRes.rawVideoPath;
    } else {
      emitStage("danser_pass1", 0, 15, "Sol oyuncu Danser kaydı başlıyor…");
      const leftEmitter = new EventEmitter();
      let lastLeftLogMs = 0;
      leftEmitter.on("progress", (payload: { percent: number }) => {
        const p = Math.min(100, Math.max(0, payload.percent));
        emitStage("danser_pass1", p * 0.5, 15 + p * 0.25, `Sol oyuncu kayıt: ${p.toFixed(1)}%`);
      });
      leftEmitter.on("log", (payload: { line: string }) => {
        const warning = scoreboardWarningFromLog(payload.line);
        if (warning) options.emitter?.emit("job-warning", warning);
        const now = Date.now();
        if (now - lastLeftLogMs < 1500) return;
        if (/(?:Database|Importing|Loading|Initializing|Starting encoding|Audio|Skin)/i.test(payload.line)) {
          lastLeftLogMs = now;
          emitStage("danser_pass1", 0, 15, `Sol Danser: ${payload.line.trim().slice(0, 110)}`);
        }
      });
      const leftRes = await runDanserPass1(
        {
          danserBinPath: settings.danserBinPath,
          ffmpegBinDir: path.dirname(settings.ffmpegBinPath),
          replayPath: req.leftReplayPath,
          settingsName: leftPatched.settingsName,
          outBaseName: `${slug}_left_raw`,
          tempOutputDir,
          // -nodbcheck kullanılmaz: geçici Songs klasöründe tek harita olduğu için tam tarama
          // zaten anında biter ve danser veritabanındaki artık var olmayan eski kayıtları temizler.
          // nodbcheck açıkken danser bu eski kayıtlara güvenip yanlış klasörü açmaya çalışıyordu.
          signal: options.signal
        },
        leftEmitter
      );
      leftRawPath = leftRes.rawVideoPath;
    }

    let rightRawPath: string;
    if (options.rightRawVideoOverridePath) {
      rightRawPath = options.rightRawVideoOverridePath;
      emitStage("danser_pass1", 100, 65, "Sağ oyuncu video override kullanılıyor.");
    } else if (rightMode === 1 || rightMode === 2 || rightMode === 3) {
      const pyMode = rightMode as PythonGameMode;
      const engineName = getEngineNameForMode(pyMode);
      emitStage("danser_pass1", 50, 40, `Sağ oyuncu ${engineName} kaydı başlıyor…`);
      const rightEmitter = new EventEmitter();
      rightEmitter.on("progress", (payload: { percent: number }) => {
        const p = Math.min(100, Math.max(0, payload.percent));
        emitStage("danser_pass1", 50 + p * 0.5, 40 + p * 0.25, `Sağ ${engineName}: ${p.toFixed(1)}%`);
      });
      const skinCandidate =
        rightSkin.skinName && rightSkin.skinName !== "default"
          ? path.join(settings.osuSkinsDir, rightSkin.skinName)
          : null;
      const rightRes = await runPythonModeRenderPass(
        {
          gameMode: pyMode,
          pythonBinPath: pyPaths.pythonBinPath,
          renderersDir: pyPaths.renderersDir,
          ffmpegBinDir: path.dirname(settings.ffmpegBinPath),
          replayPath: req.rightReplayPath,
          osuFilePath: versusContext.right.context.beatmap.osuFilePath,
          outputMp4Path: path.join(tempOutputDir, `${slug}_right_raw.mp4`),
          width: slots.right.width,
          height: slots.right.height,
          fps: req.resolution.fps,
          encoder: settings.preferredEncoder,
          skinDir: skinCandidate,
          pp: versusContext.right.context.score.pp,
          starRating: versusContext.beatmapStats.starRating,
          showResults: false,
          signal: options.signal
        },
        rightEmitter
      );
      rightRawPath = rightRes.rawVideoPath;
      emitStage("danser_pass1", 100, 65, "Her iki oyuncu kaydı tamamlandı.");
    } else {
      emitStage("danser_pass1", 50, 40, "Sağ oyuncu Danser kaydı başlıyor…");
      const rightEmitter = new EventEmitter();
      let lastRightLogMs = 0;
      rightEmitter.on("progress", (payload: { percent: number }) => {
        const p = Math.min(100, Math.max(0, payload.percent));
        emitStage("danser_pass1", 50 + p * 0.5, 40 + p * 0.25, `Sağ oyuncu kayıt: ${p.toFixed(1)}%`);
      });
      rightEmitter.on("log", (payload: { line: string }) => {
        const warning = scoreboardWarningFromLog(payload.line);
        if (warning) options.emitter?.emit("job-warning", warning);
        const now = Date.now();
        if (now - lastRightLogMs < 1500) return;
        if (/(?:Database|Importing|Loading|Initializing|Starting encoding|Audio|Skin)/i.test(payload.line)) {
          lastRightLogMs = now;
          emitStage("danser_pass1", 50, 40, `Sağ Danser: ${payload.line.trim().slice(0, 110)}`);
        }
      });
      const rightRes = await runDanserPass1(
        {
          danserBinPath: settings.danserBinPath,
          ffmpegBinDir: path.dirname(settings.ffmpegBinPath),
          replayPath: req.rightReplayPath,
          settingsName: rightPatched.settingsName,
          outBaseName: `${slug}_right_raw`,
          tempOutputDir,
          signal: options.signal
        },
        rightEmitter
      );
      rightRawPath = rightRes.rawVideoPath;
      emitStage("danser_pass1", 100, 65, "Her iki oyuncu kaydı tamamlandı.");
    }

    // ── Probe both raw videos ───────────────────────────────────────────
    const [leftInfo, rightInfo] = await Promise.all([
      probeVideoInfo(settings.ffprobeBinPath, leftRawPath),
      probeVideoInfo(settings.ffprobeBinPath, rightRawPath)
    ]);
    const totalDurationSec = Math.max(leftInfo.durationSec, rightInfo.durationSec);

    // ── Stage 4: composing_assets (65..75%) ─────────────────────────────
    emitStage("composing_assets", 0, 65, "1v1 overlay ve VS thumbnail oluşturuluyor…");
    const overlayPromise = isShorts
      ? composeVersusShortsOverlay(
          { ...versusContext, resolution: req.resolution },
          { assetsRoot: options.assetsRoot, resolution: req.resolution, previewMode: false }
        )
      : composeVersusOverlay(
          { ...versusContext, resolution: req.resolution },
          { assetsRoot: options.assetsRoot, previewMode: false }
        );
    const [overlayComposed, thumbComposed] = await Promise.all([
      overlayPromise,
      composeVersusThumbnail(versusContext, { assetsRoot: options.assetsRoot })
    ]);
    await Promise.all([
      writeFile(overlayPngPath, overlayComposed.pngBuffer),
      writeFile(thumbnailPngPath, thumbComposed.pngBuffer)
    ]);
    emitStage("composing_assets", 100, 75, "1v1 görseller hazır.");

    // ── Stage 5: ffmpeg_pass2 (75..98%) ─────────────────────────────────
    emitStage("ffmpeg_pass2", 0, 75, "FFmpeg 1v1 birleştirme başlıyor…");
    const ffEmitter = new EventEmitter();
    ffEmitter.on("progress", (payload: { percent: number }) => {
      const p = Math.min(100, Math.max(0, payload.percent));
      emitStage("ffmpeg_pass2", p, 75 + p * 0.23, `FFmpeg birleştirme: ${p.toFixed(1)}%`);
    });

    const rightIsPython = rightMode === 1 || rightMode === 2 || rightMode === 3;
    const usedEncoder = await runFfmpegVersusPass(
      {
        ffmpegPath: settings.ffmpegBinPath,
        leftVideoPath: leftRawPath,
        rightVideoPath: rightRawPath,
        overlayPngPath,
        outputVideoPath: finalVideoPath,
        totalDurationSec,
        width: req.resolution.width,
        height: req.resolution.height,
        fps: req.resolution.fps,
        slots,
        audioMode: req.audioMode,
        hasLeftAudio: leftInfo.hasAudio,
        hasRightAudio: rightInfo.hasAudio,
        muteRightAudio: req.audioMode === "stereo_hitsounds" && rightIsPython,
        encoder: leftPatched.encoder,
        allowEncoderFallback: settings.preferredEncoder === "auto" && req.platformProfile === "auto",
        preset: leftPatched.encoder === "h264_nvenc" ? "p5" : "veryfast",
        signal: options.signal
      },
      ffEmitter
    );

    emitStage("ffmpeg_pass2", 100, 98, "FFmpeg 1v1 birleştirme tamamlandı.");

    const timing = computeOverlayTiming({
      videoDurationSec: totalDurationSec,
      leadInHold: 0,
      resultsScreenTime: 0,
      timeline: {
        fadeInStart: 0,
        fadeInDuration: 0,
        fadeOutMode: "none",
        resultsBeforeEndOffset: 0,
        fadeOutDuration: 0
      }
    });

    const manifest = RenderManifestSchema.parse({
      jobId: req.jobId,
      slug,
      createdAt: new Date().toISOString(),
      durationMs: Date.now() - startedAtMs,
      videoDurationSec: totalDurationSec,
      encoder: usedEncoder,
      resolution: {
        width: req.resolution.width,
        height: req.resolution.height,
        fps: req.resolution.fps
      },
      timing,
      outputs: {
        finalVideoPath,
        hudPngPath: overlayPngPath,
        thumbnailPngPath,
        manifestPath
      },
      context: versusContext.left.context
    });

    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");
    emitStage("completed", 100, 100, "1v1 render tamamlandı!");
    return manifest;
  } finally {
    if (credentialsWritten) {
      await clearDanserCredentials(path.dirname(settings.danserBinPath)).catch(() => {});
    }
    await Promise.allSettled([
      leftPatched?.cleanup() ?? Promise.resolve(),
      rightPatched?.cleanup() ?? Promise.resolve()
    ]);
    await stagedSongs?.cleanup();
    await rm(tempOutputDir, { recursive: true, force: true }).catch(() => {});
  }
}
