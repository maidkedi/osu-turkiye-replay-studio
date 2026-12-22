import { readFile } from "node:fs/promises";

import {
  RenderContextSchema,
  type AppSettings,
  type PpRulesetMode,
  type RenderContext,
  type RenderPlayer
} from "@osu-render/contracts";

import {
  calculateAccuracyForMode,
  calculateGradeForMode
} from "./mods-and-grade.js";
import { parseOsrFile, resolveReplayRuleset } from "./osr-parser.js";
import {
  calculatePpAndStars,
  computeModdedBeatmapStats,
  parseOsuContent
} from "./osu-parser.js";
import { lookupBeatmapSetIdByMd5, resolveOfficialScorePp, resolvePlayerProfile } from "./osu-api-client.js";
import { downloadBeatmapByMd5FromMirror, findBeatmapByMd5Local } from "./beatmap-locator.js";
import { ROSU_PP_ENGINE_ID } from "./rosu-pp-202607.js";

export * from "./mods-and-grade.js";
export * from "./osr-parser.js";
export * from "./osu-parser.js";
export * from "./osu-db-reader.js";
export * from "./rosu-pp-202607.js";
export * from "./osu-api-client.js";
export * from "./beatmap-locator.js";

export type ResolveReplayStage =
  | "parsing_osr"
  | "scanning_local"
  | "downloading_mirror"
  | "fetching_api"
  | "calculating_pp";

export interface BuildRenderContextOptions {
  replayPath: string;
  settings: Pick<
    AppSettings,
    "osuSongsDir" | "cacheDir" | "beatmapMirrors" | "osuApi"
  >;
  osuFilePath?: string | null;
  skinPath?: string | null;
  customMessage?: string;
  profileOverride?: string | null;
  ppRulesetMode?: PpRulesetMode;
  playerFallback?: Partial<RenderPlayer>;
  beatmapSetIdHint?: number | null;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
  indexFilePath?: string;
  metadataTimeoutMs?: number;
  downloadTimeoutMs?: number;
  apiTimeoutMs?: number;
  allowMissingBeatmap?: boolean;
  onProgress?: (stage: ResolveReplayStage, message: string) => void;
  onWarning?: (warning: string) => void;
}

export interface BuildRenderContextMetaResult {
  context: RenderContext;
  beatmapFound: boolean;
  resolvedOsuPath: string | null;
  warnings: string[];
}

function firstNonEmptyString(...values: readonly (string | null | undefined)[]): string {
  for (const value of values) {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }

  return "";
}

export async function buildRenderContextWithMeta(
  options: BuildRenderContextOptions
): Promise<BuildRenderContextMetaResult> {
  if (typeof options.replayPath !== "string" || options.replayPath.trim().length === 0) {
    throw new Error("buildRenderContext requires a non-empty replayPath.");
  }

  const warnings: string[] = [];
  const pushWarning = (message: string): void => {
    // Aynı API sorunu birden çok istekte (profil, skor pp, beatmap) tekrar raporlanabilir.
    if (warnings.includes(message)) return;
    warnings.push(message);
    options.onWarning?.(message);
  };

  options.onProgress?.("parsing_osr", ".osr ayrıştırılıyor...");
  const replay = await parseOsrFile(options.replayPath);

  const explicitOsuPath = firstNonEmptyString(options.osuFilePath);
  let resolvedOsuPath: string | null = explicitOsuPath.length > 0 ? explicitOsuPath : null;
  let beatmapFound = resolvedOsuPath !== null;

  const apiOptions = {
    clientId: options.settings.osuApi?.clientId ?? null,
    clientSecret: options.settings.osuApi?.clientSecret ?? null,
    cacheDir: options.settings.cacheDir,
    fetchFn: options.fetchFn,
    signal: options.signal,
    timeoutMs: options.apiTimeoutMs ?? options.metadataTimeoutMs,
    onWarning: pushWarning
  };

  const profileKey =
    firstNonEmptyString(options.profileOverride) ||
    replay.playerName.trim() ||
    "Player";

  // Started before the beatmap search, so a slow map download cannot use up the profile's time.
  const playerPromise = resolvePlayerProfile(profileKey, {
    ...apiOptions,
    gameMode: replay.gameMode,
    fallback: options.playerFallback ?? {}
  });
  // Awaited below; this only avoids an unhandled rejection if the beatmap search throws first.
  playerPromise.catch(() => {});

  if (resolvedOsuPath === null) {
    const onStage = (stage: "osu_db" | "songs_scan" | "mirror_lookup" | "mirror_download", message: string): void => {
      if (stage === "osu_db" || stage === "songs_scan") {
        options.onProgress?.("scanning_local", message);
      } else {
        options.onProgress?.("downloading_mirror", message);
      }
    };

    let located = await findBeatmapByMd5Local(replay.beatmapMd5, {
      osuSongsDir: options.settings.osuSongsDir,
      cacheDir: options.settings.cacheDir,
      indexFilePath: options.indexFilePath,
      signal: options.signal,
      onStage,
      onWarning: pushWarning
    });

    if (located === null && ((options.settings.beatmapMirrors ?? []).length > 0 || options.beatmapSetIdHint)) {
      const setIdHint =
        options.beatmapSetIdHint ??
        (await lookupBeatmapSetIdByMd5(replay.beatmapMd5, apiOptions));

      located = await downloadBeatmapByMd5FromMirror(replay.beatmapMd5, {
        osuSongsDir: options.settings.osuSongsDir,
        cacheDir: options.settings.cacheDir,
        indexFilePath: options.indexFilePath,
        mirrors: options.settings.beatmapMirrors,
        beatmapSetIdHint: setIdHint,
        fetchFn: options.fetchFn,
        signal: options.signal,
        metadataTimeoutMs: options.metadataTimeoutMs,
        downloadTimeoutMs: options.downloadTimeoutMs,
        onStage,
        onWarning: pushWarning
      });
    }

    if (located === null || located.trim().length === 0) {
      if (!options.allowMissingBeatmap) {
        throw new Error(
          `Could not resolve the .osu beatmap for replay "${options.replayPath}" (beatmap md5 ${replay.beatmapMd5}). ` +
            `Provide "osuFilePath" explicitly, or place the beatmap inside "${options.settings.osuSongsDir}" ` +
            `or configure reachable beatmapMirrors.`
        );
      }
      beatmapFound = false;
      pushWarning(
        `Beatmap (MD5: ${replay.beatmapMd5}) yerel Songs/osu!.db veya mirror üzerinden bulunamadı. `.concat(
          `Skor verileri aktarıldı; PP/SR ve arka plan için .osz dosyasını elle bırakabilirsiniz.`
        )
      );
    } else {
      resolvedOsuPath = located;
      beatmapFound = true;
    }
  }

  const ppRulesetMode: PpRulesetMode = options.ppRulesetMode ?? "auto";
  const resolvedRuleset = resolveReplayRuleset(replay, ppRulesetMode);

  let osuMetadata = {
    md5: replay.beatmapMd5,
    beatmapId: null as number | null,
    beatmapSetId: null as number | null,
    artist: "Beatmap bulunamadı",
    title: replay.beatmapMd5.slice(0, 8) || "Bilinmeyen Harita",
    version: "Bilinmiyor",
    creator: "",
    backgroundPath: null as string | null,
    bpm: 0,
    cs: 4,
    ar: 5,
    od: 5,
    hp: 5
  };
  let starRating = 0;
  let pp = 0;
  let ppEngine: string = ROSU_PP_ENGINE_ID;
  let moddedStats = { bpm: 0, cs: 4, ar: 5, od: 5, hp: 5 };

  if (beatmapFound && resolvedOsuPath !== null) {
    let osuBuffer: Buffer;
    try {
      osuBuffer = await readFile(resolvedOsuPath);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Failed to read beatmap file "${resolvedOsuPath}" for replay "${options.replayPath}": ${reason}`
      );
    }

    osuMetadata = await parseOsuContent(osuBuffer, resolvedOsuPath);

    options.onProgress?.("calculating_pp", "PP & SR hesaplanıyor...");
    const performance = calculatePpAndStars({
      osuContent: osuBuffer,
      mode: replay.gameMode,
      modsBitmask: replay.modsBitmask,
      maxCombo: replay.maxCombo,
      n300: replay.n300,
      n100: replay.n100,
      n50: replay.n50,
      nMiss: replay.nMiss,
      nGeki: replay.nGeki,
      nKatu: replay.nKatu,
      legacyTotalScore:
        !resolvedRuleset.isLazer && replay.totalScore > 0 ? replay.totalScore : undefined,
      lazer: resolvedRuleset.isLazer
    });
    starRating = performance.starRating;
    pp = performance.pp;
    ppEngine = performance.engine;
    moddedStats = computeModdedBeatmapStats(
      {
        bpm: osuMetadata.bpm,
        cs: osuMetadata.cs,
        ar: osuMetadata.ar,
        od: osuMetadata.od,
        hp: osuMetadata.hp
      },
      replay.modsBitmask,
      { ar: performance.ar, od: performance.od }
    );
  }

  const accuracy = calculateAccuracyForMode(replay.gameMode, {
    n300: replay.n300,
    n100: replay.n100,
    n50: replay.n50,
    nMiss: replay.nMiss,
    nGeki: replay.nGeki,
    nKatu: replay.nKatu
  });

  const grade = calculateGradeForMode(replay.gameMode, {
    n300: replay.n300,
    n100: replay.n100,
    n50: replay.n50,
    nMiss: replay.nMiss,
    nGeki: replay.nGeki,
    nKatu: replay.nKatu,
    mods: replay.mods
  });

  options.onProgress?.("fetching_api", "osu! API profili çekiliyor...");
  const [player, apiScorePp] = await Promise.all([
    playerPromise,
    resolveOfficialScorePp(replay.onlineScoreId, apiOptions)
  ]);
  if (options.signal?.aborted && player.userId === null) {
    // Cut off before the profile arrived: fail instead of returning a player without avatar and rank.
    throw new Error("Replay çözümleme profil alınamadan kesildi.");
  }

  const context = RenderContextSchema.parse({
    player,
    beatmap: {
      md5: osuMetadata.md5,
      beatmapId: osuMetadata.beatmapId,
      beatmapSetId: osuMetadata.beatmapSetId,
      artist: osuMetadata.artist,
      title: osuMetadata.title,
      version: osuMetadata.version,
      creator: osuMetadata.creator,
      backgroundPath: osuMetadata.backgroundPath,
      starRating,
      osuFilePath: resolvedOsuPath ?? "missing.osu",
      bpm: moddedStats.bpm,
      cs: moddedStats.cs,
      ar: moddedStats.ar,
      od: moddedStats.od,
      hp: moddedStats.hp
    },
    score: {
      mods: replay.mods,
      modsBitmask: replay.modsBitmask,
      accuracy,
      pp,
      maxCombo: replay.maxCombo,
      n300: replay.n300,
      n100: replay.n100,
      n50: replay.n50,
      nMiss: replay.nMiss,
      grade,
      totalScore: replay.totalScore,
      gameMode: replay.gameMode,
      ppEngine,
      ruleset: resolvedRuleset.ruleset,
      ppRulesetMode,
      apiScorePp,
      playedAt: replay.timestamp
    },
    custom: {
      message: options.customMessage ?? "",
      skinPath: options.skinPath ?? null,
      profileOverride: options.profileOverride ?? null
    }
  });

  return {
    context,
    beatmapFound,
    resolvedOsuPath,
    warnings
  };
}

export async function buildRenderContext(
  options: BuildRenderContextOptions
): Promise<RenderContext> {
  const result = await buildRenderContextWithMeta({
    ...options,
    allowMissingBeatmap: false
  });
  return result.context;
}

export default buildRenderContext;
