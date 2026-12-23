import type {
  AppSettings,
  BootstrapStatus,
  PlatformProfile,
  PpRulesetMode,
  RenderContext,
  RenderJobStage,
  RenderManifest,
  Template,
  TemplateBundleManifest,
  TemplateLayer,
  TemplatePurpose,
  VersusAudioMode,
  VersusBackgroundPreset,
  VersusLayout,
  VersusRenderContext,
  VersusResolution,
  VersusStatsSource,
  ShortsExportRequest,
  ShortsExportResult
} from "@osu-render/contracts";

export interface TimingOverrides {
  fadeInStart: number;
  resultsBeforeEndOffset: number;
  fadeInDuration: number;
  fadeOutDuration: number;
  showResultsScreen: boolean;
}

export interface TemplateSummary {
  id: string;
  name: string;
  purpose: TemplatePurpose;
  filePath: string;
  canvas: { width: number; height: number };
  layerCount: number;
  builtIn: boolean;
}

export interface ComposerPreviewRequest {
  template: Template;
  context: RenderContext;
  videoResolution?: { width: number; height: number };
  format?: "png" | "webp";
}

export interface ComposerPreviewResult {
  dataUrl: string;
  width: number;
  height: number;
  hasAlpha: boolean;
  renderTimeMs: number;
}

export interface ComposerExportRequest {
  template: Template;
  context: RenderContext;
  outputPath?: string;
  format?: "png" | "webp" | "jpeg";
  videoResolution?: { width: number; height: number };
}

export interface ComposerExportResult {
  filePath: string;
  width: number;
  height: number;
  bytes: number;
}

export interface ResolveReplayRequest {
  requestId?: string;
  replayPath: string;
  oszPath?: string | null;
  osuFilePath?: string | null;
  skinPath?: string | null;
  customMessage?: string;
  profileOverride?: string | null;
  ppRulesetMode?: PpRulesetMode;
}

export interface ResolveReplayProgressEvent {
  requestId: string;
  stage: string;
  message: string;
}

export interface ResolveReplayResult {
  context: RenderContext;
  extractedOsuPath: string | null;
  beatmapFound?: boolean;
  warnings: string[];
}

/** Browser login to osu!, used for country leaderboards. */
export interface OsuLoginStatus {
  hasApiDetails: boolean;
  /** Must be listed as a callback URL on the user's osu! API app. */
  callbackUrl: string;
  user: { username: string; countryCode: string; isSupporter: boolean } | null;
}

export interface ResolveProfileRequest {
  query: string;
  /** Mode the ranks are for (0 osu!, 1 taiko, 2 catch, 3 mania); osu! when left out. */
  gameMode?: number;
}

export type AssetCategory = "mods" | "grades" | "fonts" | "frames";

export interface AssetItem {
  name: string;
  stem: string;
  category: AssetCategory;
  filePath: string;
  assetUrl: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface EnqueueJobPayload {
  replayPath: string;
  oszPath?: string | null;
  osuFilePath?: string | null;
  skinPath?: string | null;
  customMessage: string;
  profileOverride?: string | null;
  ppRulesetMode?: PpRulesetMode;
  contextOverride: RenderContext;
  hudTemplateId: string;
  thumbnailTemplateId: string;
  timing: TimingOverrides;
  platformProfile?: PlatformProfile;
  danserOverrides?: Record<string, unknown>;
  outputDir?: string;
  slug?: string;
}

export interface VersusPreviewRequest {
  kind: "overlay" | "thumbnail";
  context: VersusRenderContext;
  layout?: VersusLayout;
  format?: "png" | "webp";
}

export interface VersusExportThumbnailRequest {
  context: VersusRenderContext;
  outputPath?: string;
}

export interface EnqueueVersusJobPayload {
  leftReplayPath: string;
  rightReplayPath: string;
  leftSkinPath?: string | null;
  rightSkinPath?: string | null;
  osuFilePath?: string | null;
  layout?: VersusLayout;
  audioMode: VersusAudioMode;
  statsSource: VersusStatsSource;
  backgroundPreset: VersusBackgroundPreset;
  customBackgroundPath?: string | null;
  resolution: VersusResolution;
  ppRulesetMode?: PpRulesetMode;
  platformProfile?: PlatformProfile;
  danserOverrides?: Record<string, unknown>;
  leftDanserOverrides?: Record<string, unknown>;
  rightDanserOverrides?: Record<string, unknown>;
  outputDir?: string;
  slug?: string;
  contextOverride: VersusRenderContext;
}

export interface JobLogEntry {
  jobId: string;
  timestamp: string;
  level: "info" | "warn" | "error";
  stage: RenderJobStage;
  text: string;
}

export interface JobRecord {
  jobId: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  status: RenderJobStage;
  percent: number;
  stagePercent: number;
  message: string;
  replayPath: string;
  skinPath: string | null;
  customMessage: string;
  playerName: string;
  beatmapTitle: string;
  outputDir: string;
  manifest: RenderManifest | null;
  error: string | null;
  logs: JobLogEntry[];
  mode?: "solo" | "versus";
}

export interface DialogFileFilter {
  name: string;
  extensions: string[];
}

export interface TemplateBundleExportRequest {
  template: Template;
  context?: RenderContext;
  author?: string;
  version?: string;
  description?: string;
}

export interface TemplateBundleExportResult {
  filePath: string;
  bytes: number;
  assetCount: number;
  manifest: TemplateBundleManifest;
}

export interface TemplateBundleInspectResult {
  bundlePath: string;
  manifest: TemplateBundleManifest;
  template: Template;
  previewDataUrl: string | null;
  conflict: boolean;
  isBuiltInConflict: boolean;
  suggestedId: string;
}

export interface TemplateBundleImportRequest {
  bundlePath: string;
  conflictMode?: "clone" | "overwrite";
  targetId?: string;
}

export interface TemplateBundleImportResult {
  template: Template;
  manifest: TemplateBundleManifest;
  filePath: string;
  importedAssets: number;
  clonedFromConflict: boolean;
}

export type StudioDesignImportResult =
  | {
      status: "imported";
      kind: "svg" | "raster" | "pdf" | "cdr" | "fig";
      layers: TemplateLayer[];
      suggestedCanvas?: { width: number; height: number };
      mappedSlots: number;
      warnings: string[];
    }
  | {
      status: "needs_conversion";
      format: "cdr" | "fig" | "pdf";
      title: string;
      message: string;
      steps: string[];
      embeddedPreview?: {
        extension: ".png" | ".svg";
        dataUrl: string;
        filePath: string;
      } | null;
    };

export interface StudioFigmaImportRequest {
  url: string;
  accessToken?: string;
  purpose: TemplatePurpose;
}

export interface StudioFigmaImportResult {
  template: Template;
  mappedSlots: number;
  exportedSvgs: number;
  warnings: string[];
}

export interface ShortsProbeResult {
  filePath: string;
  mediaUrl: string;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  bytes: number;
}

export interface ShortsExportProgressEvent {
  percent: number;
  message: string;
}

export type DependencyId = "ffmpeg" | "danser" | "py-renderers";

export interface DependencyComponentStatus {
  id: DependencyId;
  label: string;
  description: string;
  required: boolean;
  installed: boolean;
  availableForPlatform: boolean;
  installedVersion: string | null;
  targetVersion: string;
  sizeBytes: number;
  installPath: string;
  source: "user_bin" | "bundled" | "missing";
}

export interface DependenciesStatus {
  ready: boolean;
  platformKey: string;
  binRoot: string;
  components: DependencyComponentStatus[];
}

export interface DependencyProgressEvent {
  componentId: DependencyId;
  phase: "downloading" | "verifying" | "extracting" | "done" | "error";
  bytesDownloaded: number;
  totalBytes: number;
  speedBps: number;
  percent: number;
  message: string;
}

export type UpdaterPhase =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "downloaded"
  | "up-to-date"
  | "portable-available"
  | "error";

export interface UpdaterStatus {
  phase: UpdaterPhase;
  currentVersion: string;
  latestVersion: string | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  percent: number;
  bytesPerSecond: number;
  transferred: number;
  total: number;
  error: string | null;
  supportsAutoInstall: boolean;
}

export interface OsuStudioApi {
  getPathForFile: (file: File) => string;
  bootstrap: {
    getStatus(): Promise<BootstrapStatus | null>;
    runVerify(): Promise<BootstrapStatus>;
    testNvenc(): Promise<{ ok: boolean; message: string; encoder: string }>;
  };
  osu: {
    resolveReplay(req: ResolveReplayRequest): Promise<ResolveReplayResult>;
    cancelResolve(requestId: string): Promise<{ ok: boolean }>;
    onResolveProgress(listener: (event: ResolveReplayProgressEvent) => void): () => void;
    resolveProfile(
      req: ResolveProfileRequest
    ): Promise<{ player: RenderContext["player"]; warnings: string[] }>;
    listSkins(): Promise<string[]>;
    loginStatus(): Promise<OsuLoginStatus>;
    /** Opens osu! in the browser and resolves once the user has logged in there. */
    login(): Promise<OsuLoginStatus>;
    cancelLogin(): Promise<void>;
    logout(): Promise<OsuLoginStatus>;
  };
  composer: {
    renderPreview(req: ComposerPreviewRequest): Promise<ComposerPreviewResult>;
    exportImage(req: ComposerExportRequest): Promise<ComposerExportResult>;
    renderVersusPreview(req: VersusPreviewRequest): Promise<ComposerPreviewResult>;
    exportVersusThumbnail(req: VersusExportThumbnailRequest): Promise<ComposerExportResult | null>;
  };
  templates: {
    list(): Promise<TemplateSummary[]>;
    get(id: string): Promise<Template>;
    save(template: Template): Promise<TemplateSummary>;
    duplicate(id: string, newId: string, newName: string): Promise<TemplateSummary>;
    delete(id: string): Promise<{ ok: boolean }>;
    importJson(filePath?: string): Promise<Template | null>;
    exportJson(template: Template): Promise<{ filePath: string } | null>;
    exportBundle(req: TemplateBundleExportRequest): Promise<TemplateBundleExportResult | null>;
    inspectBundle(bundlePath?: string): Promise<TemplateBundleInspectResult | null>;
    importBundle(req: TemplateBundleImportRequest): Promise<TemplateBundleImportResult>;
  };
  studio: {
    importDesignFile(options?: {
      filePath?: string;
      baseZIndex?: number;
      existingLayerIds?: readonly string[];
      flattenSvg?: boolean;
    }): Promise<StudioDesignImportResult | null>;
    importEmbeddedPreview(options: {
      sourceFilePath: string;
      zIndex: number;
      existingLayerIds?: readonly string[];
    }): Promise<TemplateLayer>;
    importFigmaUrl(req: StudioFigmaImportRequest): Promise<StudioFigmaImportResult>;
  };
  assets: {
    list(category: AssetCategory): Promise<AssetItem[]>;
    importFile(category: AssetCategory, sourcePath?: string, targetName?: string): Promise<AssetItem | null>;
    deleteFile(category: AssetCategory, name: string): Promise<{ ok: boolean }>;
    importCustomPng(sourcePath?: string): Promise<{ relativePath: string; filePath: string; assetUrl: string } | null>;
    /** Opens a file picker when no sourcePath is given; resolves to null if it is cancelled. */
    importAvatar(sourcePath?: string): Promise<string | null>;
    getPreviewUrl(filePath: string): Promise<string | null>;
  };
  jobs: {
    list(): Promise<JobRecord[]>;
    enqueue(payload: EnqueueJobPayload): Promise<JobRecord>;
    enqueueVersus(payload: EnqueueVersusJobPayload): Promise<JobRecord>;
    cancel(jobId: string): Promise<{ ok: boolean }>;
    clearFinished(): Promise<{ ok: boolean }>;
    openOutputDir(dirPath?: string): Promise<{ ok: boolean }>;
    onUpdate(listener: (job: JobRecord) => void): () => void;
    onLog(listener: (entry: JobLogEntry) => void): () => void;
  };
  settings: {
    get(): Promise<AppSettings>;
    save(settings: AppSettings): Promise<AppSettings>;
  };
  shorts: {
    probeVideo(filePath: string): Promise<ShortsProbeResult>;
    exportCut(req: ShortsExportRequest): Promise<ShortsExportResult>;
    onExportProgress(listener: (event: ShortsExportProgressEvent) => void): () => void;
  };
  dialog: {
    openFile(options: { title?: string; filters?: DialogFileFilter[]; defaultPath?: string }): Promise<string | null>;
    openDirectory(options?: { title?: string; defaultPath?: string }): Promise<string | null>;
    saveFile(options: { title?: string; defaultPath?: string; filters?: DialogFileFilter[] }): Promise<string | null>;
  };
  deps: {
    status(): Promise<DependenciesStatus>;
    install(componentIds: DependencyId[]): Promise<DependenciesStatus>;
    cancel(): Promise<{ ok: boolean }>;
    onProgress(listener: (event: DependencyProgressEvent) => void): () => void;
  };
  updater: {
    getStatus(): Promise<UpdaterStatus>;
    check(): Promise<UpdaterStatus>;
    download(): Promise<UpdaterStatus>;
    installNow(): Promise<{ ok: boolean; message?: string }>;
    onStateChange(listener: (status: UpdaterStatus) => void): () => void;
  };
}

declare global {
  interface Window {
    osuStudio: OsuStudioApi;
  }
}
