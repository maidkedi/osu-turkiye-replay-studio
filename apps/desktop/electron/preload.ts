import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";
import type {
  AssetCategory,
  ComposerExportRequest,
  ComposerPreviewRequest,
  DependencyId,
  DependencyProgressEvent,
  DialogFileFilter,
  EnqueueJobPayload,
  EnqueueVersusJobPayload,
  JobLogEntry,
  JobRecord,
  OsuStudioApi,
  ResolveProfileRequest,
  ResolveReplayProgressEvent,
  ResolveReplayRequest,
  StudioFigmaImportRequest,
  TemplateBundleExportRequest,
  TemplateBundleImportRequest,
  UpdaterStatus,
  VersusExportThumbnailRequest,
  VersusPreviewRequest,
  ShortsExportProgressEvent
} from "../src/shared/ipc.js";
import type { AppSettings, ShortsExportRequest, Template } from "@osu-render/contracts";

const api: OsuStudioApi = {
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),

  bootstrap: {
    getStatus: () => ipcRenderer.invoke("bootstrap:getStatus"),
    runVerify: () => ipcRenderer.invoke("bootstrap:runVerify"),
    testNvenc: () => ipcRenderer.invoke("bootstrap:testNvenc")
  },

  osu: {
    resolveReplay: (req: ResolveReplayRequest) => ipcRenderer.invoke("osu:resolveReplay", req),
    cancelResolve: (requestId: string) => ipcRenderer.invoke("osu:cancelResolve", requestId),
    onResolveProgress: (listener: (event: ResolveReplayProgressEvent) => void) => {
      const wrapped = (_event: IpcRendererEvent, payload: ResolveReplayProgressEvent) =>
        listener(payload);
      ipcRenderer.on("osu:resolveProgress", wrapped);
      return () => {
        ipcRenderer.removeListener("osu:resolveProgress", wrapped);
      };
    },
    resolveProfile: (req: ResolveProfileRequest) => ipcRenderer.invoke("osu:resolveProfile", req),
    listSkins: () => ipcRenderer.invoke("osu:listSkins"),
    loginStatus: () => ipcRenderer.invoke("osu:loginStatus"),
    login: () => ipcRenderer.invoke("osu:login"),
    cancelLogin: () => ipcRenderer.invoke("osu:cancelLogin"),
    logout: () => ipcRenderer.invoke("osu:logout")
  },

  composer: {
    renderPreview: (req: ComposerPreviewRequest) => ipcRenderer.invoke("composer:renderPreview", req),
    exportImage: (req: ComposerExportRequest) => ipcRenderer.invoke("composer:exportImage", req),
    renderVersusPreview: (req: VersusPreviewRequest) =>
      ipcRenderer.invoke("composer:renderVersusPreview", req),
    exportVersusThumbnail: (req: VersusExportThumbnailRequest) =>
      ipcRenderer.invoke("composer:exportVersusThumbnail", req)
  },

  templates: {
    list: () => ipcRenderer.invoke("templates:list"),
    get: (id: string) => ipcRenderer.invoke("templates:get", id),
    save: (template: Template) => ipcRenderer.invoke("templates:save", template),
    duplicate: (id: string, newId: string, newName: string) =>
      ipcRenderer.invoke("templates:duplicate", id, newId, newName),
    delete: (id: string) => ipcRenderer.invoke("templates:delete", id),
    importJson: (filePath?: string) => ipcRenderer.invoke("templates:importJson", filePath),
    exportJson: (template: Template) => ipcRenderer.invoke("templates:exportJson", template),
    exportBundle: (req: TemplateBundleExportRequest) =>
      ipcRenderer.invoke("templates:exportBundle", req),
    inspectBundle: (bundlePath?: string) =>
      ipcRenderer.invoke("templates:inspectBundle", bundlePath),
    importBundle: (req: TemplateBundleImportRequest) =>
      ipcRenderer.invoke("templates:importBundle", req)
  },

  studio: {
    importDesignFile: (options?: {
      filePath?: string;
      baseZIndex?: number;
      existingLayerIds?: readonly string[];
      flattenSvg?: boolean;
    }) => ipcRenderer.invoke("studio:importDesignFile", options),
    importEmbeddedPreview: (options: {
      sourceFilePath: string;
      zIndex: number;
      existingLayerIds?: readonly string[];
    }) => ipcRenderer.invoke("studio:importEmbeddedPreview", options),
    importFigmaUrl: (req: StudioFigmaImportRequest) =>
      ipcRenderer.invoke("studio:importFigmaUrl", req)
  },

  assets: {
    list: (category: AssetCategory) => ipcRenderer.invoke("assets:list", category),
    importFile: (category: AssetCategory, sourcePath?: string, targetName?: string) =>
      ipcRenderer.invoke("assets:importFile", category, sourcePath, targetName),
    deleteFile: (category: AssetCategory, name: string) =>
      ipcRenderer.invoke("assets:deleteFile", category, name),
    importCustomPng: (sourcePath?: string) => ipcRenderer.invoke("assets:importCustomPng", sourcePath),
    importAvatar: (sourcePath?: string) => ipcRenderer.invoke("assets:importAvatar", sourcePath),
    getPreviewUrl: (filePath: string) => ipcRenderer.invoke("assets:getPreviewUrl", filePath)
  },

  jobs: {
    list: () => ipcRenderer.invoke("jobs:list"),
    enqueue: (payload: EnqueueJobPayload) => ipcRenderer.invoke("jobs:enqueue", payload),
    enqueueVersus: (payload: EnqueueVersusJobPayload) =>
      ipcRenderer.invoke("jobs:enqueueVersus", payload),
    cancel: (jobId: string) => ipcRenderer.invoke("jobs:cancel", jobId),
    clearFinished: () => ipcRenderer.invoke("jobs:clearFinished"),
    openOutputDir: (dirPath?: string) => ipcRenderer.invoke("jobs:openOutputDir", dirPath),
    onUpdate: (listener: (job: JobRecord) => void) => {
      const wrapped = (_event: IpcRendererEvent, job: JobRecord) => listener(job);
      ipcRenderer.on("jobs:update", wrapped);
      return () => {
        ipcRenderer.removeListener("jobs:update", wrapped);
      };
    },
    onLog: (listener: (entry: JobLogEntry) => void) => {
      const wrapped = (_event: IpcRendererEvent, entry: JobLogEntry) => listener(entry);
      ipcRenderer.on("jobs:log", wrapped);
      return () => {
        ipcRenderer.removeListener("jobs:log", wrapped);
      };
    }
  },

  settings: {
    get: () => ipcRenderer.invoke("settings:get"),
    save: (settings: AppSettings) => ipcRenderer.invoke("settings:save", settings)
  },

  shorts: {
    probeVideo: (filePath: string) => ipcRenderer.invoke("shorts:probeVideo", filePath),
    exportCut: (req: ShortsExportRequest) => ipcRenderer.invoke("shorts:exportCut", req),
    onExportProgress: (listener: (event: ShortsExportProgressEvent) => void) => {
      const wrapped = (_event: IpcRendererEvent, payload: ShortsExportProgressEvent) =>
        listener(payload);
      ipcRenderer.on("shorts:exportProgress", wrapped);
      return () => {
        ipcRenderer.removeListener("shorts:exportProgress", wrapped);
      };
    }
  },

  dialog: {
    openFile: (options: { title?: string; filters?: DialogFileFilter[]; defaultPath?: string }) =>
      ipcRenderer.invoke("dialog:openFile", options),
    openDirectory: (options?: { title?: string; defaultPath?: string }) =>
      ipcRenderer.invoke("dialog:openDirectory", options),
    saveFile: (options: { title?: string; defaultPath?: string; filters?: DialogFileFilter[] }) =>
      ipcRenderer.invoke("dialog:saveFile", options)
  },

  deps: {
    status: () => ipcRenderer.invoke("deps:status"),
    install: (componentIds: DependencyId[]) => ipcRenderer.invoke("deps:install", componentIds),
    cancel: () => ipcRenderer.invoke("deps:cancel"),
    onProgress: (listener: (event: DependencyProgressEvent) => void) => {
      const wrapped = (_event: IpcRendererEvent, payload: DependencyProgressEvent) =>
        listener(payload);
      ipcRenderer.on("deps:progress", wrapped);
      return () => {
        ipcRenderer.removeListener("deps:progress", wrapped);
      };
    }
  },

  updater: {
    getStatus: () => ipcRenderer.invoke("updater:getStatus"),
    check: () => ipcRenderer.invoke("updater:check"),
    download: () => ipcRenderer.invoke("updater:download"),
    installNow: () => ipcRenderer.invoke("updater:installNow"),
    onStateChange: (listener: (status: UpdaterStatus) => void) => {
      const wrapped = (_event: IpcRendererEvent, payload: UpdaterStatus) => listener(payload);
      ipcRenderer.on("updater:stateChange", wrapped);
      return () => {
        ipcRenderer.removeListener("updater:stateChange", wrapped);
      };
    }
  }
};

contextBridge.exposeInMainWorld("osuStudio", api);
