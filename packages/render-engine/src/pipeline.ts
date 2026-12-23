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

import { buildRenderContext } from "@osu-render/osu-data";
import { composeTemplate } from "@osu-render/composer";
import { resolveSkinSelection } from "./osk-manager.js";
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
import { computeOverlayTiming, probeVideoInfo } from "./timing.js";
import { runFfmpegOverlayPass, type OverlayInputSpec as FfmpegOverlayInputSpec } from "./ffmpeg-compositor.js";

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

function mergeDanserOverrides(
  base: Record<string, unknown> | undefined,
  override: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!base && !override) return undefined;
  const out: Record<string, unknown> = base ? JSON.parse(JSON.stringify(base)) : {};
  const apply = (target: Record<string, unknown>, src: Record<string, unknown>): void => {
    for (const [key, value] of Object.entries(src)) {
      if (value === undefined) continue;
      if (
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value) &&
        typeof target[key] === "object" &&
        target[key] !== null &&
        !Array.isArray(target[key])
      ) {
        apply(target[key] as Record<string, unknown>, value as Record<string, unknown>);
      } else if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        target[key] = JSON.parse(JSON.stringify(value));
      } else {
        target[key] = value;
      }
    }
  };
  if (override) apply(out, override);
  return out;
}

export interface ExecuteRenderJobOptions {
  request: RenderJobRequest;
  settings: AppSettings;
  assetsRoot: string;
  signal?: AbortSignal;
  emitter?: EventEmitter;
  /** The user's osu! login, asked for only when a country leaderboard is rendered. */
  getDanserLogin?: DanserLoginProvider;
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
  let stagedSongs: Awaited<ReturnType<typeof stageSingleBeatmapSongsDir>> | null = null;
  let patched: Awaited<ReturnType<typeof createPatchedDanserConfig>> | null = null;
  let credentialsWritten = false;

  // ── Preparation + Stages 3–6 wrapped in try/finally for guaranteed cleanup ──
  try {
    await mkdir(tempOutputDir, { recursive: true });

    // Stage only this beatmap folder so danser-cli never scans thousands of maps on startup.
    stagedSongs = await stageSingleBeatmapSongsDir(
      context.beatmap.osuFilePath,
      tempOutputDir,
      settings.osuSongsDir
    );

    // Load HUD template early so template-level danserOverrides apply during danser pass 1.
    const hudTemplatePath = req.hudTemplatePath
      ?? path.join(options.assetsRoot, "templates", "hud_default.json");
    const hudTemplateRaw = await readFile(hudTemplatePath, "utf-8");
    const hudTemplate = TemplateSchema.parse(JSON.parse(hudTemplateRaw));

    const effectiveDanserOverrides = mergeDanserOverrides(
      hudTemplate.danserOverrides,
      req.danserOverrides
    );

    const nvencAvailable =
      settings.preferredEncoder === "h264_nvenc"
        ? true
        : settings.preferredEncoder === "libx264"
          ? false
          : await probeNvencSupport(settings.ffmpegBinPath);

    patched = await createPatchedDanserConfig({
      jobId: req.jobId,
      baseRenderConfigPath: settings.renderConfigPath,
      danserDir: path.dirname(settings.danserBinPath),
      osuSongsDir: stagedSongs.songsDir,
      osuSkinsDir: settings.osuSkinsDir,
      osuReplaysDir: settings.osuReplaysDir,
      skinName: preparedSkin.skinName,
      tempOutputDir,
      platformProfile: req.platformProfile,
      nvencAvailable,
      resolutionOverride: req.resolutionOverride,
      danserOverrides: effectiveDanserOverrides
    });
    const scoreboard = await syncDanserCredentials({
      danserDir: path.dirname(settings.danserBinPath),
      osuApi: settings.osuApi,
      getLogin: options.getDanserLogin,
      configs: [patched.rawConfig]
    });
    credentialsWritten = scoreboard.written;
    if (scoreboard.warning) options.emitter?.emit("job-warning", scoreboard.warning);

    emitStage("unpacking_skin", 100, 15, "Skin and config prepared.");

    let rawVideoPath: string;

    // Stage 3: danser_pass1 / python mode renderer (15..60%)
    const gameMode = context.score.gameMode ?? 0;
    const usePythonRenderer = gameMode === 1 || gameMode === 2 || gameMode === 3;
    if (options.rawVideoOverridePath) {
      rawVideoPath = options.rawVideoOverridePath;
      emitStage("danser_pass1", 100, 60, "Using provided raw video override.");
    } else if (usePythonRenderer) {
      const pyMode = gameMode as PythonGameMode;
      const engineName = getEngineNameForMode(pyMode);
      emitStage("danser_pass1", 0, 15, `Starting ${engineName} pass…`);

      const pyPaths = resolvePythonRendererPaths({
        pythonBinPath: settings.pythonBinPath,
        pyRenderersDir: settings.pyRenderersDir,
        binRoot: path.resolve(path.dirname(settings.ffmpegBinPath), "..")
      });
      const skinCandidate =
        preparedSkin.skinName && preparedSkin.skinName !== "default"
          ? path.join(settings.osuSkinsDir, preparedSkin.skinName)
          : null;
      const pyEmitter = new EventEmitter();
      pyEmitter.on("progress", (payload: { percent: number }) => {
        const p = Math.min(100, Math.max(0, payload.percent));
        emitStage("danser_pass1", p, 15 + p * 0.45, `${engineName}: ${p.toFixed(1)}%`);
      });

      const pyOut = path.join(tempOutputDir, `${slug}_raw.mp4`);
      const pyRes = await runPythonModeRenderPass(
        {
          gameMode: pyMode,
          pythonBinPath: pyPaths.pythonBinPath,
          renderersDir: pyPaths.renderersDir,
          ffmpegBinDir: path.dirname(settings.ffmpegBinPath),
          replayPath: req.replayPath,
          osuFilePath: context.beatmap.osuFilePath,
          outputMp4Path: pyOut,
          width: req.resolutionOverride?.width ?? 1920,
          height: req.resolutionOverride?.height ?? 1080,
          fps: req.resolutionOverride?.fps ?? 60,
          encoder: settings.preferredEncoder,
          skinDir: skinCandidate,
          pp: context.score.pp,
          starRating: context.beatmap.starRating,
          showResults: true,
          signal: options.signal
        },
        pyEmitter
      );
      rawVideoPath = pyRes.rawVideoPath;
      emitStage("danser_pass1", 100, 60, `${engineName} complete.`);
    } else {
      emitStage("danser_pass1", 0, 15, "Starting danser recording pass…");

      const pass1Emitter = new EventEmitter();
      let lastStartupLogMs = 0;
      pass1Emitter.on("progress", (payload: { percent: number }) => {
        const p = Math.min(100, Math.max(0, payload.percent));
        emitStage("danser_pass1", p, 15 + p * 0.45, `Danser recording: ${p.toFixed(1)}%`);
      });
      pass1Emitter.on("log", (payload: { line: string }) => {
        const warning = scoreboardWarningFromLog(payload.line);
        if (warning) options.emitter?.emit("job-warning", warning);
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
    const probed = await probeVideoInfo(settings.ffprobeBinPath, rawVideoPath, {
      signal: options.signal
    });

    // Stage 4: composing_assets (60..70%)
    emitStage("composing_assets", 0, 60, "Composing overlay assets…");

    const overlays: FfmpegOverlayInputSpec[] = [];

    // HUD template (already loaded & parsed before danser pass 1)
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
        videoDurationSec: probed.durationSec,
        leadInHold: patched.leadInHold,
        resultsScreenTime: patched.resultsScreenTime,
        timeline: hudTemplate.timeline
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
          videoDurationSec: probed.durationSec,
          leadInHold: patched.leadInHold,
          resultsScreenTime: patched.resultsScreenTime,
          timeline: extraTemplate.timeline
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

    // Stage 5: ffmpeg_pass2 (70..99%)
    emitStage("ffmpeg_pass2", 0, 70, "Starting FFmpeg overlay pass…");

    const pass2Emitter = new EventEmitter();
    pass2Emitter.on("progress", (payload: { percent: number }) => {
      const p = Math.min(100, Math.max(0, payload.percent));
      emitStage("ffmpeg_pass2", p, 70 + p * 0.29, `FFmpeg overlay: ${p.toFixed(1)}%`);
    });

    const usedEncoder = await runFfmpegOverlayPass(
      {
        ffmpegPath: settings.ffmpegBinPath,
        inputVideoPath: rawVideoPath,
        outputVideoPath: finalVideoPath,
        videoDurationSec: probed.durationSec,
        videoWidth: probed.width,
        videoHeight: probed.height,
        fps: probed.fps,
        overlays,
        encoder: patched.encoder,
        allowEncoderFallback: settings.preferredEncoder === "auto" && req.platformProfile === "auto",
        cq: 22,
        preset: patched.encoder === "h264_nvenc" ? "p5" : "veryfast",
        signal: options.signal
      },
      pass2Emitter
    );

    emitStage("ffmpeg_pass2", 100, 99, "FFmpeg overlay pass complete.");

    // Stage 6: completed (100%)
    const timing = computeOverlayTiming({
      videoDurationSec: probed.durationSec,
      leadInHold: patched.leadInHold,
      resultsScreenTime: patched.resultsScreenTime,
      timeline: hudTemplate.timeline
    });

    const manifest: RenderManifest = RenderManifestSchema.parse({
      jobId: req.jobId,
      slug,
      createdAt: new Date().toISOString(),
      durationMs: Math.max(0, Date.now() - startedAtMs),
      videoDurationSec: probed.durationSec,
      encoder: usedEncoder,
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
        manifestPath
      },
      context
    });

    await writeFile(manifestPath, JSON.stringify(manifest, null, "\t"), "utf-8");

    emitStage("completed", 100, 100, "Render job completed successfully.");

    return manifest;
  } finally {
    if (credentialsWritten) {
      await clearDanserCredentials(path.dirname(settings.danserBinPath)).catch(() => {});
    }
    await patched?.cleanup();
    await stagedSongs?.cleanup();
    await rm(tempOutputDir, { recursive: true, force: true }).catch(() => {});
  }
}
