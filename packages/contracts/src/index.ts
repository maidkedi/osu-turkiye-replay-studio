import { z } from "zod";

export const OsuGradeSchema = z.enum([
  "SSH",
  "SS",
  "SH",
  "S",
  "A",
  "B",
  "C",
  "D"
]);
export type OsuGrade = z.infer<typeof OsuGradeSchema>;

export const PlaystyleInputSchema = z.enum([
  "keyboard",
  "mouse",
  "tablet",
  "touch"
]);
export type PlaystyleInput = z.infer<typeof PlaystyleInputSchema>;

export const RenderPlayerSchema = z.object({
  userId: z.number().int().nullable(),
  username: z.string().min(1),
  avatarPath: z.string().nullable(),
  countryCode: z.string().min(2).max(2).transform((v) => v.toUpperCase()),
  globalRank: z.number().int().positive().nullable(),
  countryRank: z.number().int().positive().nullable(),
  playstyle: z.array(PlaystyleInputSchema).optional()
});
export type RenderPlayer = z.infer<typeof RenderPlayerSchema>;

export const RenderBeatmapSchema = z.object({
  md5: z.string().min(1),
  beatmapId: z.number().int().nullable(),
  beatmapSetId: z.number().int().nullable(),
  artist: z.string(),
  title: z.string(),
  version: z.string(),
  creator: z.string(),
  backgroundPath: z.string().nullable(),
  starRating: z.number().nonnegative(),
  osuFilePath: z.string().min(1),
  bpm: z.number().nonnegative().optional(),
  cs: z.number().nonnegative().optional(),
  ar: z.number().nonnegative().optional(),
  od: z.number().nonnegative().optional(),
  hp: z.number().nonnegative().optional()
});
export type RenderBeatmap = z.infer<typeof RenderBeatmapSchema>;

export const PpRulesetModeSchema = z.enum(["auto", "stable", "lazer"]);
export type PpRulesetMode = z.infer<typeof PpRulesetModeSchema>;

export const PpRulesetSchema = z.enum(["stable", "lazer"]);
export type PpRuleset = z.infer<typeof PpRulesetSchema>;

export const OsuGameModeSchema = z.number().int().min(0).max(3);
export type OsuGameMode = z.infer<typeof OsuGameModeSchema>;

export const RenderScoreSchema = z.object({
  mods: z.array(z.string()),
  modsBitmask: z.number().int().nonnegative(),
  accuracy: z.number().min(0).max(100),
  pp: z.number().nonnegative(),
  maxCombo: z.number().int().nonnegative(),
  n300: z.number().int().nonnegative(),
  n100: z.number().int().nonnegative(),
  n50: z.number().int().nonnegative(),
  nMiss: z.number().int().nonnegative(),
  grade: OsuGradeSchema,
  totalScore: z.number().int().nonnegative(),
  gameMode: OsuGameModeSchema.default(0).optional(),
  ppEngine: z.string().optional(),
  ruleset: PpRulesetSchema.optional(),
  ppRulesetMode: PpRulesetModeSchema.optional(),
  apiScorePp: z.number().nonnegative().nullable().optional(),
  playedAt: z.string().optional()
});
export type RenderScore = z.infer<typeof RenderScoreSchema>;

export const RenderCustomSchema = z.object({
  message: z.string().default(""),
  skinPath: z.string().nullable().default(null),
  profileOverride: z.string().nullable().default(null)
});
export type RenderCustom = z.infer<typeof RenderCustomSchema>;

export const RenderContextSchema = z.object({
  player: RenderPlayerSchema,
  beatmap: RenderBeatmapSchema,
  score: RenderScoreSchema,
  custom: RenderCustomSchema
});
export type RenderContext = z.infer<typeof RenderContextSchema>;

export const DimensionsSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive()
});
export type Dimensions = z.infer<typeof DimensionsSchema>;

export const PlacementAnchorSchema = z.enum([
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
  "center"
]);
export type PlacementAnchor = z.infer<typeof PlacementAnchorSchema>;

export const TemplatePlacementSchema = z.object({
  anchor: PlacementAnchorSchema.default("top-left"),
  offsetX: z.number().default(0),
  offsetY: z.number().default(0),
  scaleWithVideo: z.boolean().default(true)
});
export type TemplatePlacement = z.infer<typeof TemplatePlacementSchema>;

export const FadeOutModeSchema = z.enum([
  "before_results",
  "before_end",
  "none"
]);
export type FadeOutMode = z.infer<typeof FadeOutModeSchema>;

export const TemplateTimelineSchema = z.object({
  fadeInStart: z.number().nonnegative().default(2.0),
  fadeInDuration: z.number().nonnegative().default(0.45),
  fadeOutMode: FadeOutModeSchema.default("before_results"),
  resultsBeforeEndOffset: z.number().nonnegative().default(1.0),
  fadeOutDuration: z.number().nonnegative().default(0.45)
});
export type TemplateTimeline = z.infer<typeof TemplateTimelineSchema>;

export const LayerShadowSchema = z.object({
  color: z.string().default("rgba(0, 0, 0, 0.55)"),
  blur: z.number().nonnegative().default(8),
  offsetX: z.number().default(0),
  offsetY: z.number().default(4)
});
export type LayerShadow = z.infer<typeof LayerShadowSchema>;

export const LayerStrokeSchema = z.object({
  color: z.string().default("#000000"),
  width: z.number().nonnegative().default(2)
});
export type LayerStroke = z.infer<typeof LayerStrokeSchema>;

export const TextBoxBackgroundSchema = z.object({
  color: z.string(),
  gradientEndColor: z.string().optional(),
  gradientAngleDeg: z.number().default(135),
  borderColor: z.string().optional(),
  borderWidth: z.number().nonnegative().default(0),
  borderRadius: z.number().nonnegative().default(8),
  paddingX: z.number().nonnegative().default(12),
  paddingY: z.number().nonnegative().default(6)
});
export type TextBoxBackground = z.infer<typeof TextBoxBackgroundSchema>;

export const BaseLayerSchema = z.object({
  id: z.string().min(1),
  zIndex: z.number().int(),
  visible: z.boolean().default(true),
  showWhen: z.enum(["always", "fc", "has_miss"]).optional(),
  opacity: z.number().min(0).max(1).default(1),
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
  skewX: z.number().default(0),
  rotation: z.number().default(0)
});
export type BaseLayer = z.infer<typeof BaseLayerSchema>;

export const StaticPngLayerSchema = BaseLayerSchema.extend({
  type: z.literal("static_png"),
  src: z.string().min(1),
  fit: z.enum(["fill", "contain", "cover"]).default("fill"),
  optional: z.boolean().default(false)
});
export type StaticPngLayer = z.infer<typeof StaticPngLayerSchema>;

export const GradientStopSchema = z.object({
  offset: z.number().min(0).max(1),
  color: z.string()
});

export const BeatmapBgLayerSchema = BaseLayerSchema.extend({
  type: z.literal("beatmap_bg"),
  src: z.string().default("{{beatmap.backgroundPath}}"),
  blurPx: z.number().nonnegative().default(14),
  dim: z.number().min(0).max(1).default(0.45),
  vignette: z.number().min(0).max(1).default(0.45),
  gradient: z
    .object({
      angleDeg: z.number().default(180),
      stops: z.array(GradientStopSchema)
    })
    .optional(),
  fallbackColor: z.string().default("#141622")
});
export type BeatmapBgLayer = z.infer<typeof BeatmapBgLayerSchema>;

export const ImageMaskSchema = z.enum([
  "rect",
  "rounded",
  "circle",
  "parallelogram"
]);
export type ImageMask = z.infer<typeof ImageMaskSchema>;

export const ImageLayerSchema = BaseLayerSchema.extend({
  type: z.literal("image"),
  src: z.string(),
  mask: ImageMaskSchema.default("rect"),
  maskSkewDeg: z.number().min(-60).max(60).optional(),
  borderRadius: z.number().nonnegative().default(0),
  fit: z.enum(["cover", "contain", "fill"]).default("cover"),
  borderColor: z.string().optional(),
  borderWidth: z.number().nonnegative().default(0),
  shadow: LayerShadowSchema.optional(),
  fallbackColor: z.string().default("#232738"),
  fallbackText: z.string().optional()
});
export type ImageLayer = z.infer<typeof ImageLayerSchema>;

export const FlagLayerSchema = BaseLayerSchema.extend({
  type: z.literal("flag"),
  countryCode: z.string().default("{{player.countryCode}}"),
  mask: ImageMaskSchema.default("rounded"),
  maskSkewDeg: z.number().min(-60).max(60).optional(),
  borderRadius: z.number().nonnegative().default(4),
  borderColor: z.string().optional(),
  borderWidth: z.number().nonnegative().default(0),
  shadow: LayerShadowSchema.optional()
});
export type FlagLayer = z.infer<typeof FlagLayerSchema>;

export const TextLayerSchema = BaseLayerSchema.extend({
  type: z.literal("text"),
  text: z.string(),
  fontFamily: z.string().default("Segoe UI, Inter, Arial, sans-serif"),
  fontSize: z.number().positive(),
  minFontSize: z.number().positive().default(10),
  color: z.string().default("#FFFFFF"),
  bold: z.boolean().default(false),
  fontWeight: z.number().int().min(100).max(900).optional(),
  italic: z.boolean().default(false),
  align: z.enum(["left", "center", "right"]).default("left"),
  verticalAlign: z.enum(["top", "middle", "bottom"]).default("middle"),
  maxWidth: z.number().positive().optional(),
  autoShrink: z.boolean().default(true),
  hideIfEmpty: z.boolean().default(false),
  uppercase: z.boolean().default(false),
  decimalSeparator: z.enum([".", ","]).optional(),
  stroke: LayerStrokeSchema.optional(),
  shadow: LayerShadowSchema.optional(),
  background: TextBoxBackgroundSchema.optional(),
  fadeRight: z
    .object({
      startX: z.number().min(0).max(1),
      endX: z.number().min(0).max(1)
    })
    .optional()
});
export type TextLayer = z.infer<typeof TextLayerSchema>;

export const ModStripLayerSchema = BaseLayerSchema.extend({
  type: z.literal("mod_strip"),
  mods: z.union([z.string(), z.array(z.string())]).default("{{score.mods}}"),
  iconWidth: z.number().positive().default(56),
  iconHeight: z.number().positive().default(40),
  gap: z.number().default(-6),
  align: z.enum(["left", "center", "right"]).default("left"),
  hideNoMod: z.boolean().default(true),
  iconDir: z.string().optional(),
  reverseStack: z.boolean().optional(),
  shadow: LayerShadowSchema.optional()
});
export type ModStripLayer = z.infer<typeof ModStripLayerSchema>;

export const GradeIconLayerSchema = BaseLayerSchema.extend({
  type: z.literal("grade_icon"),
  grade: z.string().default("{{score.grade}}"),
  fit: z.enum(["contain", "fill"]).default("contain"),
  iconDir: z.string().optional(),
  shadow: LayerShadowSchema.optional()
});
export type GradeIconLayer = z.infer<typeof GradeIconLayerSchema>;

export const TemplateLayerSchema = z.discriminatedUnion("type", [
  StaticPngLayerSchema,
  BeatmapBgLayerSchema,
  ImageLayerSchema,
  FlagLayerSchema,
  TextLayerSchema,
  ModStripLayerSchema,
  GradeIconLayerSchema
]);
export type TemplateLayer = z.infer<typeof TemplateLayerSchema>;

export const TemplatePurposeSchema = z.enum(["video_overlay", "thumbnail"]);
export type TemplatePurpose = z.infer<typeof TemplatePurposeSchema>;

export const DanserOverridesSchema = z.record(z.string(), z.unknown());
export type DanserOverrides = z.infer<typeof DanserOverridesSchema>;

export const TemplateIdSchema = z
  .string()
  .min(1)
  .regex(
    /^[a-zA-Z0-9._-]+$/,
    "Template id may only contain letters, numbers, '.', '_' or '-'"
  )
  .refine((value) => !value.includes(".."), "Template id cannot contain '..'");

export const TemplateSchema = z.object({
  id: TemplateIdSchema,
  name: z.string().optional(),
  purpose: TemplatePurposeSchema,
  canvas: DimensionsSchema,
  referenceResolution: DimensionsSchema.default({ width: 2560, height: 1440 }),
  placement: TemplatePlacementSchema.default({
    anchor: "top-left",
    offsetX: 0,
    offsetY: 0,
    scaleWithVideo: true
  }),
  timeline: TemplateTimelineSchema.default({
    fadeInStart: 2.0,
    fadeInDuration: 0.45,
    fadeOutMode: "before_results",
    resultsBeforeEndOffset: 1.0,
    fadeOutDuration: 0.45
  }),
  danserOverrides: DanserOverridesSchema.optional(),
  layers: z.array(TemplateLayerSchema)
});
export type Template = z.infer<typeof TemplateSchema>;

export const DanserProfilesSchema = z
  .object({
    solo: DanserOverridesSchema.default({}),
    versus: DanserOverridesSchema.default({}),
    /**
     * 1v1 has one profile per player and layout. `versus` is the horizontal left player (and, in
     * settings from 1.1.0 and older, all of them); the rest follow it until they are saved.
     * In vertical 1v1 the left player is on top and the right player at the bottom.
     */
    versusRight: DanserOverridesSchema.optional(),
    versusVertical: DanserOverridesSchema.optional(),
    versusVerticalRight: DanserOverridesSchema.optional()
  })
  .default({ solo: {}, versus: {} });
export type DanserProfiles = z.infer<typeof DanserProfilesSchema>;

export const PlatformProfileSchema = z.enum([
  "windows_nvenc",
  "linux_x264",
  "auto"
]);
export type PlatformProfile = z.infer<typeof PlatformProfileSchema>;

export const RenderJobRequestSchema = z.object({
  jobId: z.string().min(1),
  replayPath: z.string().min(1),
  skinPath: z.string().nullable().default(null),
  osuFilePath: z.string().nullable().default(null),
  outputDir: z.string().min(1),
  slug: z.string().optional(),
  hudTemplatePath: z.string().optional(),
  thumbnailTemplatePath: z.string().optional(),
  extraOverlays: z.array(z.string()).default([]),
  customMessage: z.string().default(""),
  profileOverride: z.string().nullable().default(null),
  ppRulesetMode: PpRulesetModeSchema.optional(),
  platformProfile: PlatformProfileSchema.default("auto"),
  danserOverrides: DanserOverridesSchema.optional(),
  resolutionOverride: z
    .object({
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      fps: z.number().int().positive().optional()
    })
    .optional()
});
export type RenderJobRequest = z.infer<typeof RenderJobRequestSchema>;

export const RenderJobStageSchema = z.enum([
  "queued",
  "resolving_data",
  "composing_assets",
  "unpacking_skin",
  "danser_pass1",
  "ffmpeg_pass2",
  "completed",
  "cancelled",
  "failed"
]);
export type RenderJobStage = z.infer<typeof RenderJobStageSchema>;

export const RenderJobProgressSchema = z.object({
  jobId: z.string().min(1),
  stage: RenderJobStageSchema,
  percent: z.number().min(0).max(100),
  stagePercent: z.number().min(0).max(100),
  message: z.string(),
  timestamp: z.string()
});
export type RenderJobProgress = z.infer<typeof RenderJobProgressSchema>;

export const OverlayTimingSchema = z.object({
  videoDurationSec: z.number().positive(),
  fadeInStart: z.number().nonnegative(),
  fadeInDuration: z.number().nonnegative(),
  fadeOutStart: z.number().nonnegative(),
  fadeOutDuration: z.number().nonnegative(),
  hudEnd: z.number().nonnegative(),
  resultsOffset: z.number().nonnegative()
});
export type OverlayTiming = z.infer<typeof OverlayTimingSchema>;

export const RenderManifestSchema = z.object({
  jobId: z.string().min(1),
  slug: z.string().min(1),
  createdAt: z.string(),
  durationMs: z.number().nonnegative(),
  videoDurationSec: z.number().positive(),
  encoder: z.enum(["h264_nvenc", "libx264"]),
  resolution: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    fps: z.number().positive()
  }),
  timing: OverlayTimingSchema,
  outputs: z.object({
    finalVideoPath: z.string(),
    hudPngPath: z.string(),
    thumbnailPngPath: z.string(),
    manifestPath: z.string()
  }),
  context: RenderContextSchema
});
export type RenderManifest = z.infer<typeof RenderManifestSchema>;

export const AppSettingsSchema = z.object({
  osuSongsDir: z.string().min(1),
  osuSkinsDir: z.string().min(1),
  osuReplaysDir: z.string().min(1),
  danserBinPath: z.string().min(1),
  ffmpegBinPath: z.string().min(1),
  ffprobeBinPath: z.string().min(1),
  renderConfigPath: z.string().min(1),
  cacheDir: z.string().min(1),
  outputDir: z.string().min(1),
  beatmapMirrors: z
    .array(z.string().url())
    .default([
      "https://osu.direct/api/d",
      "https://beatconnect.io/b",
      "https://catboy.best/d",
      "https://api.nerinyan.moe/d"
    ]),
  preferredEncoder: z
    .enum(["h264_nvenc", "libx264", "auto"])
    .default("auto"),
  osuApi: z
    .object({
      clientId: z.string().nullable().default(null),
      clientSecret: z.string().nullable().default(null)
    })
    .default({ clientId: null, clientSecret: null }),
  figma: z
    .object({
      accessToken: z.string().nullable().optional()
    })
    .optional(),
  ultraSimpleMode: z.boolean().optional(),
  ultraSimpleLastMode: z.enum(["solo", "versus"]).optional(),
  ultraSimpleLastHudBundlePath: z.string().nullable().optional(),
  ultraSimpleLastThumbnailBundlePath: z.string().nullable().optional(),
  danserProfiles: DanserProfilesSchema.optional(),
  pythonBinPath: z.string().optional(),
  pyRenderersDir: z.string().optional()
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;

export const TemplateBundleManifestSchema = z.object({
  format: z.literal("osutpl"),
  schemaVersion: z.number().int().positive().default(1),
  templateId: z.string().min(1),
  name: z.string().min(1),
  purpose: TemplatePurposeSchema,
  author: z.string().default(""),
  version: z.string().default("1.0.0"),
  description: z.string().default(""),
  createdAt: z.string(),
  hasPreview: z.boolean().default(false),
  assets: z.record(z.string(), z.string()).default({})
});
export type TemplateBundleManifest = z.infer<typeof TemplateBundleManifestSchema>;

export const DanserCapabilitiesSchema = z.object({
  binaryPath: z.string(),
  detectedAt: z.string(),
  rawHelp: z.string(),
  supportedFlags: z.array(z.string()),
  hasSettings: z.boolean(),
  hasReplay: z.boolean(),
  hasOut: z.boolean(),
  hasRecord: z.boolean(),
  hasMd5: z.boolean(),
  hasSkip: z.boolean(),
  hasQuickstart: z.boolean()
});
export type DanserCapabilities = z.infer<typeof DanserCapabilitiesSchema>;

export const BootstrapStatusSchema = z.object({
  ok: z.boolean(),
  timestamp: z.string(),
  platform: z.string(),
  ffmpeg: z.object({
    installed: z.boolean(),
    ffmpegPath: z.string(),
    ffprobePath: z.string(),
    version: z.string(),
    nvencSupported: z.boolean(),
    nvencSmokeTestPassed: z.boolean(),
    libx264Supported: z.boolean()
  }),
  danser: z.object({
    installed: z.boolean(),
    binaryPath: z.string(),
    capabilitiesPath: z.string(),
    supportedFlags: z.array(z.string())
  }),
  osuDirs: z.object({
    source: z.enum(["local_install", "workspace_fallback"]),
    songsDir: z.string(),
    skinsDir: z.string(),
    replaysDir: z.string(),
    settingsPath: z.string()
  }),
  placeholderAssets: z.object({
    generated: z.boolean(),
    hudFramePath: z.string(),
    thumbnailFramePath: z.string(),
    modCount: z.number().int().nonnegative(),
    gradeCount: z.number().int().nonnegative(),
    flagCount: z.number().int().nonnegative()
  }),
  pyRenderers: z
    .object({
      installed: z.boolean(),
      pythonPath: z.string(),
      taikoReady: z.boolean(),
      catchReady: z.boolean(),
      maniaReady: z.boolean()
    })
    .optional()
});
export type BootstrapStatus = z.infer<typeof BootstrapStatusSchema>;

export const ParsedReplaySchema = z.object({
  gameMode: z.number().int().min(0).max(3),
  gameVersion: z.number().int(),
  beatmapMd5: z.string(),
  playerName: z.string(),
  replayMd5: z.string(),
  n300: z.number().int().nonnegative(),
  n100: z.number().int().nonnegative(),
  n50: z.number().int().nonnegative(),
  nGeki: z.number().int().nonnegative(),
  nKatu: z.number().int().nonnegative(),
  nMiss: z.number().int().nonnegative(),
  totalScore: z.number().int().nonnegative(),
  maxCombo: z.number().int().nonnegative(),
  perfect: z.boolean(),
  modsBitmask: z.number().int().nonnegative(),
  mods: z.array(z.string()),
  timestamp: z.string(),
  onlineScoreId: z.string(),
  isLazer: z.boolean().default(false)
});
export type ParsedReplay = z.infer<typeof ParsedReplaySchema>;

export const VersusAudioModeSchema = z.enum([
  "left",
  "right",
  "stereo_hitsounds"
]);
export type VersusAudioMode = z.infer<typeof VersusAudioModeSchema>;

export const VersusStatsSourceSchema = z.enum(["left", "right", "nomod"]);
export type VersusStatsSource = z.infer<typeof VersusStatsSourceSchema>;

export const VersusBackgroundPresetSchema = z.enum([
  "osutr_default",
  "osutr_red",
  "osutr_gray",
  "osutr_white",
  "beatmap_bg",
  "custom"
]);
export type VersusBackgroundPreset = z.infer<typeof VersusBackgroundPresetSchema>;

export const VersusBeatmapStatsSchema = z.object({
  starRating: z.number().nonnegative(),
  bpm: z.number().nonnegative(),
  cs: z.number().nonnegative(),
  ar: z.number().nonnegative(),
  od: z.number().nonnegative(),
  hp: z.number().nonnegative(),
  mods: z.array(z.string()).default([])
});
export type VersusBeatmapStats = z.infer<typeof VersusBeatmapStatsSchema>;

export const VersusResolutionSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().int().positive().default(60)
});
export type VersusResolution = z.infer<typeof VersusResolutionSchema>;

export const VersusPlayerEntrySchema = z.object({
  context: RenderContextSchema,
  replayPath: z.string(),
  skinPath: z.string().nullable().default(null),
  playstyle: z.array(PlaystyleInputSchema).default(["keyboard", "mouse"]),
  replayDateText: z.string().default("")
});
export type VersusPlayerEntry = z.infer<typeof VersusPlayerEntrySchema>;

export const VersusRenderContextSchema = z.object({
  left: VersusPlayerEntrySchema,
  right: VersusPlayerEntrySchema,
  statsSource: VersusStatsSourceSchema.default("left"),
  beatmapStats: VersusBeatmapStatsSchema,
  backgroundPreset: VersusBackgroundPresetSchema.default("osutr_default"),
  customBackgroundPath: z.string().nullable().default(null),
  resolution: VersusResolutionSchema.default({ width: 1920, height: 1080, fps: 60 })
});
export type VersusRenderContext = z.infer<typeof VersusRenderContextSchema>;

export const VersusLayoutSchema = z.enum(["landscape_16_9", "shorts_9_16"]);
export type VersusLayout = z.infer<typeof VersusLayoutSchema>;

export type VersusSide = "left" | "right";

export function resolveVersusProfile(
  profiles: DanserProfiles | undefined,
  layout: VersusLayout | undefined,
  side: VersusSide
): Record<string, unknown> {
  const horizontal = (side === "right" ? profiles?.versusRight : undefined) ?? profiles?.versus ?? {};
  if (layout !== "shorts_9_16") return horizontal;
  return (side === "right" ? profiles?.versusVerticalRight : undefined) ?? profiles?.versusVertical ?? horizontal;
}

/** Saves one player's profile and pins the other one, so that it doesn't change along with it. */
export function withVersusProfile(
  profiles: DanserProfiles | undefined,
  layout: VersusLayout | undefined,
  side: VersusSide,
  next: Record<string, unknown>
): DanserProfiles {
  const left = side === "left" ? next : resolveVersusProfile(profiles, layout, "left");
  const right = side === "right" ? next : resolveVersusProfile(profiles, layout, "right");
  const base: DanserProfiles = { solo: {}, versus: {}, ...profiles };
  return layout === "shorts_9_16"
    ? { ...base, versusVertical: left, versusVerticalRight: right }
    : { ...base, versus: left, versusRight: right };
}

/** Both recordings play side by side from zero, so these always come from the left (top) player. */
export const VERSUS_SHARED_SETTINGS = [
  ["Playfield", "LeadInTime"],
  ["Playfield", "LeadInHold"],
  ["Playfield", "FadeOutTime"],
  ["Playfield", "SeizureWarning"],
  ["Gameplay", "AlwaysSkipIntro"],
  ["Gameplay", "ShowResultsScreen"],
  ["Gameplay", "ResultsScreenTime"]
] as const;

/**
 * Default danser settings of each 1v1 player, next to config/Render.json (the solo default).
 * In vertical 1v1 "sol" is the top player and "sag" the bottom one.
 */
export const VERSUS_CONFIG_FILES: Record<VersusLayout, Record<VersusSide, string>> = {
  landscape_16_9: { left: "render 1v1 sol.json", right: "render 1v1 sag.json" },
  shorts_9_16: { left: "render 1v1 sol - shorts.json", right: "render 1v1 sag - shorts.json" }
};

export const VersusRenderJobRequestSchema = z.object({
  jobId: z.string().min(1),
  leftReplayPath: z.string().min(1),
  rightReplayPath: z.string().min(1),
  leftSkinPath: z.string().nullable().default(null),
  rightSkinPath: z.string().nullable().default(null),
  osuFilePath: z.string().nullable().default(null),
  outputDir: z.string().min(1),
  slug: z.string().optional(),
  layout: VersusLayoutSchema.default("landscape_16_9").optional(),
  audioMode: VersusAudioModeSchema.default("left"),
  statsSource: VersusStatsSourceSchema.default("left"),
  backgroundPreset: VersusBackgroundPresetSchema.default("osutr_default"),
  customBackgroundPath: z.string().nullable().default(null),
  resolution: VersusResolutionSchema.default({ width: 1920, height: 1080, fps: 60 }),
  ppRulesetMode: PpRulesetModeSchema.optional(),
  platformProfile: PlatformProfileSchema.default("auto"),
  danserOverrides: DanserOverridesSchema.optional(),
  leftDanserOverrides: DanserOverridesSchema.optional(),
  rightDanserOverrides: DanserOverridesSchema.optional(),
  contextOverride: VersusRenderContextSchema.optional()
});
export type VersusRenderJobRequest = z.infer<typeof VersusRenderJobRequestSchema>;

export const ShortsCutSegmentSchema = z.object({
  id: z.string().min(1),
  sourceIn: z.number().nonnegative(),
  sourceOut: z.number().positive()
});
export type ShortsCutSegment = z.infer<typeof ShortsCutSegmentSchema>;

export const ShortsOutroConfigSchema = z.object({
  enabled: z.boolean().default(true),
  durationSec: z.number().min(0.5).max(8).default(2.5),
  blurSigma: z.number().min(1).max(60).default(24),
  fadeAudioSec: z.number().min(0).max(5).default(0.8),
  line1: z.string().default("Kapışmanın devamı"),
  accentText: z.string().default("YouTube"),
  line2Suffix: z.string().default("kanalımızda!")
});
export type ShortsOutroConfig = z.infer<typeof ShortsOutroConfigSchema>;

export const ShortsExportRequestSchema = z.object({
  inputVideoPath: z.string().min(1),
  outputVideoPath: z.string().min(1),
  segments: z.array(ShortsCutSegmentSchema).min(1),
  outro: ShortsOutroConfigSchema.default({
    enabled: true,
    durationSec: 2.5,
    blurSigma: 24,
    fadeAudioSec: 0.8,
    line1: "Kapışmanın devamı",
    accentText: "YouTube",
    line2Suffix: "kanalımızda!"
  }),
  preferredEncoder: z.enum(["auto", "h264_nvenc", "libx264"]).default("auto")
});
export type ShortsExportRequest = z.infer<typeof ShortsExportRequestSchema>;

export const ShortsExportResultSchema = z.object({
  outputVideoPath: z.string(),
  durationSec: z.number().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  bytes: z.number().int().nonnegative(),
  encoder: z.string()
});
export type ShortsExportResult = z.infer<typeof ShortsExportResultSchema>;
