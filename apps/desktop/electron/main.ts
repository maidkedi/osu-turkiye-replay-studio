import crypto from "node:crypto";
import { mkdtemp, open as fsOpen, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, protocol } from "electron";
import { serializeOsrBuffer } from "@osu-render/osu-data";
import { isAllowedMediaFile, registerIpcHandlers } from "./ipc-handlers.js";
import type { RenderJobQueue } from "./job-queue.js";
import {
  ensureAppRuntimeLayout,
  fileExists,
  getAppRoots,
  isPathInside,
  loadSettings,
  mimeTypeForPath,
  resolveAppAssetUrl,
  type AppRoots
} from "./paths.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isSmokeTest = process.env.OSU_STUDIO_SMOKE_TEST === "1";
const smokeOutPath = process.env.OSU_STUDIO_SMOKE_OUT?.trim() || null;
let mainWindowRef: BrowserWindow | null = null;
let activeQueueRef: RenderJobQueue | null = null;
let shutdownCompleted = false;
let shutdownInProgress = false;

async function writeSmokeOutput(payload: Record<string, unknown>, isError = false): Promise<void> {
  const serialized = JSON.stringify(payload);
  if (smokeOutPath) {
    try {
      await writeFile(smokeOutPath, serialized, "utf8");
    } catch {
      // ignore file write failure in fallback logging
    }
  }
  if (isError) {
    console.error(`SMOKE_ERROR:${serialized}`);
  } else {
    console.log(`SMOKE_RESULT:${serialized}`);
  }
}

if (isSmokeTest) {
  process.on("uncaughtException", (err) => {
    void writeSmokeOutput(
      { ok: false, error: err instanceof Error ? err.stack || err.message : String(err) },
      true
    ).finally(() => app.exit(1));
  });
  process.on("unhandledRejection", (reason) => {
    void writeSmokeOutput(
      { ok: false, error: reason instanceof Error ? reason.stack || reason.message : String(reason) },
      true
    ).finally(() => app.exit(1));
  });
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: "app-asset",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true
    }
  },
  {
    scheme: "app-media",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  }
]);

function registerAssetProtocol(roots: AppRoots): void {
  protocol.handle("app-asset", async (request) => {
    const safePath = resolveAppAssetUrl(request.url, roots);
    if (!safePath) {
      return new Response("Forbidden", { status: 403 });
    }
    try {
      const data = await readFile(safePath);
      return new Response(data, {
        status: 200,
        headers: {
          "Content-Type": mimeTypeForPath(safePath),
          "Cache-Control": "no-store"
        }
      });
    } catch {
      return new Response("Not Found", { status: 404 });
    }
  });
}

function registerMediaProtocol(roots: AppRoots): void {
  const STREAM_CHUNK = 256 * 1024;
  protocol.handle("app-media", async (request) => {
    try {
      const parsed = new URL(request.url);
      const rawPath = parsed.searchParams.get("path");
      if (!rawPath) return new Response("Bad Request", { status: 400 });
      const resolved = path.resolve(rawPath);
      const ext = path.extname(resolved).toLowerCase();
      if (![".mp4", ".mkv", ".mov", ".webm"].includes(ext)) {
        return new Response("Forbidden", { status: 403 });
      }
      const inWorkspace =
        isPathInside(resolved, roots.workspaceRoot) || isPathInside(resolved, roots.outputRoot);
      if (!isAllowedMediaFile(resolved) && !inWorkspace) {
        return new Response("Forbidden", { status: 403 });
      }

      const fileStat = await stat(resolved);
      const total = fileStat.size;
      const mime =
        ext === ".webm" ? "video/webm" : ext === ".mov" ? "video/quicktime" : ext === ".mkv" ? "video/x-matroska" : "video/mp4";

      if (request.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: {
            "Content-Type": mime,
            "Accept-Ranges": "bytes",
            "Content-Length": String(total),
            "Cache-Control": "no-store"
          }
        });
      }

      if (total === 0) {
        return new Response(null, {
          status: 200,
          headers: {
            "Content-Type": mime,
            "Accept-Ranges": "bytes",
            "Content-Length": "0",
            "Cache-Control": "no-store"
          }
        });
      }

      const rangeHeader = request.headers.get("range");
      let start = 0;
      let end = total - 1;
      let status = 200;

      if (rangeHeader) {
        const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/i);
        if (!match || (!match[1] && !match[2])) {
          return new Response(null, {
            status: 416,
            headers: { "Content-Range": `bytes */${total}` }
          });
        }
        if (!match[1] && match[2]) {
          const suffix = Number(match[2]);
          if (!Number.isFinite(suffix) || suffix <= 0) {
            return new Response(null, {
              status: 416,
              headers: { "Content-Range": `bytes */${total}` }
            });
          }
          start = Math.max(0, total - suffix);
          end = total - 1;
        } else {
          start = Number(match[1]);
          end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
        }
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || start > end) {
          return new Response(null, {
            status: 416,
            headers: { "Content-Range": `bytes */${total}` }
          });
        }
        status = 206;
      }

      const contentLength = end - start + 1;
      const handle = await fsOpen(resolved, "r");
      let offset = start;
      let remaining = contentLength;
      let closed = false;

      const closeHandle = async () => {
        if (closed) return;
        closed = true;
        try {
          await handle.close();
        } catch {
          // ignore double-close
        }
      };

      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (remaining <= 0) {
            await closeHandle();
            controller.close();
            return;
          }
          try {
            const toRead = Math.min(STREAM_CHUNK, remaining);
            const buf = Buffer.allocUnsafe(toRead);
            const { bytesRead } = await handle.read(buf, 0, toRead, offset);
            if (bytesRead <= 0) {
              await closeHandle();
              controller.close();
              return;
            }
            offset += bytesRead;
            remaining -= bytesRead;
            controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, bytesRead));
            if (remaining <= 0) {
              await closeHandle();
              controller.close();
            }
          } catch (err) {
            await closeHandle();
            controller.error(err);
          }
        },
        async cancel() {
          remaining = 0;
          await closeHandle();
        }
      });

      return new Response(stream, {
        status,
        headers: {
          "Content-Type": mime,
          "Accept-Ranges": "bytes",
          "Content-Length": String(contentLength),
          "Cache-Control": "no-store",
          ...(status === 206 ? { "Content-Range": `bytes ${start}-${end}/${total}` } : {})
        }
      });
    } catch {
      return new Response("Not Found", { status: 404 });
    }
  });
}

function createMainWindow(roots: AppRoots): BrowserWindow {
  const preloadPath = path.join(__dirname, "preload.cjs");
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    show: !isSmokeTest,
    backgroundColor: "#141619",
    title: "osu!türkiye Replay Studio",
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, targetUrl) => {
    const devUrl = !isSmokeTest ? process.env.VITE_DEV_SERVER_URL : undefined;
    try {
      const parsed = new URL(targetUrl);
      if (devUrl) {
        const devOrigin = new URL(devUrl).origin;
        if (parsed.origin === devOrigin) return;
      } else if (parsed.protocol === "file:") {
        return;
      }
    } catch {
      // deny invalid URLs
    }
    event.preventDefault();
  });

  if (isSmokeTest) {
    const safetyTimer = setTimeout(() => {
      console.error("SMOKE_ERROR:Smoke test timed out after 30s");
      app.exit(1);
    }, 30_000);

    win.webContents.once("did-finish-load", async () => {
      let smokeTmpDir: string | null = null;
      try {
        smokeTmpDir = await mkdtemp(path.join(os.tmpdir(), "osu-studio-smoke-"));
        const smokeOsuContent = [
          "osu file format v14",
          "",
          "[General]",
          "AudioFilename: song.mp3",
          "Mode: 0",
          "",
          "[Metadata]",
          "Title:Smoke Anthem",
          "Artist:Camellia",
          "Creator:Mapper",
          "Version:Extreme",
          "BeatmapID:123456",
          "BeatmapSetID:654321",
          "",
          "[Difficulty]",
          "HPDrainRate:6",
          "CircleSize:4",
          "OverallDifficulty:9",
          "ApproachRate:9",
          "SliderMultiplier:1.4",
          "SliderTickRate:1",
          "",
          "[TimingPoints]",
          "0,300,4,2,1,60,1,0",
          "",
          "[HitObjects]",
          ...Array.from({ length: 16 }, (_, i) => {
            const x = 100 + (i % 4) * 80;
            const y = 120 + Math.floor(i / 4) * 60;
            const t = 1000 + i * 180;
            return i % 4 === 3
              ? `${x},${y},${t},2,0,L|${x + 100}:${y},1,100`
              : `${x},${y},${t},1,0,0:0:0:0:`;
          }),
          ""
        ].join("\n");
        const smokeOsuPath = path.join(smokeTmpDir, "smoke.osu");
        const smokeOsuBuf = Buffer.from(smokeOsuContent, "utf8");
        await writeFile(smokeOsuPath, smokeOsuBuf);
        const smokeOsuMd5 = crypto.createHash("md5").update(smokeOsuBuf).digest("hex");
        const smokeOsrPath = path.join(smokeTmpDir, "smoke.osr");
        await writeFile(
          smokeOsrPath,
          serializeOsrBuffer({
            gameMode: 0,
            gameVersion: 20240101,
            beatmapMd5: smokeOsuMd5,
            playerName: "SmokeTestPlayer",
            n300: 15,
            n100: 1,
            n50: 0,
            nMiss: 0,
            maxCombo: 20,
            totalScore: 250_000,
            modsBitmask: 74
          })
        );

        const settings = await loadSettings(roots);
        const runtimeChecks = {
          isPackaged: roots.isPackaged,
          platform: process.platform,
          dataRoot: roots.dataRoot,
          danserRuntimeDir: roots.danserRuntimeDir,
          cwd: process.cwd(),
          danserBinPath: settings.danserBinPath,
          danserExists: await fileExists(settings.danserBinPath),
          ffmpegBinPath: settings.ffmpegBinPath,
          ffmpegExists: await fileExists(settings.ffmpegBinPath),
          ffprobeBinPath: settings.ffprobeBinPath,
          ffprobeExists: await fileExists(settings.ffprobeBinPath),
          renderConfigPath: settings.renderConfigPath,
          renderConfigExists: await fileExists(settings.renderConfigPath),
          pythonBinPath: settings.pythonBinPath ?? roots.pythonBinPath,
          pythonBinExists: await fileExists(settings.pythonBinPath ?? roots.pythonBinPath),
          pyRenderersDir: settings.pyRenderersDir ?? roots.pyRenderersDir,
          pyRenderersExists:
            (await fileExists(settings.pythonBinPath ?? roots.pythonBinPath)) &&
            Boolean(
              (await fileExists(
                path.join(settings.pyRenderersDir ?? roots.pyRenderersDir, "osu-taiko-renderer", "osu_taiko_renderer", "cli.py")
              )) &&
              (await fileExists(
                path.join(settings.pyRenderersDir ?? roots.pyRenderersDir, "osu-catch-renderer", "osu_catch_renderer", "cli.py")
              )) &&
              (await fileExists(
                path.join(settings.pyRenderersDir ?? roots.pyRenderersDir, "osu-mania-renderer", "osu_mania_renderer_v2", "cli.py")
              ))
            ),
          wasmPath: process.env.OSU_PP_WASM_PATH ?? roots.wasmPath
        };

        const result = await win.webContents.executeJavaScript(
          `(async () => {
            const nodeRequireUndefined = typeof window.require === "undefined";
            const status = await window.osuStudio.bootstrap.getStatus();
            const templates = await window.osuStudio.templates.list();
            const hudTemplate = await window.osuStudio.templates.get("hud_default");
            const thumbTemplate = await window.osuStudio.templates.get("thumbnail_default");
            const resolved = await window.osuStudio.osu.resolveReplay({
              replayPath: ${JSON.stringify(smokeOsrPath)},
              osuFilePath: ${JSON.stringify(smokeOsuPath)},
              ppRulesetMode: "auto"
            });
            const mockContext = {
              player: {
                userId: 7562902,
                username: "SmokeTestPlayer",
                avatarPath: null,
                countryCode: "TR",
                globalRank: 42,
                countryRank: 1
              },
              beatmap: {
                md5: "00000000000000000000000000000000",
                beatmapId: 123456,
                beatmapSetId: 654321,
                artist: "Camellia",
                title: "Smoke Test Anthem",
                version: "Extreme",
                creator: "Mapper",
                backgroundPath: null,
                starRating: resolved.context.beatmap.starRating,
                osuFilePath: "smoke.osu"
              },
              score: {
                mods: ["EZ", "HD", "DT"],
                modsBitmask: 74,
                accuracy: 99.12,
                pp: resolved.context.score.pp,
                maxCombo: 1420,
                n300: 1000,
                n100: 12,
                n50: 0,
                nMiss: 0,
                grade: "SH",
                totalScore: 42000000,
                ppEngine: resolved.context.score.ppEngine,
                ruleset: resolved.context.score.ruleset
              },
              custom: {
                message: "EZHDDT TOPPLAY?",
                skinPath: null,
                profileOverride: null
              }
            };
            const preview = await window.osuStudio.composer.renderPreview({
              template: hudTemplate,
              context: mockContext,
              format: "png"
            });
            const thumbPreview = await window.osuStudio.composer.renderPreview({
              template: thumbTemplate,
              context: mockContext,
              format: "webp"
            });
            return {
              ok: true,
              nodeRequireUndefined,
              bootstrapOk: Boolean(status && status.ok),
              templateCount: templates.length,
              templateIds: templates.map((t) => t.id),
              ppEngine: resolved.context.score.ppEngine,
              ppRuleset: resolved.context.score.ruleset,
              resolvedPp: resolved.context.score.pp,
              resolvedStarRating: resolved.context.beatmap.starRating,
              previewWidth: preview.width,
              previewHeight: preview.height,
              previewHasAlpha: preview.hasAlpha,
              previewDataUrl: preview.dataUrl,
              thumbnailWidth: thumbPreview.width,
              thumbnailHeight: thumbPreview.height,
              thumbnailIsWebp: thumbPreview.dataUrl.startsWith("data:image/webp;base64,")
            };
          })()`
        );
        await rm(smokeTmpDir, { recursive: true, force: true }).catch(() => {});
        clearTimeout(safetyTimer);
        await writeSmokeOutput({ ...result, runtime: runtimeChecks }, false);
        app.exit(0);
      } catch (err) {
        if (smokeTmpDir) {
          await rm(smokeTmpDir, { recursive: true, force: true }).catch(() => {});
        }
        clearTimeout(safetyTimer);
        await writeSmokeOutput(
          { ok: false, error: err instanceof Error ? err.stack || err.message : String(err) },
          true
        );
        app.exit(1);
      }
    });

    win.webContents.once("did-fail-load", (_ev, code, desc) => {
      clearTimeout(safetyTimer);
      void writeSmokeOutput({ ok: false, error: `did-fail-load ${code} ${desc}` }, true).finally(() =>
        app.exit(1)
      );
    });
  }

  const loadFailure = (err: unknown): void => {
    const message = err instanceof Error ? err.message : String(err);
    console.error("Arayüz yüklenemedi:", err);
    dialog.showErrorBox("Arayüz yüklenemedi", message);
  };

  const devUrl = !isSmokeTest ? process.env.VITE_DEV_SERVER_URL : undefined;
  if (devUrl) {
    win.loadURL(devUrl).catch(loadFailure);
  } else {
    win.loadFile(path.join(roots.desktopRoot, "dist", "index.html")).catch(loadFailure);
  }

  return win;
}

const hasSingleInstanceLock = isSmokeTest ? true : app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const target = mainWindowRef && !mainWindowRef.isDestroyed()
      ? mainWindowRef
      : BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
    if (target) {
      if (target.isMinimized()) target.restore();
      target.show();
      target.focus();
    }
  });

  app
    .whenReady()
    .then(async () => {
      const roots = getAppRoots({
        isPackaged: app.isPackaged,
        appPath: app.getAppPath(),
        userDataPath: app.getPath("userData")
      });
      await ensureAppRuntimeLayout(roots);
      registerAssetProtocol(roots);
      registerMediaProtocol(roots);
      activeQueueRef = registerIpcHandlers(roots).queue;
      mainWindowRef = createMainWindow(roots);

      app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          mainWindowRef = createMainWindow(roots);
        }
      });
    })
    .catch((err) => {
      console.error("Uygulama başlatma hatası:", err);
      dialog.showErrorBox(
        "Başlatma hatası",
        err instanceof Error ? err.message : String(err)
      );
    });
}

app.on("before-quit", (event) => {
  if (shutdownCompleted || !activeQueueRef) {
    return;
  }
  event.preventDefault();
  if (shutdownInProgress) {
    return;
  }
  shutdownInProgress = true;
  void activeQueueRef
    .shutdown(5000)
    .catch(() => {})
    .finally(() => {
      shutdownCompleted = true;
      app.quit();
    });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
