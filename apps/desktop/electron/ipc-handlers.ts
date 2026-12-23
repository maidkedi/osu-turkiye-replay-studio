import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { BrowserWindow, dialog, ipcMain, safeStorage, shell } from "electron";
import {
  BootstrapStatusSchema,
  RenderContextSchema,
  ShortsExportRequestSchema,
  TemplateSchema,
  VersusRenderContextSchema,
  type AppSettings,
  type BootstrapStatus,
  type ShortsExportRequest,
  type ShortsExportResult,
  type Template
} from "@osu-render/contracts";
import {
  composeTemplate,
  composeVersusOverlay,
  composeVersusShortsOverlay,
  composeVersusThumbnail,
  exportImageFormat
} from "@osu-render/composer";
import { exportShortsCut, probeVideoInfo } from "@osu-render/render-engine";
import {
  buildRenderContextWithMeta,
  parseOsrFile,
  resolvePlayerProfile
} from "@osu-render/osu-data";
import type {
  AssetCategory,
  AssetItem,
  ComposerExportRequest,
  ComposerExportResult,
  ComposerPreviewRequest,
  ComposerPreviewResult,
  DialogFileFilter,
  EnqueueJobPayload,
  EnqueueVersusJobPayload,
  JobLogEntry,
  JobRecord,
  ResolveProfileRequest,
  ResolveReplayRequest,
  ResolveReplayResult,
  StudioFigmaImportRequest,
  TemplateBundleExportRequest,
  TemplateBundleExportResult,
  TemplateBundleImportRequest,
  TemplateBundleImportResult,
  TemplateBundleInspectResult,
  TemplateSummary,
  VersusExportThumbnailRequest,
  VersusPreviewRequest,
  ShortsProbeResult
} from "../src/shared/ipc.js";
import {
  exportTemplateBundle,
  importTemplateBundle,
  inspectTemplateBundle
} from "./template-bundle.js";
import {
  importDesignFile,
  importEmbeddedPreviewLayer,
  importFigmaUrl
} from "./design-importer.js";
import { importAvatarImage } from "./avatar-import.js";
import { extractOszForReplay } from "./osz-extract.js";
import { RenderJobQueue } from "./job-queue.js";
import { DependencyManager, type DependencyId } from "./dependency-manager.js";
import { AppUpdaterService } from "./updater.js";
import { OsuLogin, osuLoginPath } from "./osu-login.js";
import {
  buildLiveBootstrapStatus,
  fileExists,
  isPathInside,
  loadSettings,
  sanitizeFilename,
  sanitizeId,
  saveSettings,
  toAppAssetUrl,
  type AppRoots
} from "./paths.js";

const BUILTIN_TEMPLATE_IDS = new Set(["hud_default", "thumbnail_default"]);
const ALLOWED_ASSET_CATEGORIES: ReadonlySet<AssetCategory> = new Set([
  "mods",
  "grades",
  "fonts",
  "frames"
]);

function getFocusedOrFirstWindow(): BrowserWindow | undefined {
  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
}

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

export function normalizeProfileQuery(rawQuery: string): string {
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    throw new Error("Oyuncu adı, ID veya profil URL'si girin.");
  }

  const urlMatch = trimmed.match(/osu\.ppy\.sh\/(?:users|u)\/([^/?#]+)/i);
  if (urlMatch && urlMatch[1]) {
    return decodeURIComponent(urlMatch[1]).trim();
  }
  return trimmed;
}

function assertValidCategory(category: string): AssetCategory {
  if (!ALLOWED_ASSET_CATEGORIES.has(category as AssetCategory)) {
    throw new Error(`Geçersiz asset kategorisi: ${category}`);
  }
  return category as AssetCategory;
}

function summarizeTemplate(template: Template, filePath: string): TemplateSummary {
  return {
    id: template.id,
    name: template.name ?? template.id,
    purpose: template.purpose,
    filePath,
    canvas: {
      width: template.canvas.width,
      height: template.canvas.height
    },
    layerCount: template.layers.length,
    builtIn: BUILTIN_TEMPLATE_IDS.has(template.id)
  };
}

function runSubprocess(
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: false,
      windowsHide: true
    });

    let stdout = "";
    let stderr = "";
    const timeout = options.timeoutMs ?? 120_000;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`İşlem zaman aşımına uğradı (${timeout}ms)`));
    }, timeout);

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

async function readAssetItem(
  category: AssetCategory,
  filePath: string,
  roots: AppRoots
): Promise<AssetItem> {
  const info = await stat(filePath);
  const name = path.basename(filePath);
  const stem = path.basename(filePath, path.extname(filePath));
  const assetUrl = toAppAssetUrl(filePath, roots) ?? "";
  return {
    name,
    stem,
    category,
    filePath,
    assetUrl,
    sizeBytes: info.size,
    updatedAt: info.mtime.toISOString()
  };
}

const allowedMediaFiles = new Set<string>();

export function registerAllowedMediaFile(filePath: string): string {
  const resolved = path.resolve(filePath);
  allowedMediaFiles.add(process.platform === "win32" ? resolved.toLowerCase() : resolved);
  return `app-media://video?path=${encodeURIComponent(resolved)}`;
}

export function isAllowedMediaFile(filePath: string): boolean {
  const resolved = path.resolve(filePath);
  const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  return allowedMediaFiles.has(key);
}

export function registerIpcHandlers(roots: AppRoots): { queue: RenderJobQueue } {
  const templatesDir = path.join(roots.assetsRoot, "templates");

  const useSafeStorage = typeof safeStorage?.isEncryptionAvailable === "function" && safeStorage.isEncryptionAvailable();
  const osuLogin = new OsuLogin({
    filePath: osuLoginPath(roots.settingsPath),
    getApi: async () => (await loadSettings(roots)).osuApi,
    openUrl: (url) => shell.openExternal(url),
    ...(useSafeStorage
      ? {
          encrypt: (plain: string) => safeStorage.encryptString(plain).toString("base64"),
          decrypt: (cipher: string) => safeStorage.decryptString(Buffer.from(cipher, "base64"))
        }
      : {})
  });

  const queue = new RenderJobQueue({
    getDanserLogin: osuLogin.getDanserLogin,
    assetsRoot: roots.assetsRoot,
    getSettings: () => loadSettings(roots),
    onUpdate: (job: JobRecord) => broadcast("jobs:update", job),
    onLog: (entry: JobLogEntry) => broadcast("jobs:log", entry)
  });

  const depsManager = new DependencyManager();
  const updater = new AppUpdaterService({
    onStateChange: (status) => broadcast("updater:stateChange", status),
    hasActiveRender: () =>
      queue
        .list()
        .some((j) => j.status !== "completed" && j.status !== "cancelled" && j.status !== "failed"),
    openExternal: (url) => shell.openExternal(url),
    isSmokeTest: process.env.OSU_STUDIO_SMOKE_TEST === "1"
  });
  updater.scheduleStartupCheck(4000);

  // ── 1. bootstrap:* ──────────────────────────────────────────────────────
  ipcMain.handle("bootstrap:getStatus", async (): Promise<BootstrapStatus | null> => {
    // Kayıtlı durum eski bir sürümden kalmış olabilir; paketli uygulama her açılışta yeniden bakar.
    if (roots.isPackaged) {
      return buildLiveBootstrapStatus(roots);
    }
    try {
      const raw = await readFile(roots.bootstrapStatusPath, "utf8");
      return BootstrapStatusSchema.parse(JSON.parse(raw));
    } catch {
      return null;
    }
  });

  ipcMain.handle("bootstrap:runVerify", async (): Promise<BootstrapStatus> => {
    if (roots.isPackaged) {
      return buildLiveBootstrapStatus(roots);
    }

    const tsxCliPath = path.join(roots.projectRoot, "node_modules", "tsx", "dist", "cli.mjs");
    const scriptPath = path.join(roots.projectRoot, "scripts", "bootstrap-deps.ts");

    if (await fileExists(tsxCliPath)) {
      const res = await runSubprocess(process.execPath, [tsxCliPath, scriptPath], {
        cwd: roots.projectRoot,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        timeoutMs: 300_000
      });
      if (res.code !== 0) {
        throw new Error(res.stderr.trim() || res.stdout.trim() || `Bootstrap kodu: ${res.code}`);
      }
    } else {
      const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
      const res = await runSubprocess(pnpmCmd, ["bootstrap"], {
        cwd: roots.projectRoot,
        timeoutMs: 300_000
      });
      if (res.code !== 0) {
        throw new Error(res.stderr.trim() || res.stdout.trim() || `Bootstrap kodu: ${res.code}`);
      }
    }

    const raw = await readFile(roots.bootstrapStatusPath, "utf8");
    return BootstrapStatusSchema.parse(JSON.parse(raw));
  });

  ipcMain.handle(
    "bootstrap:testNvenc",
    async (): Promise<{ ok: boolean; message: string; encoder: string }> => {
      const settings = await loadSettings(roots);
      try {
        const res = await runSubprocess(
          settings.ffmpegBinPath,
          [
            "-hide_banner",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=duration=0.2:size=320x240",
            "-c:v",
            "h264_nvenc",
            "-f",
            "null",
            "-"
          ],
          { cwd: roots.projectRoot, timeoutMs: 25_000 }
        );
        if (res.code === 0) {
          return {
            ok: true,
            encoder: "h264_nvenc",
            message: "NVENC (h264_nvenc) donanım kodlaması başarıyla doğrulandı."
          };
        }
        const errLine =
          res.stderr
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(-3)
            .join(" | ") || `FFmpeg çıkış kodu ${res.code}`;
        return {
          ok: false,
          encoder: "h264_nvenc",
          message: `NVENC testi başarısız: ${errLine}`
        };
      } catch (err: unknown) {
        return {
          ok: false,
          encoder: "h264_nvenc",
          message: err instanceof Error ? err.message : String(err)
        };
      }
    }
  );

  // ── 2. osu:* ────────────────────────────────────────────────────────────
  const activeResolveControllers = new Map<string, AbortController>();
  const RESOLVE_HARD_TIMEOUT_MS = 45_000;

  ipcMain.handle(
    "osu:cancelResolve",
    async (_event, requestId: string): Promise<{ ok: boolean }> => {
      const controller = activeResolveControllers.get(requestId);
      if (!controller) {
        return { ok: false };
      }
      controller.abort(new Error("Replay çözümleme kullanıcı tarafından iptal edildi."));
      activeResolveControllers.delete(requestId);
      return { ok: true };
    }
  );

  ipcMain.handle(
    "osu:resolveReplay",
    async (event, req: ResolveReplayRequest): Promise<ResolveReplayResult> => {
      const requestId = req.requestId?.trim() || crypto.randomBytes(6).toString("hex");
      const controller = new AbortController();
      activeResolveControllers.set(requestId, controller);

      let timedOut = false;
      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error("Replay çözümleme zaman aşımına uğradı (45 sn)."));
      }, RESOLVE_HARD_TIMEOUT_MS);

      const emitProgress = (stage: string, message: string): void => {
        if (!event.sender.isDestroyed()) {
          event.sender.send("osu:resolveProgress", { requestId, stage, message });
        }
      };

      try {
        const settings = await loadSettings(roots);
        const warnings: string[] = [];
        let extractedOsuPath: string | null = null;

        try {
          const songsStat = await stat(settings.osuSongsDir);
          if (!songsStat.isDirectory()) {
            warnings.push(`Ayarlarda tanımlı Songs yolu bir klasör değil: ${settings.osuSongsDir}`);
          }
        } catch {
          warnings.push(`Ayarlarda tanımlı Songs klasörü diskte bulunamadı: ${settings.osuSongsDir}`);
        }

        if (req.oszPath && req.oszPath.trim().length > 0) {
          emitProgress("parsing_osr", ".osr ayrıştırılıyor...");
          const replay = await parseOsrFile(req.replayPath);
          const extracted = await extractOszForReplay(
            req.oszPath.trim(),
            settings.osuSongsDir,
            replay.beatmapMd5
          );
          extractedOsuPath = extracted.osuFilePath;
          warnings.push(...extracted.warnings);
        }

        const normalizedProfile =
          req.profileOverride && req.profileOverride.trim().length > 0
            ? normalizeProfileQuery(req.profileOverride)
            : null;

        const resolved = await buildRenderContextWithMeta({
          replayPath: req.replayPath,
          settings,
          osuFilePath: extractedOsuPath ?? req.osuFilePath ?? null,
          skinPath: req.skinPath ?? null,
          customMessage: req.customMessage ?? "",
          profileOverride: normalizedProfile,
          ppRulesetMode: req.ppRulesetMode ?? "auto",
          indexFilePath: path.join(roots.workspaceRoot, "beatmap-index.json"),
          metadataTimeoutMs: 12_000,
          downloadTimeoutMs: 30_000,
          apiTimeoutMs: 12_000,
          allowMissingBeatmap: true,
          signal: controller.signal,
          onProgress: (stage, message) => emitProgress(stage, message)
        });

        warnings.push(...resolved.warnings);

        return {
          context: resolved.context,
          extractedOsuPath: resolved.resolvedOsuPath ?? extractedOsuPath,
          beatmapFound: resolved.beatmapFound,
          warnings
        };
      } catch (err) {
        if (timedOut) {
          throw new Error("Replay çözümleme zaman aşımına uğradı (45 sn). Mirror veya osu! API yanıt vermedi.");
        }
        if (controller.signal.aborted) {
          throw new Error("Replay çözümleme iptal edildi.");
        }
        throw err;
      } finally {
        clearTimeout(timeoutTimer);
        activeResolveControllers.delete(requestId);
      }
    }
  );

  ipcMain.handle(
    "osu:resolveProfile",
    async (_event, req: ResolveProfileRequest) => {
      const settings = await loadSettings(roots);
      const query = normalizeProfileQuery(req.query);
      const warnings: string[] = [];
      const player = await resolvePlayerProfile(query, {
        gameMode: req.gameMode,
        clientId: settings.osuApi.clientId,
        clientSecret: settings.osuApi.clientSecret,
        cacheDir: settings.cacheDir,
        onWarning: (message) => {
          if (!warnings.includes(message)) warnings.push(message);
        }
      });
      return { player, warnings };
    }
  );

  ipcMain.handle("osu:loginStatus", async () => osuLogin.status());
  ipcMain.handle("osu:login", async () => osuLogin.login());
  ipcMain.handle("osu:cancelLogin", async () => osuLogin.cancel());
  ipcMain.handle("osu:logout", async () => osuLogin.logout());

  ipcMain.handle("osu:listSkins", async (): Promise<string[]> => {
    const settings = await loadSettings(roots);
    try {
      const entries = await readdir(settings.osuSkinsDir, { withFileTypes: true });
      return entries
        .filter((e) => e.isDirectory() && !e.name.includes(".tmp-"))
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b));
    } catch {
      return [];
    }
  });

  // ── 3. composer:* ───────────────────────────────────────────────────────
  ipcMain.handle(
    "composer:renderPreview",
    async (_event, req: ComposerPreviewRequest): Promise<ComposerPreviewResult> => {
      const started = performance.now();
      const template = TemplateSchema.parse(req.template);
      const context = RenderContextSchema.parse(req.context);
      const composed = await composeTemplate(template, context, {
        assetsRoot: roots.assetsRoot,
        workspaceRoot: roots.dataRoot,
        videoResolution: req.videoResolution
      });

      const format = req.format ?? "png";
      let outBuffer = composed.pngBuffer;
      let mime = "image/png";
      if (format === "webp") {
        outBuffer = await exportImageFormat(composed.pngBuffer, "webp", 90);
        mime = "image/webp";
      }

      const renderTimeMs = Math.max(1, Math.round(performance.now() - started));
      return {
        dataUrl: `data:${mime};base64,${outBuffer.toString("base64")}`,
        width: composed.width,
        height: composed.height,
        hasAlpha: composed.hasAlpha,
        renderTimeMs
      };
    }
  );

  ipcMain.handle(
    "composer:exportImage",
    async (_event, req: ComposerExportRequest): Promise<ComposerExportResult> => {
      const settings = await loadSettings(roots);
      const template = TemplateSchema.parse(req.template);
      const context = RenderContextSchema.parse(req.context);
      const format = req.format ?? "png";

      const composed = await composeTemplate(template, context, {
        assetsRoot: roots.assetsRoot,
        workspaceRoot: roots.dataRoot,
        videoResolution: req.videoResolution
      });

      const outBuffer =
        format === "png"
          ? composed.pngBuffer
          : await exportImageFormat(composed.pngBuffer, format, 92);

      let outputPath = req.outputPath?.trim();
      if (!outputPath) {
        await mkdir(settings.outputDir, { recursive: true });
        const safePlayer =
          context.player.username.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 24) || "player";
        const ext = format === "jpeg" ? "jpg" : format;
        outputPath = path.join(
          settings.outputDir,
          `${safePlayer}_${template.id}_${Date.now()}.${ext}`
        );
        if (!isPathInside(outputPath, settings.outputDir)) {
          throw new Error("Geçersiz şablon çıktı yolu.");
        }
      } else {
        outputPath = path.resolve(outputPath);
        await mkdir(path.dirname(outputPath), { recursive: true });
      }

      await writeFile(outputPath, outBuffer);
      return {
        filePath: outputPath,
        width: composed.width,
        height: composed.height,
        bytes: outBuffer.length
      };
    }
  );

  ipcMain.handle(
    "composer:renderVersusPreview",
    async (_event, req: VersusPreviewRequest): Promise<ComposerPreviewResult> => {
      const started = performance.now();
      const context = VersusRenderContextSchema.parse(req.context);
      const composed =
        req.kind === "thumbnail"
          ? await composeVersusThumbnail(context, { assetsRoot: roots.assetsRoot })
          : req.layout === "shorts_9_16"
            ? await composeVersusShortsOverlay(context, {
                assetsRoot: roots.assetsRoot,
                resolution: { width: 1080, height: 1920 },
                previewMode: true
              })
            : await composeVersusOverlay(context, {
                assetsRoot: roots.assetsRoot,
                previewMode: true
              });

      const format = req.format ?? "png";
      let outBuffer = composed.pngBuffer;
      let mime = "image/png";
      if (format === "webp") {
        outBuffer = await exportImageFormat(composed.pngBuffer, "webp", 88);
        mime = "image/webp";
      }

      const renderTimeMs = Math.max(1, Math.round(performance.now() - started));
      return {
        dataUrl: `data:${mime};base64,${outBuffer.toString("base64")}`,
        width: composed.width,
        height: composed.height,
        hasAlpha: composed.hasAlpha,
        renderTimeMs
      };
    }
  );

  ipcMain.handle(
    "composer:exportVersusThumbnail",
    async (_event, req: VersusExportThumbnailRequest): Promise<ComposerExportResult | null> => {
      const settings = await loadSettings(roots);
      const context = VersusRenderContextSchema.parse(req.context);
      const composed = await composeVersusThumbnail(context, { assetsRoot: roots.assetsRoot });

      let outputPath = req.outputPath?.trim();
      if (!outputPath) {
        await mkdir(settings.outputDir, { recursive: true });
        const leftName =
          context.left.context.player.username.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 18) || "p1";
        const rightName =
          context.right.context.player.username.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 18) || "p2";
        const defaultPath = path.join(
          settings.outputDir,
          `${leftName}_vs_${rightName}_thumbnail_${Date.now()}.png`
        );
        const win = getFocusedOrFirstWindow();
        const saved = win
          ? await dialog.showSaveDialog(win, {
              title: "1v1 Thumbnail Kaydet",
              defaultPath,
              filters: [{ name: "PNG Görsel", extensions: ["png"] }]
            })
          : await dialog.showSaveDialog({
              title: "1v1 Thumbnail Kaydet",
              defaultPath,
              filters: [{ name: "PNG Görsel", extensions: ["png"] }]
            });
        if (saved.canceled || !saved.filePath) {
          return null;
        }
        outputPath = saved.filePath;
      } else {
        await mkdir(path.dirname(outputPath), { recursive: true });
      }

      await writeFile(outputPath, composed.pngBuffer);
      return {
        filePath: outputPath,
        width: composed.width,
        height: composed.height,
        bytes: composed.pngBuffer.length
      };
    }
  );

  // ── 4. templates:* ──────────────────────────────────────────────────────
  ipcMain.handle("templates:list", async (): Promise<TemplateSummary[]> => {
    await mkdir(templatesDir, { recursive: true });
    const entries = await readdir(templatesDir, { withFileTypes: true });
    const summaries: TemplateSummary[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".json")) continue;
      const fullPath = path.join(templatesDir, entry.name);
      try {
        const raw = await readFile(fullPath, "utf8");
        const parsed = TemplateSchema.parse(JSON.parse(raw));
        summaries.push(summarizeTemplate(parsed, fullPath));
      } catch {
        // skip invalid json
      }
    }

    return summaries.sort((a, b) => {
      if (a.builtIn !== b.builtIn) return a.builtIn ? -1 : 1;
      return a.id.localeCompare(b.id);
    });
  });

  ipcMain.handle("templates:get", async (_event, id: string): Promise<Template> => {
    const safeId = sanitizeId(id);
    const fullPath = path.join(templatesDir, `${safeId}.json`);
    if (!isPathInside(fullPath, templatesDir)) {
      throw new Error("Geçersiz şablon yolu.");
    }
    const raw = await readFile(fullPath, "utf8");
    return TemplateSchema.parse(JSON.parse(raw));
  });

  ipcMain.handle("templates:save", async (_event, templateInput: Template): Promise<TemplateSummary> => {
    const validated = TemplateSchema.parse(templateInput);
    const safeId = sanitizeId(validated.id);
    const normalized: Template = { ...validated, id: safeId };
    await mkdir(templatesDir, { recursive: true });
    const fullPath = path.join(templatesDir, `${safeId}.json`);
    if (!isPathInside(fullPath, templatesDir)) {
      throw new Error("Geçersiz şablon yolu.");
    }
    await writeFile(fullPath, JSON.stringify(normalized, null, 2), "utf8");
    return summarizeTemplate(normalized, fullPath);
  });

  ipcMain.handle(
    "templates:duplicate",
    async (_event, id: string, newId: string, newName: string): Promise<TemplateSummary> => {
      const sourceId = sanitizeId(id);
      const targetId = sanitizeId(newId);
      const sourcePath = path.join(templatesDir, `${sourceId}.json`);
      const targetPath = path.join(templatesDir, `${targetId}.json`);

      if (!isPathInside(sourcePath, templatesDir) || !isPathInside(targetPath, templatesDir)) {
        throw new Error("Geçersiz şablon yolu.");
      }
      if (await fileExists(targetPath)) {
        throw new Error(`"${targetId}" kimliğinde bir şablon zaten mevcut.`);
      }

      const raw = await readFile(sourcePath, "utf8");
      const sourceTemplate = TemplateSchema.parse(JSON.parse(raw));
      const duplicated: Template = TemplateSchema.parse({
        ...sourceTemplate,
        id: targetId,
        name: newName.trim() || targetId
      });

      await writeFile(targetPath, JSON.stringify(duplicated, null, 2), "utf8");
      return summarizeTemplate(duplicated, targetPath);
    }
  );

  ipcMain.handle("templates:delete", async (_event, id: string): Promise<{ ok: boolean }> => {
    const safeId = sanitizeId(id);
    if (BUILTIN_TEMPLATE_IDS.has(safeId)) {
      throw new Error("Varsayılan şablonlar silinemez.");
    }
    const fullPath = path.join(templatesDir, `${safeId}.json`);
    if (!isPathInside(fullPath, templatesDir)) {
      throw new Error("Geçersiz şablon yolu.");
    }
    await rm(fullPath, { force: true });
    return { ok: true };
  });

  ipcMain.handle(
    "templates:importJson",
    async (_event, filePath?: string): Promise<Template | null> => {
      let targetPath = filePath?.trim();
      if (!targetPath) {
        const win = getFocusedOrFirstWindow();
        const result = win
          ? await dialog.showOpenDialog(win, {
              title: "Şablon JSON İçe Aktar",
              properties: ["openFile"],
              filters: [{ name: "JSON Şablon", extensions: ["json"] }]
            })
          : await dialog.showOpenDialog({
              title: "Şablon JSON İçe Aktar",
              properties: ["openFile"],
              filters: [{ name: "JSON Şablon", extensions: ["json"] }]
            });
        if (result.canceled || result.filePaths.length === 0) {
          return null;
        }
        targetPath = result.filePaths[0];
      }

      const raw = await readFile(targetPath, "utf8");
      return TemplateSchema.parse(JSON.parse(raw));
    }
  );

  ipcMain.handle(
    "templates:exportJson",
    async (_event, templateInput: Template): Promise<{ filePath: string } | null> => {
      const validated = TemplateSchema.parse(templateInput);
      const win = getFocusedOrFirstWindow();
      const result = win
        ? await dialog.showSaveDialog(win, {
            title: "Şablon JSON Dışa Aktar",
            defaultPath: `${validated.id}.json`,
            filters: [{ name: "JSON Şablon", extensions: ["json"] }]
          })
        : await dialog.showSaveDialog({
            title: "Şablon JSON Dışa Aktar",
            defaultPath: `${validated.id}.json`,
            filters: [{ name: "JSON Şablon", extensions: ["json"] }]
          });

      if (result.canceled || !result.filePath) {
        return null;
      }
      await writeFile(result.filePath, JSON.stringify(validated, null, 2), "utf8");
      return { filePath: result.filePath };
    }
  );

  ipcMain.handle(
    "templates:exportBundle",
    async (
      _event,
      req: TemplateBundleExportRequest
    ): Promise<TemplateBundleExportResult | null> => {
      const validated = TemplateSchema.parse(req.template);
      const win = getFocusedOrFirstWindow();
      const saveRes = win
        ? await dialog.showSaveDialog(win, {
            title: "Paylaşılabilir Şablon Paketi (.osutpl) Kaydet",
            defaultPath: `${validated.id}.osutpl`,
            filters: [{ name: "osu! Şablon Paketi", extensions: ["osutpl", "zip"] }]
          })
        : await dialog.showSaveDialog({
            title: "Paylaşılabilir Şablon Paketi (.osutpl) Kaydet",
            defaultPath: `${validated.id}.osutpl`,
            filters: [{ name: "osu! Şablon Paketi", extensions: ["osutpl", "zip"] }]
          });

      if (saveRes.canceled || !saveRes.filePath) {
        return null;
      }

      let previewPngBuffer: Buffer | null = null;
      if (req.context) {
        try {
          const parsedCtx = RenderContextSchema.parse(req.context);
          const composed = await composeTemplate(validated, parsedCtx, {
            assetsRoot: roots.assetsRoot,
            workspaceRoot: roots.dataRoot
          });
          previewPngBuffer = composed.pngBuffer;
        } catch {
          previewPngBuffer = null;
        }
      }

      return exportTemplateBundle({
        template: validated,
        assetsRoot: roots.assetsRoot,
        workspaceRoot: roots.dataRoot,
        outputPath: saveRes.filePath,
        author: req.author,
        version: req.version,
        description: req.description,
        previewPngBuffer
      });
    }
  );

  ipcMain.handle(
    "templates:inspectBundle",
    async (_event, bundlePath?: string): Promise<TemplateBundleInspectResult | null> => {
      let target = bundlePath?.trim();
      if (!target) {
        const win = getFocusedOrFirstWindow();
        const openRes = win
          ? await dialog.showOpenDialog(win, {
              title: "Şablon Paketi (.osutpl) Aç",
              properties: ["openFile"],
              filters: [{ name: "osu! Şablon Paketi", extensions: ["osutpl", "zip"] }]
            })
          : await dialog.showOpenDialog({
              title: "Şablon Paketi (.osutpl) Aç",
              properties: ["openFile"],
              filters: [{ name: "osu! Şablon Paketi", extensions: ["osutpl", "zip"] }]
            });
        if (openRes.canceled || openRes.filePaths.length === 0) {
          return null;
        }
        target = openRes.filePaths[0];
      }

      const inspected = await inspectTemplateBundle(target, templatesDir, BUILTIN_TEMPLATE_IDS);
      return {
        bundlePath: target,
        ...inspected
      };
    }
  );

  ipcMain.handle(
    "templates:importBundle",
    async (
      _event,
      req: TemplateBundleImportRequest
    ): Promise<TemplateBundleImportResult> => {
      return importTemplateBundle({
        bundlePath: req.bundlePath,
        assetsRoot: roots.assetsRoot,
        templatesDir,
        builtInIds: BUILTIN_TEMPLATE_IDS,
        conflictMode: req.conflictMode ?? "clone",
        targetId: req.targetId
      });
    }
  );

  // ── 4b. studio: design importers (SVG / PDF / PNG / CDR / FIG / Figma API)
  ipcMain.handle(
    "studio:importDesignFile",
    async (
      _event,
      options: {
        filePath?: string;
        baseZIndex?: number;
        existingLayerIds?: readonly string[];
        flattenSvg?: boolean;
      } = {}
    ) => {
      let target = options.filePath?.trim();
      if (!target) {
        const win = getFocusedOrFirstWindow();
        const filters: DialogFileFilter[] = [
          {
            name: "Tasarım Dosyaları (SVG, PDF, PNG, WebP, CDR, FIG)",
            extensions: ["svg", "pdf", "png", "webp", "jpg", "jpeg", "cdr", "fig"]
          },
          { name: "Vektör (SVG, PDF)", extensions: ["svg", "pdf"] },
          { name: "CorelDRAW / Figma (.cdr, .fig)", extensions: ["cdr", "fig"] }
        ];
        const openRes = win
          ? await dialog.showOpenDialog(win, {
              title: "Tasarım Dosyası İçe Aktar",
              properties: ["openFile"],
              filters
            })
          : await dialog.showOpenDialog({
              title: "Tasarım Dosyası İçe Aktar",
              properties: ["openFile"],
              filters
            });
        if (openRes.canceled || openRes.filePaths.length === 0) {
          return null;
        }
        target = openRes.filePaths[0];
      }

      return importDesignFile({
        filePath: target,
        assetsRoot: roots.assetsRoot,
        baseZIndex: options.baseZIndex,
        existingLayerIds: options.existingLayerIds,
        flattenSvg: options.flattenSvg
      });
    }
  );

  ipcMain.handle(
    "studio:importEmbeddedPreview",
    async (
      _event,
      options: {
        sourceFilePath: string;
        zIndex: number;
        existingLayerIds?: readonly string[];
      }
    ) => {
      return importEmbeddedPreviewLayer({
        sourceFilePath: options.sourceFilePath,
        assetsRoot: roots.assetsRoot,
        zIndex: options.zIndex,
        existingLayerIds: options.existingLayerIds
      });
    }
  );

  ipcMain.handle(
    "studio:importFigmaUrl",
    async (_event, req: StudioFigmaImportRequest) => {
      const settings = await loadSettings(roots);
      const token =
        (req.accessToken && req.accessToken.trim().length > 0
          ? req.accessToken.trim()
          : settings.figma?.accessToken?.trim()) ?? "";
      return importFigmaUrl({
        url: req.url,
        accessToken: token,
        assetsRoot: roots.assetsRoot,
        purpose: req.purpose
      });
    }
  );

  // ── 5. assets:* ─────────────────────────────────────────────────────────
  ipcMain.handle(
    "assets:list",
    async (_event, categoryInput: AssetCategory): Promise<AssetItem[]> => {
      const category = assertValidCategory(categoryInput);
      const dir = path.join(roots.assetsRoot, category);
      await mkdir(dir, { recursive: true });
      const entries = await readdir(dir, { withFileTypes: true });
      const items: AssetItem[] = [];

      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const fullPath = path.join(dir, entry.name);
        items.push(await readAssetItem(category, fullPath, roots));
      }

      return items.sort((a, b) => a.name.localeCompare(b.name));
    }
  );

  ipcMain.handle(
    "assets:importFile",
    async (
      _event,
      categoryInput: AssetCategory,
      sourcePath?: string,
      targetName?: string
    ): Promise<AssetItem | null> => {
      const category = assertValidCategory(categoryInput);
      let src = sourcePath?.trim();

      if (!src) {
        const filters: DialogFileFilter[] =
          category === "fonts"
            ? [{ name: "Font Dosyaları", extensions: ["ttf", "otf", "woff", "woff2"] }]
            : [{ name: "Görsel Dosyaları", extensions: ["png", "webp", "svg", "jpg", "jpeg"] }];
        const win = getFocusedOrFirstWindow();
        const result = win
          ? await dialog.showOpenDialog(win, {
              title: "Asset İçe Aktar",
              properties: ["openFile"],
              filters
            })
          : await dialog.showOpenDialog({
              title: "Asset İçe Aktar",
              properties: ["openFile"],
              filters
            });
        if (result.canceled || result.filePaths.length === 0) {
          return null;
        }
        src = result.filePaths[0];
      }

      const dir = path.join(roots.assetsRoot, category);
      await mkdir(dir, { recursive: true });

      const fileName = sanitizeFilename(targetName && targetName.trim().length > 0 ? targetName : path.basename(src));
      const destPath = path.join(dir, fileName);
      if (!isPathInside(destPath, dir)) {
        throw new Error("Geçersiz hedef dosya yolu.");
      }

      await copyFile(src, destPath);
      return readAssetItem(category, destPath, roots);
    }
  );

  ipcMain.handle(
    "assets:deleteFile",
    async (_event, categoryInput: AssetCategory, name: string): Promise<{ ok: boolean }> => {
      const category = assertValidCategory(categoryInput);
      const safeName = sanitizeFilename(name);
      const dir = path.join(roots.assetsRoot, category);
      const targetPath = path.join(dir, safeName);
      if (!isPathInside(targetPath, dir)) {
        throw new Error("Geçersiz dosya yolu.");
      }
      await rm(targetPath, { force: true });
      return { ok: true };
    }
  );

  ipcMain.handle(
    "assets:importCustomPng",
    async (
      _event,
      sourcePath?: string
    ): Promise<{ relativePath: string; filePath: string; assetUrl: string } | null> => {
      let src = sourcePath?.trim();
      if (!src) {
        const win = getFocusedOrFirstWindow();
        const result = win
          ? await dialog.showOpenDialog(win, {
              title: "Şeffaf PNG Katmanı Seç",
              properties: ["openFile"],
              filters: [{ name: "PNG Görsel", extensions: ["png"] }]
            })
          : await dialog.showOpenDialog({
              title: "Şeffaf PNG Katmanı Seç",
              properties: ["openFile"],
              filters: [{ name: "PNG Görsel", extensions: ["png"] }]
            });
        if (result.canceled || result.filePaths.length === 0) {
          return null;
        }
        src = result.filePaths[0];
      }

      const framesDir = path.join(roots.assetsRoot, "frames");
      await mkdir(framesDir, { recursive: true });

      const rawBuf = await readFile(src);
      const hash6 = crypto.createHash("sha256").update(rawBuf).digest("hex").slice(0, 6);
      const rawStem = path
        .basename(src, path.extname(src))
        .replace(/[^a-zA-Z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 32) || "layer";
      const fileName = `custom_${rawStem}_${hash6}.png`;
      const destPath = path.join(framesDir, fileName);
      await writeFile(destPath, rawBuf);

      const assetUrl = toAppAssetUrl(destPath, roots) ?? "";
      return {
        relativePath: `frames/${fileName}`,
        filePath: destPath,
        assetUrl
      };
    }
  );

  ipcMain.handle(
    "assets:importAvatar",
    async (_event, sourcePath?: string): Promise<string | null> => {
      let src = sourcePath?.trim();
      if (!src) {
        const win = getFocusedOrFirstWindow();
        const opts = {
          title: "Profil Fotoğrafı Seç",
          properties: ["openFile" as const],
          filters: [
            { name: "Görsel", extensions: ["png", "jpg", "jpeg", "webp", "gif", "avif"] }
          ]
        };
        const result = win
          ? await dialog.showOpenDialog(win, opts)
          : await dialog.showOpenDialog(opts);
        if (result.canceled || result.filePaths.length === 0) return null;
        src = result.filePaths[0];
      }
      return importAvatarImage(src, roots.cacheRoot);
    }
  );

  ipcMain.handle(
    "assets:getPreviewUrl",
    async (_event, filePath: string): Promise<string | null> => {
      if (!filePath || filePath.trim().length === 0) return null;
      const resolved = path.isAbsolute(filePath)
        ? filePath
        : path.resolve(roots.assetsRoot, filePath);
      if (!(await fileExists(resolved))) return null;
      return toAppAssetUrl(resolved, roots);
    }
  );

  // ── 6. jobs:* ───────────────────────────────────────────────────────────
  ipcMain.handle("jobs:list", async (): Promise<JobRecord[]> => queue.list());

  ipcMain.handle(
    "jobs:enqueue",
    async (_event, payload: EnqueueJobPayload): Promise<JobRecord> => {
      let osuFilePath: string | null =
        payload.osuFilePath ?? (payload.contextOverride.beatmap.osuFilePath || null);
      if (payload.oszPath && payload.oszPath.trim().length > 0 && !osuFilePath) {
        const settings = await loadSettings(roots);
        const replay = await parseOsrFile(payload.replayPath);
        const extracted = await extractOszForReplay(
          payload.oszPath.trim(),
          settings.osuSongsDir,
          replay.beatmapMd5
        );
        osuFilePath = extracted.osuFilePath;
      }
      return queue.enqueue({ ...payload, osuFilePath });
    }
  );

  ipcMain.handle(
    "jobs:enqueueVersus",
    async (_event, payload: EnqueueVersusJobPayload): Promise<JobRecord> => {
      return queue.enqueueVersus(payload);
    }
  );

  ipcMain.handle("jobs:cancel", async (_event, jobId: string) => queue.cancel(jobId));

  ipcMain.handle("jobs:clearFinished", async () => queue.clearFinished());

  ipcMain.handle(
    "jobs:openOutputDir",
    async (_event, dirPath?: string): Promise<{ ok: boolean }> => {
      const settings = await loadSettings(roots);
      const target = dirPath && dirPath.trim().length > 0 ? dirPath.trim() : settings.outputDir;
      await mkdir(target, { recursive: true });
      const errMsg = await shell.openPath(target);
      return { ok: errMsg === "" };
    }
  );

  // ── 7. settings:* ───────────────────────────────────────────────────────
  ipcMain.handle("settings:get", async (): Promise<AppSettings> => loadSettings(roots));

  ipcMain.handle(
    "settings:save",
    async (_event, settingsInput: AppSettings): Promise<AppSettings> =>
      saveSettings(roots, settingsInput)
  );

  // ── 8. dialog:* ─────────────────────────────────────────────────────────
  ipcMain.handle(
    "dialog:openFile",
    async (
      _event,
      options: { title?: string; filters?: DialogFileFilter[]; defaultPath?: string } = {}
    ): Promise<string | null> => {
      const win = getFocusedOrFirstWindow();
      const opts = {
        title: options.title,
        defaultPath: options.defaultPath,
        filters: options.filters,
        properties: ["openFile" as const]
      };
      const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
    }
  );

  ipcMain.handle(
    "dialog:openDirectory",
    async (
      _event,
      options: { title?: string; defaultPath?: string } = {}
    ): Promise<string | null> => {
      const win = getFocusedOrFirstWindow();
      const opts = {
        title: options.title,
        defaultPath: options.defaultPath,
        properties: ["openDirectory" as const, "createDirectory" as const]
      };
      const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
    }
  );

  ipcMain.handle(
    "dialog:saveFile",
    async (
      _event,
      options: { title?: string; defaultPath?: string; filters?: DialogFileFilter[] } = {}
    ): Promise<string | null> => {
      const win = getFocusedOrFirstWindow();
      const opts = {
        title: options.title,
        defaultPath: options.defaultPath,
        filters: options.filters
      };
      const result = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
      return result.canceled || !result.filePath ? null : result.filePath;
    }
  );

  ipcMain.handle(
    "shorts:probeVideo",
    async (_event, filePath: string): Promise<ShortsProbeResult> => {
      if (typeof filePath !== "string" || filePath.trim().length === 0) {
        throw new Error("Video dosyası yolu boş.");
      }
      const resolved = path.resolve(filePath);
      const ext = path.extname(resolved).toLowerCase();
      if (![".mp4", ".mkv", ".mov", ".webm"].includes(ext)) {
        throw new Error(`Desteklenmeyen video uzantısı: ${ext}`);
      }
      const settings = await loadSettings(roots);
      const info = await stat(resolved);
      const probed = await probeVideoInfo(settings.ffprobeBinPath, resolved);
      const mediaUrl = registerAllowedMediaFile(resolved);
      return {
        filePath: resolved,
        mediaUrl,
        durationSec: probed.durationSec,
        width: probed.width,
        height: probed.height,
        fps: probed.fps,
        hasAudio: probed.hasAudio,
        bytes: info.size
      };
    }
  );

  ipcMain.handle(
    "shorts:exportCut",
    async (event, rawReq: ShortsExportRequest): Promise<ShortsExportResult> => {
      const req = ShortsExportRequestSchema.parse(rawReq);
      const settings = await loadSettings(roots);
      const res = await exportShortsCut({
        inputVideoPath: req.inputVideoPath,
        outputVideoPath: req.outputVideoPath,
        ffmpegBinPath: settings.ffmpegBinPath,
        ffprobeBinPath: settings.ffprobeBinPath,
        assetsRoot: roots.assetsRoot,
        segments: req.segments,
        outro: req.outro,
        preferredEncoder:
          req.preferredEncoder === "auto" ? settings.preferredEncoder : req.preferredEncoder,
        onProgress: (percent, message) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send("shorts:exportProgress", { percent, message });
          }
        }
      });
      registerAllowedMediaFile(res.outputVideoPath);
      return res;
    }
  );

  // ── 9. deps:* ───────────────────────────────────────────────────────────
  ipcMain.handle("deps:status", async () => depsManager.status(roots));

  ipcMain.handle("deps:install", async (_event, componentIds: DependencyId[]) => {
    const updated = await depsManager.install(roots, componentIds, (ev) => {
      broadcast("deps:progress", ev);
    });
    if (roots.isPackaged) {
      await buildLiveBootstrapStatus(roots).catch(() => {});
    }
    return updated;
  });

  ipcMain.handle("deps:cancel", async () => {
    depsManager.cancel();
    return { ok: true };
  });

  // ── 10. updater:* ───────────────────────────────────────────────────────
  ipcMain.handle("updater:getStatus", async () => updater.getStatus());
  ipcMain.handle("updater:check", async () => updater.check());
  ipcMain.handle("updater:download", async () => updater.download());
  ipcMain.handle("updater:installNow", async () => updater.installNow());

  return { queue };
}
