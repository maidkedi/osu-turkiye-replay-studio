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

// ── Oyuncu kartı (intro) ──────────────────────────────────────────────
// Kartın gösterdiği profil verisi. osu! API v2'nin /users/{id}/{mode} cevabından çıkarılır
// (uygulama bu isteği zaten atıyor; kart için ek istek yok). Kart API'yi tanımaz: başka bir
// mod veya veri kaynağı geldiğinde sadece bu yapıyı dolduran çevirici değişir.
export const PlayerCardRulesetSchema = z.enum(["osu", "taiko", "fruits", "mania"]);
export type PlayerCardRuleset = z.infer<typeof PlayerCardRulesetSchema>;

export const PlayerCardBadgeSchema = z.object({
  description: z.string(),
  // Önbelleğe indirilmiş rozet resmi; indirilemediyse null (kart gri kutu çizer).
  imagePath: z.string().nullable()
});
export type PlayerCardBadge = z.infer<typeof PlayerCardBadgeSchema>;

export const PlayerCardMonthSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  count: z.number().int().nonnegative()
});
export type PlayerCardMonth = z.infer<typeof PlayerCardMonthSchema>;

export const PlayerCardDataSchema = z.object({
  ruleset: PlayerCardRulesetSchema.default("osu"),
  pp: z.number().nonnegative(),
  playTimeHours: z.number().nonnegative(),
  playCount: z.number().int().nonnegative(),
  badges: z.array(PlayerCardBadgeSchema).default([]),
  // Boş aylar 0 ile doldurulmuş, eskiden yeniye sıralı.
  monthlyPlaycounts: z.array(PlayerCardMonthSchema).default([])
});
export type PlayerCardData = z.infer<typeof PlayerCardDataSchema>;

export const RenderPlayerSchema = z.object({
  userId: z.number().int().nullable(),
  username: z.string().min(1),
  avatarPath: z.string().nullable(),
  countryCode: z.string().min(2).max(2).transform((v) => v.toUpperCase()),
  globalRank: z.number().int().positive().nullable(),
  countryRank: z.number().int().positive().nullable(),
  playstyle: z.array(PlaystyleInputSchema).optional(),
  // Sadece osu! API bilgisi girilmişse dolar. Yoksa kart çizilemez (render uyarı verip kartsız devam eder).
  card: PlayerCardDataSchema.optional()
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
  shadow: LayerShadowSchema.optional()
});
export type ModStripLayer = z.infer<typeof ModStripLayerSchema>;

export const GradeIconLayerSchema = BaseLayerSchema.extend({
  type: z.literal("grade_icon"),
  grade: z.string().default("{{score.grade}}"),
  fit: z.enum(["contain", "fill"]).default("contain"),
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

export const TemplateSchema = z.object({
  id: z.string().min(1),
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
  layers: z.array(TemplateLayerSchema)
});
export type Template = z.infer<typeof TemplateSchema>;

export const DanserOverridesSchema = z.record(z.string(), z.unknown());
export type DanserOverrides = z.infer<typeof DanserOverridesSchema>;

export const DanserProfilesSchema = z
  .object({
    solo: DanserOverridesSchema.default({}),
    versus: DanserOverridesSchema.default({})
  })
  .default({ solo: {}, versus: {} });
export type DanserProfiles = z.infer<typeof DanserProfilesSchema>;

export const PlatformProfileSchema = z.enum([
  "windows_nvenc",
  "linux_x264",
  "auto"
]);
export type PlatformProfile = z.infer<typeof PlatformProfileSchema>;

// Kartın videoda çıktığı an: videonun başı ya da ilk nota (± saniye).
export const PlayerCardStartSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("video_start") }),
  z.object({ mode: z.literal("first_note"), offsetSec: z.number().min(-10).max(30).default(0) })
]);
export type PlayerCardStart = z.infer<typeof PlayerCardStartSchema>;

export const PLAYER_CARD_MIN_SEC = 3;
export const PLAYER_CARD_MAX_SEC = 15;

export const PlayerCardOptionsSchema = z.object({
  enabled: z.boolean().default(false),
  durationSec: z.number().min(PLAYER_CARD_MIN_SEC).max(PLAYER_CARD_MAX_SEC).default(5),
  start: PlayerCardStartSchema.default({ mode: "video_start" }),
  // danser'ın notaları bekletme süresi (Playfield.LeadInHold). null = otomatik:
  // kart videonun başındaysa kart süresi (kart ekrandayken nota gelmez), değilse 0.
  danserHoldSec: z.number().min(0).max(30).nullable().default(null),
  // Videoyu ilk notadan bu kadar saniye sonra bitir (kısa paylaşım). null = harita sonuna kadar.
  cutAfterFirstNoteSec: z.number().min(1).max(3600).nullable().default(null),
  // Süper örnekleme: kart 2 kat büyük çizilip küçültülür (daha pürüzsüz, ~4 kat yavaş).
  supersample: z.union([z.literal(1), z.literal(2)]).default(2)
});
export type PlayerCardOptions = z.infer<typeof PlayerCardOptionsSchema>;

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
    .optional(),
  playerCard: PlayerCardOptionsSchema.optional()
});
export type RenderJobRequest = z.infer<typeof RenderJobRequestSchema>;

export const RenderJobStageSchema = z.enum([
  "queued",
  "resolving_data",
  "composing_assets",
  "unpacking_skin",
  "danser_pass1",
  "card_intro",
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
    manifestPath: z.string(),
    cardIntroPath: z.string().optional(),
    cardCoverPngPath: z.string().optional()
  }),
  // Kart açıksa ölçülen/hesaplanan zamanlar (final videonun zamanıyla, saniye).
  playerCard: z
    .object({
      rendered: z.boolean(),
      trimStartSec: z.number().nonnegative(),
      cardStartSec: z.number().nonnegative().nullable(),
      cardDurationSec: z.number().nonnegative(),
      danserHoldSec: z.number().nonnegative(),
      firstNoteSec: z.number().nullable(),
      firstNoteSimilarity: z.number().nullable(),
      cutAtSec: z.number().positive().nullable(),
      warnings: z.array(z.string())
    })
    .optional(),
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
  // Kartı çizen görünmez tarayıcı (chrome-headless-shell). Yoksa bin/chrome içinde aranır.
  chromeBinPath: z.string().optional(),
  playerCardDefaults: PlayerCardOptionsSchema.optional()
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
  // Oyuncu kartını çizen chrome-headless-shell (eski durum dosyalarında yok).
  chrome: z
    .object({
      installed: z.boolean(),
      binaryPath: z.string(),
      version: z.string()
    })
    .optional(),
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
  })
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

export const VersusRenderJobRequestSchema = z.object({
  jobId: z.string().min(1),
  leftReplayPath: z.string().min(1),
  rightReplayPath: z.string().min(1),
  leftSkinPath: z.string().nullable().default(null),
  rightSkinPath: z.string().nullable().default(null),
  osuFilePath: z.string().nullable().default(null),
  outputDir: z.string().min(1),
  slug: z.string().optional(),
  audioMode: VersusAudioModeSchema.default("left"),
  statsSource: VersusStatsSourceSchema.default("left"),
  backgroundPreset: VersusBackgroundPresetSchema.default("osutr_default"),
  customBackgroundPath: z.string().nullable().default(null),
  resolution: VersusResolutionSchema.default({ width: 1920, height: 1080, fps: 60 }),
  ppRulesetMode: PpRulesetModeSchema.optional(),
  platformProfile: PlatformProfileSchema.default("auto"),
  danserOverrides: DanserOverridesSchema.optional(),
  contextOverride: VersusRenderContextSchema.optional()
});
export type VersusRenderJobRequest = z.infer<typeof VersusRenderJobRequestSchema>;
