import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import dns from "node:dns";
import { createWriteStream, existsSync } from "node:fs";
import { chmod, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import AdmZip from "adm-zip";
import { isPathInside, loadSettings, type AppRoots } from "./paths.js";
import manifestJson from "./deps-manifest.json";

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

interface ManifestAsset {
  url: string;
  sha256: string;
  sizeBytes: number;
  archiveType: "zip" | "tar.xz" | "tar.gz";
  targetSubdir: string;
  extractMode: "ffmpeg_bins" | "danser_flatten" | "py_bundle";
  verifyRelPath: string;
}

interface ManifestComponent {
  label: string;
  description: string;
  required: boolean;
  version: string;
  platforms: Record<string, ManifestAsset>;
}

interface Manifest {
  schemaVersion: number;
  components: Record<DependencyId, ManifestComponent>;
}

interface InstalledMarker {
  version?: string;
  sha256?: string;
  installedAt?: string;
}

const manifest = manifestJson as unknown as Manifest;
const KNOWN_IDS: readonly DependencyId[] = ["ffmpeg", "danser", "py-renderers"];
const MAX_ZIP_ENTRIES = 15_000;
const MAX_UNCOMPRESSED_BYTES = 1_073_741_824; // 1 GiB
const PROGRESS_THROTTLE_MS = 150;

const PY_RENDERER_MARKERS = [
  ["py-renderers", "osu-taiko-renderer", "osu_taiko_renderer"],
  ["py-renderers", "osu-catch-renderer", "osu_catch_renderer"],
  ["py-renderers", "osu-mania-renderer", "osu_mania_renderer_v2"]
] as const;

function currentPlatformKey(): string {
  return `${process.platform}-${process.arch}`;
}

function defaultVerifyRelPath(id: DependencyId, platformKey: string): string {
  const isWin = platformKey.startsWith("win32");
  if (id === "ffmpeg") return isWin ? "ffmpeg/ffmpeg.exe" : "ffmpeg/ffmpeg";
  if (id === "danser") return isWin ? "danser/danser-cli.exe" : "danser/danser-cli";
  return isWin ? "py-runtime/python.exe" : "py-runtime/bin/python3";
}

function hasComponentUnderRoot(rootDir: string, id: DependencyId, verifyRelPath: string): boolean {
  const relSegments = verifyRelPath.split("/").filter(Boolean);
  const mainPath = path.join(rootDir, ...relSegments);
  if (!existsSync(mainPath)) return false;

  if (id === "ffmpeg") {
    const ffprobeName = verifyRelPath.endsWith(".exe") ? "ffprobe.exe" : "ffprobe";
    if (!existsSync(path.join(path.dirname(mainPath), ffprobeName))) return false;
  }
  if (id === "py-renderers") {
    return PY_RENDERER_MARKERS.every((segs) => existsSync(path.join(rootDir, ...segs)));
  }
  return true;
}

async function readInstalledMarker(dirPath: string): Promise<InstalledMarker | null> {
  try {
    const raw = JSON.parse(await readFile(path.join(dirPath, ".installed.json"), "utf8")) as InstalledMarker;
    return raw && typeof raw === "object" ? raw : null;
  } catch {
    return null;
  }
}

async function writeInstalledMarker(dirPath: string, version: string, sha256: string): Promise<void> {
  await mkdir(dirPath, { recursive: true });
  const payload: InstalledMarker = { version, sha256, installedAt: new Date().toISOString() };
  await writeFile(path.join(dirPath, ".installed.json"), JSON.stringify(payload, null, 2), "utf8");
}

function markerDirFor(binRoot: string, id: DependencyId): string {
  if (id === "ffmpeg") return path.join(binRoot, "ffmpeg");
  if (id === "danser") return path.join(binRoot, "danser");
  return path.join(binRoot, "py-runtime");
}

export async function getDependenciesStatus(
  roots: AppRoots,
  platformKey: string = currentPlatformKey()
): Promise<DependenciesStatus> {
  const components: DependencyComponentStatus[] = [];

  for (const id of KNOWN_IDS) {
    const comp = manifest.components[id];
    if (!comp) continue;
    const asset = comp.platforms[platformKey];
    const verifyRel = asset?.verifyRelPath ?? defaultVerifyRelPath(id, platformKey);

    let source: "user_bin" | "bundled" | "missing" = "missing";
    let installRoot = roots.binRoot;
    if (hasComponentUnderRoot(roots.binRoot, id, verifyRel)) {
      source = "user_bin";
      installRoot = roots.binRoot;
    } else if (
      roots.bundledBinRoot !== roots.binRoot &&
      hasComponentUnderRoot(roots.bundledBinRoot, id, verifyRel)
    ) {
      source = "bundled";
      installRoot = roots.bundledBinRoot;
    }

    const installed = source !== "missing";
    const mDir = markerDirFor(installRoot, id);
    const marker = installed ? await readInstalledMarker(mDir) : null;

    components.push({
      id,
      label: comp.label,
      description: comp.description,
      required: comp.required,
      installed,
      availableForPlatform: Boolean(asset),
      installedVersion: marker?.version ?? (installed ? (source === "bundled" ? "bundled" : comp.version) : null),
      targetVersion: comp.version,
      sizeBytes: asset?.sizeBytes ?? 0,
      installPath: mDir,
      source
    });
  }

  const ready = components.every((c) => !c.required || c.installed);
  return {
    ready,
    platformKey,
    binRoot: roots.binRoot,
    components
  };
}

async function downloadAndHashFile(
  url: string,
  destPath: string,
  expectedSize: number,
  signal: AbortSignal,
  onTick: (bytesDownloaded: number, totalBytes: number, speedBps: number) => void
): Promise<string> {
  try {
    dns.setDefaultResultOrder("ipv4first");
  } catch {
    // ignore
  }

  const res = await fetch(url, {
    redirect: "follow",
    signal,
    headers: { "User-Agent": "osu-turkiye-replay-studio" }
  });
  if (!res.ok) {
    throw new Error(`İndirme başarısız (HTTP ${res.status}): ${url}`);
  }
  if (!res.body) {
    throw new Error("İndirme yanıtı gövde içermiyor.");
  }

  const headerLen = Number(res.headers.get("content-length") ?? "0");
  const totalBytes = Number.isFinite(headerLen) && headerLen > 0 ? headerLen : expectedSize;

  await mkdir(path.dirname(destPath), { recursive: true });
  const ws = createWriteStream(destPath);
  const hash = createHash("sha256");
  const reader = res.body.getReader();

  let downloaded = 0;
  const startedAt = Date.now();
  let lastEmit = 0;

  try {
    for (;;) {
      if (signal.aborted) {
        throw new Error("İndirme iptal edildi.");
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      hash.update(value);
      downloaded += value.byteLength;
      if (!ws.write(value)) {
        await new Promise<void>((resolve, reject) => {
          const onDrain = () => {
            ws.off("error", onErr);
            resolve();
          };
          const onErr = (err: Error) => {
            ws.off("drain", onDrain);
            reject(err);
          };
          ws.once("drain", onDrain);
          ws.once("error", onErr);
        });
      }

      const now = Date.now();
      if (now - lastEmit >= PROGRESS_THROTTLE_MS) {
        lastEmit = now;
        const elapsedSec = Math.max(0.05, (now - startedAt) / 1000);
        onTick(downloaded, totalBytes, downloaded / elapsedSec);
      }
    }

    await new Promise<void>((resolve, reject) => {
      ws.end(() => resolve());
      ws.once("error", reject);
    });

    const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
    onTick(downloaded, totalBytes || downloaded, downloaded / elapsedSec);
    return hash.digest("hex");
  } catch (err) {
    ws.destroy();
    await reader.cancel().catch(() => {});
    throw err;
  }
}

async function extractZipSafe(zipPath: string, extractDir: string, signal: AbortSignal): Promise<void> {
  await mkdir(extractDir, { recursive: true });
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error(`Arşiv dosya sayısı sınırını (${MAX_ZIP_ENTRIES}) aşıyor.`);
  }

  let totalBytes = 0;
  for (const entry of entries) {
    if (signal.aborted) throw new Error("Çıkarma işlemi iptal edildi.");
    if (entry.isDirectory) continue;

    const normalized = entry.entryName.replace(/\\/g, "/").replace(/^\/+/, "");
    const segments = normalized.split("/").filter((s) => s.length > 0 && s !== ".");
    if (segments.length === 0 || segments.includes("..")) continue;

    const dest = path.resolve(extractDir, ...segments);
    if (!isPathInside(dest, extractDir)) {
      throw new Error(`Güvensiz arşiv yolu engellendi: ${entry.entryName}`);
    }

    const data = entry.getData();
    totalBytes += data.length;
    if (totalBytes > MAX_UNCOMPRESSED_BYTES) {
      throw new Error("Arşiv açılmış boyut sınırını (1 GB) aşıyor.");
    }

    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, data);
  }
}

async function extractTarSafe(
  tarPath: string,
  extractDir: string,
  archiveType: "tar.xz" | "tar.gz",
  signal: AbortSignal
): Promise<void> {
  await mkdir(extractDir, { recursive: true });
  const flag = archiveType === "tar.xz" ? "-xJf" : "-xzf";
  await new Promise<void>((resolve, reject) => {
    const child = spawn("tar", [flag, tarPath, "-C", extractDir], {
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });
    const onAbort = () => {
      try {
        child.kill();
      } catch {
        // ignore
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", (err) => {
      signal.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code) => {
      signal.removeEventListener("abort", onAbort);
      if (signal.aborted) {
        reject(new Error("Çıkarma işlemi iptal edildi."));
        return;
      }
      if (code === 0) resolve();
      else reject(new Error(`tar çıkış kodu ${code}: ${stderr.trim()}`));
    });
  });
}

async function findFilesRecursive(dir: string, targetNames: ReadonlySet<string>): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const walk = async (cur: string): Promise<void> => {
    const entries = await readdir(cur, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (targetNames.has(lower) && !found.has(lower)) {
          found.set(lower, full);
        }
      }
    }
  };
  await walk(dir);
  return found;
}

async function swapDirectoryAtomic(stageDir: string, targetDir: string): Promise<void> {
  await mkdir(path.dirname(targetDir), { recursive: true });
  const backupDir = `${targetDir}.bak-${randomUUID().slice(0, 8)}`;
  const hadPrevious = existsSync(targetDir);
  if (hadPrevious) {
    await rename(targetDir, backupDir);
  }
  try {
    await rename(stageDir, targetDir);
  } catch (err) {
    if (hadPrevious && existsSync(backupDir) && !existsSync(targetDir)) {
      await rename(backupDir, targetDir).catch(() => {});
    }
    throw err;
  }
  if (hadPrevious) {
    await rm(backupDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function installExtractedComponent(
  id: DependencyId,
  asset: ManifestAsset,
  version: string,
  extractDir: string,
  roots: AppRoots
): Promise<void> {
  const isWin = process.platform === "win32";
  await mkdir(roots.binRoot, { recursive: true });

  if (asset.extractMode === "ffmpeg_bins") {
    const ffmpegName = isWin ? "ffmpeg.exe" : "ffmpeg";
    const ffprobeName = isWin ? "ffprobe.exe" : "ffprobe";
    const located = await findFilesRecursive(extractDir, new Set([ffmpegName, ffprobeName]));
    const ffmpegSrc = located.get(ffmpegName);
    const ffprobeSrc = located.get(ffprobeName);
    if (!ffmpegSrc || !ffprobeSrc) {
      throw new Error(`FFmpeg arşivinde ${ffmpegName} veya ${ffprobeName} bulunamadı.`);
    }

    const stageTarget = path.join(roots.binRoot, `ffmpeg.stage-${randomUUID().slice(0, 8)}`);
    await mkdir(stageTarget, { recursive: true });
    await copyFile(ffmpegSrc, path.join(stageTarget, ffmpegName));
    await copyFile(ffprobeSrc, path.join(stageTarget, ffprobeName));
    if (!isWin) {
      await chmod(path.join(stageTarget, ffmpegName), 0o755).catch(() => {});
      await chmod(path.join(stageTarget, ffprobeName), 0o755).catch(() => {});
    }
    await writeInstalledMarker(stageTarget, version, asset.sha256);
    await swapDirectoryAtomic(stageTarget, path.join(roots.binRoot, "ffmpeg"));
    return;
  }

  if (asset.extractMode === "danser_flatten") {
    const topEntries = await readdir(extractDir, { withFileTypes: true });
    let sourceRoot = extractDir;
    if (topEntries.length === 1 && topEntries[0].isDirectory()) {
      sourceRoot = path.join(extractDir, topEntries[0].name);
    }

    const targetDir = path.join(roots.binRoot, "danser");
    const existingSettings = path.join(targetDir, "settings");
    const stageTarget = path.join(roots.binRoot, `danser.stage-${randomUUID().slice(0, 8)}`);
    await rename(sourceRoot, stageTarget);

    // Preserve user's existing danser settings directory if upgrading/repairing.
    if (existsSync(existingSettings) && !existsSync(path.join(stageTarget, "settings"))) {
      await rename(existingSettings, path.join(stageTarget, "settings")).catch(() => {});
    }

    const cliName = isWin ? "danser-cli.exe" : "danser-cli";
    const cliPath = path.join(stageTarget, cliName);
    if (!existsSync(cliPath)) {
      await rm(stageTarget, { recursive: true, force: true }).catch(() => {});
      throw new Error(`danser arşivinde ${cliName} bulunamadı.`);
    }
    if (!isWin) {
      await chmod(cliPath, 0o755).catch(() => {});
      const guiBin = path.join(stageTarget, "danser");
      if (existsSync(guiBin)) await chmod(guiBin, 0o755).catch(() => {});
    }

    // Probe CLI flags to write local capabilities.json
    const probe = spawnSync(cliPath, ["-h"], {
      cwd: stageTarget,
      env: isWin
        ? process.env
        : {
            ...process.env,
            LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH
              ? `${stageTarget}:${process.env.LD_LIBRARY_PATH}`
              : stageTarget
          },
      encoding: "utf8",
      windowsHide: true,
      timeout: 15_000
    });
    const helpOutput = `${probe.stdout ?? ""}\n${probe.stderr ?? ""}`;
    const supportedFlags = [...new Set(helpOutput.match(/-[a-zA-Z][a-zA-Z0-9_-]*/g) ?? [])];
    await writeFile(
      path.join(stageTarget, "capabilities.json"),
      JSON.stringify(
        {
          probedAt: new Date().toISOString(),
          binaryPath: cliName,
          supportedFlags,
          hasSettings: helpOutput.includes("-settings"),
          hasReplay: helpOutput.includes("-replay"),
          hasOut: helpOutput.includes("-out"),
          hasRecord: helpOutput.includes("-record")
        },
        null,
        2
      ),
      "utf8"
    );

    await writeInstalledMarker(stageTarget, version, asset.sha256);
    await swapDirectoryAtomic(stageTarget, targetDir);
    return;
  }

  if (asset.extractMode === "py_bundle") {
    const srcPyRuntime = path.join(extractDir, "py-runtime");
    const srcPyRenderers = path.join(extractDir, "py-renderers");
    if (!existsSync(srcPyRuntime) || !existsSync(srcPyRenderers)) {
      throw new Error("Python renderer paketinde py-runtime veya py-renderers dizini bulunamadı.");
    }

    const stageRuntime = path.join(roots.binRoot, `py-runtime.stage-${randomUUID().slice(0, 8)}`);
    const stageRenderers = path.join(roots.binRoot, `py-renderers.stage-${randomUUID().slice(0, 8)}`);
    await rename(srcPyRuntime, stageRuntime);
    await rename(srcPyRenderers, stageRenderers);
    if (!isWin) {
      const py3 = path.join(stageRuntime, "bin", "python3");
      if (existsSync(py3)) await chmod(py3, 0o755).catch(() => {});
    }
    await writeInstalledMarker(stageRuntime, version, asset.sha256);
    await swapDirectoryAtomic(stageRuntime, path.join(roots.binRoot, "py-runtime"));
    await swapDirectoryAtomic(stageRenderers, path.join(roots.binRoot, "py-renderers"));
  }
}

export class DependencyManager {
  private activeAbort: AbortController | null = null;

  async status(roots: AppRoots): Promise<DependenciesStatus> {
    return getDependenciesStatus(roots);
  }

  cancel(): void {
    this.activeAbort?.abort();
  }

  async install(
    roots: AppRoots,
    componentIds: DependencyId[],
    onProgress?: (ev: DependencyProgressEvent) => void
  ): Promise<DependenciesStatus> {
    if (this.activeAbort) {
      throw new Error("Başka bir bileşen indirmesi zaten devam ediyor.");
    }

    const uniqueIds = [...new Set(componentIds)].filter((id): id is DependencyId =>
      KNOWN_IDS.includes(id)
    );
    if (uniqueIds.length === 0) {
      return this.status(roots);
    }

    const abort = new AbortController();
    this.activeAbort = abort;
    const platformKey = currentPlatformKey();

    try {
      for (const id of uniqueIds) {
        if (abort.signal.aborted) {
          throw new Error("İndirme iptal edildi.");
        }

        const comp = manifest.components[id];
        const asset = comp?.platforms[platformKey];
        if (!comp || !asset) {
          const msg = `${comp?.label ?? id} için ${platformKey} paketi henüz hazır değil.`;
          onProgress?.({
            componentId: id,
            phase: "error",
            bytesDownloaded: 0,
            totalBytes: 0,
            speedBps: 0,
            percent: 0,
            message: msg
          });
          throw new Error(msg);
        }

        const tmpDir = path.join(roots.workspaceRoot, "tmp-deps", `${id}-${randomUUID().slice(0, 8)}`);
        const archiveExt = asset.archiveType === "zip" ? ".zip" : `.${asset.archiveType}`;
        const archivePath = path.join(tmpDir, `${id}${archiveExt}`);
        const extractDir = path.join(tmpDir, "extract");

        try {
          await mkdir(tmpDir, { recursive: true });
          onProgress?.({
            componentId: id,
            phase: "downloading",
            bytesDownloaded: 0,
            totalBytes: asset.sizeBytes,
            speedBps: 0,
            percent: 0,
            message: `${comp.label} indiriliyor...`
          });

          const computedSha = await downloadAndHashFile(
            asset.url,
            archivePath,
            asset.sizeBytes,
            abort.signal,
            (bytesDownloaded, totalBytes, speedBps) => {
              const pct = totalBytes > 0 ? Math.min(99, Math.round((bytesDownloaded / totalBytes) * 100)) : 0;
              onProgress?.({
                componentId: id,
                phase: "downloading",
                bytesDownloaded,
                totalBytes,
                speedBps,
                percent: pct,
                message: `${comp.label} indiriliyor...`
              });
            }
          );

          onProgress?.({
            componentId: id,
            phase: "verifying",
            bytesDownloaded: asset.sizeBytes,
            totalBytes: asset.sizeBytes,
            speedBps: 0,
            percent: 99,
            message: "SHA-256 doğrulaması yapılıyor..."
          });

          if (computedSha.toLowerCase() !== asset.sha256.toLowerCase()) {
            throw new Error(
              `${comp.label} SHA-256 doğrulaması başarısız (beklenen ${asset.sha256.slice(0, 12)}..., alınan ${computedSha.slice(0, 12)}...).`
            );
          }

          onProgress?.({
            componentId: id,
            phase: "extracting",
            bytesDownloaded: asset.sizeBytes,
            totalBytes: asset.sizeBytes,
            speedBps: 0,
            percent: 99,
            message: `${comp.label} çıkarılıyor...`
          });

          if (asset.archiveType === "zip") {
            await extractZipSafe(archivePath, extractDir, abort.signal);
          } else {
            await extractTarSafe(archivePath, extractDir, asset.archiveType, abort.signal);
          }

          await installExtractedComponent(id, asset, comp.version, extractDir, roots);

          onProgress?.({
            componentId: id,
            phase: "done",
            bytesDownloaded: asset.sizeBytes,
            totalBytes: asset.sizeBytes,
            speedBps: 0,
            percent: 100,
            message: `${comp.label} hazır.`
          });
        } catch (err) {
          onProgress?.({
            componentId: id,
            phase: "error",
            bytesDownloaded: 0,
            totalBytes: asset.sizeBytes,
            speedBps: 0,
            percent: 0,
            message: err instanceof Error ? err.message : String(err)
          });
          throw err;
        } finally {
          await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
        }
      }

      // Refresh app-settings.json so migrated/new dataRoot/bin paths persist immediately.
      await loadSettings(roots).catch(() => {});
      return this.status(roots);
    } finally {
      this.activeAbort = null;
    }
  }
}
