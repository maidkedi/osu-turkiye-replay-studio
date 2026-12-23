import { spawn } from "node:child_process";
import crypto from "node:crypto";
import dns from "node:dns";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { resolveBeatmapFromOsuDb } from "./osu-db-reader.js";

// Prefer IPv4 on Windows networks where IPv6 connections hang before timing out.
try {
  dns.setDefaultResultOrder("ipv4first");
} catch {
  // Ignore on runtimes that do not support setDefaultResultOrder.
}

export type BeatmapLookupStage =
  | "osu_db"
  | "songs_scan"
  | "mirror_lookup"
  | "mirror_download";

export interface BeatmapLocatorOptions {
  osuSongsDir: string;
  cacheDir: string;
  indexFilePath?: string;
  mirrors?: readonly string[];
  md5LookupUrlTemplate?: string;
  beatmapSetIdHint?: number | null;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
  metadataTimeoutMs?: number;
  downloadTimeoutMs?: number;
  maxOszBytes?: number;
  concurrency?: number;
  onStage?: (stage: BeatmapLookupStage, message: string) => void;
  onWarning?: (warning: string) => void;
}

export interface Md5IndexEntry {
  mtimeMs: number;
  size: number;
  md5: string;
}

export interface Md5Index {
  files: Record<string, Md5IndexEntry>;
  md5ToPath: Record<string, string>;
}

export const DEFAULT_BEATMAP_MIRRORS: readonly string[] = [
  "https://osu.direct/api/d",
  "https://beatconnect.io/b",
  "https://catboy.best/d",
  "https://api.nerinyan.moe/d"
];

const DEFAULT_MIRRORS: readonly string[] = DEFAULT_BEATMAP_MIRRORS;

const DEFAULT_MD5_LOOKUP_TEMPLATES: readonly string[] = [
  "https://osu.direct/api/v2/md5/{md5}",
  "https://catboy.best/api/v2/md5/{md5}",
  "https://api.nerinyan.moe/search/by-hash/{md5}"
];

const INDEX_FILE_NAME = "beatmap-md5-index.json";
const MAX_SONGS_DEPTH = 2;
const DEFAULT_CONCURRENCY = 8;
const DEFAULT_METADATA_TIMEOUT_MS = 12_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_OSZ_BYTES = 150 * 1024 * 1024;
const WIN_CURL_PATH = "C:\\Windows\\System32\\curl.exe";

function normalizeMd5(md5: string): string {
  return md5.trim().toLowerCase();
}

function emptyIndex(): Md5Index {
  return { files: {}, md5ToPath: {} };
}

function resolveIndexPath(
  options: Pick<BeatmapLocatorOptions, "cacheDir" | "indexFilePath">
): string {
  if (options.indexFilePath && options.indexFilePath.trim().length > 0) {
    return options.indexFilePath.trim();
  }
  return path.join(options.cacheDir, INDEX_FILE_NAME);
}

function createHashMd5(buffer: Buffer): string {
  return crypto.createHash("md5").update(buffer).digest("hex");
}

function makeAbortError(message = "İşlem iptal edildi."): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function isAbortLikeError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError" || name === "TimeoutError";
}

function createRequestSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const boundedTimeout = Math.max(500, Math.trunc(timeoutMs));
  const timeoutSignal = AbortSignal.timeout(boundedTimeout);
  if (!externalSignal) {
    return timeoutSignal;
  }
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([timeoutSignal, externalSignal]);
  }
  const controller = new AbortController();
  const abortWith = (reason: unknown): void => {
    if (!controller.signal.aborted) {
      controller.abort(reason);
    }
  };
  if (externalSignal.aborted) {
    abortWith(externalSignal.reason);
    return controller.signal;
  }
  timeoutSignal.addEventListener("abort", () => abortWith(timeoutSignal.reason), { once: true });
  externalSignal.addEventListener("abort", () => abortWith(externalSignal.reason), { once: true });
  return controller.signal;
}

async function isFile(candidate: string): Promise<boolean> {
  try {
    const info = await stat(candidate);
    return info.isFile();
  } catch {
    return false;
  }
}

async function isDirectory(candidate: string): Promise<boolean> {
  try {
    const info = await stat(candidate);
    return info.isDirectory();
  } catch {
    return false;
  }
}

async function loadIndex(
  options: Pick<BeatmapLocatorOptions, "cacheDir" | "indexFilePath">
): Promise<Md5Index> {
  const target = resolveIndexPath(options);

  try {
    const raw = await readFile(target, "utf8");
    const parsed = JSON.parse(raw) as Partial<Md5Index>;

    const files: Record<string, Md5IndexEntry> = {};
    if (parsed.files && typeof parsed.files === "object") {
      for (const [key, value] of Object.entries(parsed.files)) {
        if (!value || typeof value !== "object") {
          continue;
        }

        const entry = value as Partial<Md5IndexEntry>;
        const mtimeMs = Number(entry.mtimeMs);
        const size = Number(entry.size);
        const md5 = typeof entry.md5 === "string" ? normalizeMd5(entry.md5) : "";

        if (!Number.isFinite(mtimeMs) || !Number.isFinite(size) || md5.length === 0) {
          continue;
        }

        files[key] = { mtimeMs, size, md5 };
      }
    }

    const md5ToPath: Record<string, string> = {};
    if (parsed.md5ToPath && typeof parsed.md5ToPath === "object") {
      for (const [key, value] of Object.entries(parsed.md5ToPath)) {
        if (typeof value !== "string" || value.length === 0) {
          continue;
        }

        const normalized = normalizeMd5(key);
        if (normalized.length === 0) {
          continue;
        }

        md5ToPath[normalized] = value;
      }
    }

    return { files, md5ToPath };
  } catch {
    return emptyIndex();
  }
}

async function saveIndex(
  index: Md5Index,
  options: Pick<BeatmapLocatorOptions, "cacheDir" | "indexFilePath">
): Promise<void> {
  let tmpPath: string | null = null;
  try {
    const target = resolveIndexPath(options);
    await mkdir(path.dirname(target), { recursive: true });
    tmpPath = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
    // Compact JSON keeps multi-thousand-map caches significantly smaller and faster to write.
    await writeFile(tmpPath, JSON.stringify(index), "utf8");
    await rename(tmpPath, target);
    tmpPath = null;
  } catch {
    if (tmpPath) {
      await rm(tmpPath, { force: true }).catch(() => {});
    }
    // Caching failures must never break the locator.
  }
}

function pruneIndex(index: Md5Index): Md5Index {
  const pruned: Md5Index = { files: {}, md5ToPath: {} };

  for (const [filePath, entry] of Object.entries(index.files)) {
    pruned.files[filePath] = entry;
    pruned.md5ToPath[entry.md5] = filePath;
  }

  return pruned;
}

async function listOsuFiles(
  directory: string,
  depth: number,
  out: string[],
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    throw makeAbortError();
  }

  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (signal?.aborted) {
      throw makeAbortError();
    }

    const full = path.join(directory, entry.name);

    if (entry.isFile()) {
      if (entry.name.toLowerCase().endsWith(".osu")) {
        out.push(full);
      }
      continue;
    }

    if (!entry.isDirectory() || depth <= 0) {
      continue;
    }

    await listOsuFiles(full, depth - 1, out, signal);
  }
}

async function collectOsuPaths(osuSongsDir: string, signal?: AbortSignal): Promise<string[]> {
  const direct: string[] = [];
  await listOsuFiles(osuSongsDir, MAX_SONGS_DEPTH, direct, signal);
  return direct;
}

async function fileMd5(filePath: string): Promise<string | null> {
  try {
    const buffer = await readFile(filePath);
    return createHashMd5(buffer);
  } catch {
    return null;
  }
}

export async function findBeatmapByMd5Local(
  md5: string,
  options: Pick<
    BeatmapLocatorOptions,
    "osuSongsDir" | "cacheDir" | "indexFilePath" | "concurrency" | "signal" | "onStage" | "onWarning"
  >
): Promise<string | null> {
  const targetMd5 = normalizeMd5(md5);
  if (targetMd5.length === 0) {
    return null;
  }

  if (options.signal?.aborted) {
    throw makeAbortError();
  }

  if (!(await isDirectory(options.osuSongsDir))) {
    options.onWarning?.(`Songs klasörü bulunamadı: ${options.osuSongsDir}`);
    return null;
  }

  // 1. Fast path: read osu!.db next to Songs/ (cached in memory by mtimeMs & size).
  options.onStage?.("osu_db", "osu!.db / Songs taranıyor...");
  const dbMatch = await resolveBeatmapFromOsuDb(targetMd5, options.osuSongsDir);
  if (dbMatch !== null) {
    return dbMatch;
  }

  if (options.signal?.aborted) {
    throw makeAbortError();
  }

  // 2. Fast path: check persistent JSON MD5 index cache without re-scanning Songs/.
  const index = await loadIndex(options);
  const cachedPath = index.md5ToPath[targetMd5];
  if (cachedPath && (await isFile(cachedPath))) {
    const cachedMd5 = await fileMd5(cachedPath);
    if (cachedMd5 !== null && cachedMd5 === targetMd5) {
      return cachedPath;
    }

    delete index.md5ToPath[targetMd5];
    delete index.files[cachedPath];
  }

  // 3. Fallback: bounded-parallel filesystem scan (.osu only) with early exit on first match.
  options.onStage?.("songs_scan", "osu!.db / Songs taranıyor...");
  const osuPaths = await collectOsuPaths(options.osuSongsDir, options.signal);
  const concurrency = Math.max(1, Math.min(32, Math.trunc(options.concurrency ?? DEFAULT_CONCURRENCY)));

  let cursor = 0;
  let indexDirty = false;
  let matchPath: string | null = null;

  const worker = async (): Promise<void> => {
    for (;;) {
      if (matchPath !== null) {
        return;
      }
      if (options.signal?.aborted) {
        throw makeAbortError();
      }
      const idx = cursor;
      cursor += 1;
      if (idx >= osuPaths.length) {
        return;
      }

      const osuPath = osuPaths[idx];
      let info;
      try {
        info = await stat(osuPath);
      } catch {
        continue;
      }

      if (!info.isFile() || matchPath !== null) {
        continue;
      }

      const cached = index.files[osuPath];
      let md5Value: string | null;

      if (
        cached !== undefined &&
        cached.mtimeMs === info.mtimeMs &&
        cached.size === info.size
      ) {
        md5Value = cached.md5;
      } else {
        md5Value = await fileMd5(osuPath);
        if (md5Value === null) {
          continue;
        }

        if (
          cached === undefined ||
          cached.md5 !== md5Value ||
          cached.mtimeMs !== info.mtimeMs ||
          cached.size !== info.size
        ) {
          index.files[osuPath] = {
            mtimeMs: info.mtimeMs,
            size: info.size,
            md5: md5Value
          };
          indexDirty = true;
        }
      }

      index.md5ToPath[md5Value] = osuPath;

      if (md5Value === targetMd5 && matchPath === null) {
        matchPath = osuPath;
        return;
      }
    }
  };

  const workerCount = Math.min(concurrency, Math.max(1, osuPaths.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (indexDirty) {
    await saveIndex(pruneIndex(index), options);
  }

  return matchPath;
}

function safeJoin(baseDir: string, entryName: string): string | null {
  const normalized = entryName.replace(/\\/g, "/").trim();
  if (normalized.length === 0) {
    return null;
  }

  const targetRoot = path.resolve(baseDir);
  const target = path.resolve(targetRoot, normalized);

  if (target === targetRoot) {
    return null;
  }

  const relative = path.relative(targetRoot, target);
  if (relative.length === 0) {
    return null;
  }

  if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)) {
    return null;
  }

  return target;
}

async function extractOsz(buffer: Buffer, destinationDir: string): Promise<string[]> {
  let zip: AdmZip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    return [];
  }

  const extracted: string[] = [];
  const entries = zip.getEntries();

  for (const entry of entries) {
    if (entry.isDirectory) {
      continue;
    }

    const target = safeJoin(destinationDir, entry.entryName);
    if (target === null) {
      continue;
    }

    let data: Buffer;
    try {
      data = entry.getData();
    } catch {
      continue;
    }

    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, data);
    extracted.push(target);
  }

  return extracted;
}

function extractSetId(payload: unknown): number | null {
  if (payload === null || typeof payload !== "object") {
    return null;
  }

  if (Array.isArray(payload)) {
    for (const item of payload) {
      const nested = extractSetId(item);
      if (nested !== null) return nested;
    }
    return null;
  }

  const record = payload as Record<string, unknown>;
  const candidates: unknown[] = [
    record.BeatmapSetID,
    record.ParentSetID,
    record.beatmapset_id,
    record.set_id
  ];

  for (const candidate of candidates) {
    if (typeof candidate === "number" && Number.isInteger(candidate) && candidate > 0) {
      return candidate;
    }

    if (typeof candidate === "string") {
      const parsed = Number.parseInt(candidate, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }

  return null;
}

function canUseWindowsCurlFallback(options: Pick<BeatmapLocatorOptions, "fetchFn">): boolean {
  return (
    options.fetchFn === undefined &&
    process.platform === "win32" &&
    existsSync(WIN_CURL_PATH)
  );
}

async function runCurlIpv4(
  args: readonly string[],
  signal?: AbortSignal
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(WIN_CURL_PATH, [...args], {
      shell: false,
      windowsHide: true
    });

    let stdout = "";
    let stderr = "";
    const onAbort = (): void => {
      try {
        child.kill();
      } catch {
        // ignore
      }
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        reject(makeAbortError());
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      resolve({ code, stdout, stderr });
    });
  });
}

async function fetchTextWithFallback(
  url: string,
  options: BeatmapLocatorOptions,
  timeoutMs: number
): Promise<string | null> {
  const fetcher = options.fetchFn ?? globalThis.fetch;
  if (typeof fetcher !== "function") {
    return null;
  }

  if (options.signal?.aborted) {
    throw makeAbortError();
  }

  try {
    const response = await fetcher(url, {
      headers: { accept: "application/json" },
      signal: createRequestSignal(timeoutMs, options.signal)
    });
    if (!response.ok) {
      return null;
    }
    return await response.text();
  } catch (err) {
    if (options.signal?.aborted) {
      throw makeAbortError();
    }
    if (!canUseWindowsCurlFallback(options)) {
      const reason = isAbortLikeError(err) ? "zaman aşımı" : err instanceof Error ? err.message : String(err);
      options.onWarning?.(`Mirror metadata isteği başarısız (${url}): ${reason}`);
      return null;
    }
  }

  // IPv4 curl.exe fallback for Windows environments where Node fetch/IPv6 stalls.
  const maxSecs = Math.max(1, Math.ceil(timeoutMs / 1000));
  try {
    const res = await runCurlIpv4(
      ["-4", "-fsSL", "--max-time", String(maxSecs), "-H", "Accept: application/json", url],
      options.signal
    );
    if (res.code === 0 && res.stdout.trim().length > 0) {
      return res.stdout;
    }
    return null;
  } catch {
    if (options.signal?.aborted) {
      throw makeAbortError();
    }
    return null;
  }
}

function isZipBuffer(buf: Buffer): boolean {
  return buf.byteLength >= 4 && buf[0] === 0x50 && buf[1] === 0x4b;
}

async function fetchBinaryWithFallback(
  url: string,
  options: BeatmapLocatorOptions,
  timeoutMs: number,
  maxBytes: number
): Promise<Buffer | null> {
  const fetcher = options.fetchFn ?? globalThis.fetch;
  if (typeof fetcher !== "function") {
    return null;
  }

  if (options.signal?.aborted) {
    throw makeAbortError();
  }

  // Deliberately avoid Readable.fromWeb() to prevent Windows IPv6/stream hangs.
  try {
    const response = await fetcher(url, {
      signal: createRequestSignal(timeoutMs, options.signal)
    });
    if (!response.ok) {
      return null;
    }

    const contentLengthHeader = response.headers?.get?.("content-length");
    if (contentLengthHeader) {
      const contentLength = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        options.onWarning?.(`Mirror dosyası boyut sınırını aşıyor (${url}): ${contentLength} bayt`);
        return null;
      }
    }

    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > maxBytes) {
      return null;
    }
    const buf = Buffer.from(arrayBuffer);
    if (!isZipBuffer(buf)) {
      options.onWarning?.(`Mirror geçersiz arşiv döndürdü (${url}). Sıradaki mirror deneniyor.`);
      return null;
    }
    return buf;
  } catch (err) {
    if (options.signal?.aborted) {
      throw makeAbortError();
    }
    if (!canUseWindowsCurlFallback(options)) {
      const reason = isAbortLikeError(err) ? "zaman aşımı" : err instanceof Error ? err.message : String(err);
      options.onWarning?.(`Mirror indirme başarısız (${url}): ${reason}`);
      return null;
    }
  }

  // IPv4 curl.exe fallback writing to a temp file and reading cleanly as Buffer.
  const maxSecs = Math.max(1, Math.ceil(timeoutMs / 1000));
  const tmpFile = path.join(os.tmpdir(), `osu-mirror-${crypto.randomBytes(6).toString("hex")}.osz`);
  try {
    const res = await runCurlIpv4(
      ["-4", "-fSL", "--max-time", String(maxSecs), "-o", tmpFile, url],
      options.signal
    );
    if (res.code !== 0) {
      return null;
    }
    const info = await stat(tmpFile);
    if (!info.isFile() || info.size === 0 || info.size > maxBytes) {
      return null;
    }
    const buf = await readFile(tmpFile);
    return isZipBuffer(buf) ? buf : null;
  } catch {
    if (options.signal?.aborted) {
      throw makeAbortError();
    }
    return null;
  } finally {
    await rm(tmpFile, { force: true }).catch(() => {});
  }
}

async function resolveSetId(options: BeatmapLocatorOptions, targetMd5: string): Promise<number | null> {
  const hint = options.beatmapSetIdHint;
  if (typeof hint === "number" && Number.isInteger(hint) && hint > 0) {
    return hint;
  }

  if (typeof hint === "string") {
    const parsed = Number.parseInt(hint, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }

  const templates = options.md5LookupUrlTemplate
    ? [options.md5LookupUrlTemplate]
    : DEFAULT_MD5_LOOKUP_TEMPLATES;
  const metadataTimeoutMs = options.metadataTimeoutMs ?? DEFAULT_METADATA_TIMEOUT_MS;

  for (const template of templates) {
    const url = template.replace("{md5}", encodeURIComponent(targetMd5));
    const text = await fetchTextWithFallback(url, options, metadataTimeoutMs);
    if (!text || text.trim().length === 0) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }

    const setId = extractSetId(parsed);
    if (setId !== null) {
      return setId;
    }
  }

  return null;
}

async function indexExtractedFiles(
  files: readonly string[],
  targetMd5: string,
  options: Pick<BeatmapLocatorOptions, "osuSongsDir" | "cacheDir" | "indexFilePath">
): Promise<string | null> {
  const index = await loadIndex(options);
  let matchPath: string | null = null;
  let dirty = false;

  for (const filePath of files) {
    const md5Value = await fileMd5(filePath);
    if (md5Value === null) {
      continue;
    }

    let info;
    try {
      info = await stat(filePath);
    } catch {
      continue;
    }

    const cached = index.files[filePath];
    if (
      cached === undefined ||
      cached.md5 !== md5Value ||
      cached.mtimeMs !== info.mtimeMs ||
      cached.size !== info.size
    ) {
      index.files[filePath] = { mtimeMs: info.mtimeMs, size: info.size, md5: md5Value };
      dirty = true;
    }

    index.md5ToPath[md5Value] = filePath;

    if (matchPath === null && md5Value === targetMd5) {
      matchPath = filePath;
    }
  }

  if (dirty) {
    await saveIndex(pruneIndex(index), options);
  }

  return matchPath;
}

export async function downloadBeatmapByMd5FromMirror(
  md5: string,
  options: BeatmapLocatorOptions
): Promise<string | null> {
  const targetMd5 = normalizeMd5(md5);
  if (targetMd5.length === 0) {
    return null;
  }

  if (options.signal?.aborted) {
    throw makeAbortError();
  }

  options.onStage?.("mirror_lookup", "Mirror'dan harita indiriliyor...");
  const setId = await resolveSetId(options, targetMd5);
  if (setId === null) {
    options.onWarning?.(`Mirror üzerinden beatmap (md5: ${targetMd5.slice(0, 8)}…) bulunamadı.`);
    return null;
  }

  const mirrors = options.mirrors ?? DEFAULT_MIRRORS;
  const downloadTimeoutMs = options.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
  const maxOszBytes = options.maxOszBytes ?? DEFAULT_MAX_OSZ_BYTES;
  const destinationDir = path.join(options.osuSongsDir, String(setId));

  for (const mirror of mirrors) {
    if (typeof mirror !== "string" || mirror.trim().length === 0) {
      continue;
    }

    if (options.signal?.aborted) {
      throw makeAbortError();
    }

    options.onStage?.("mirror_download", "Mirror'dan harita indiriliyor...");
    const base = mirror.replace(/\/+$/, "");
    const url = `${base}/${setId}`;

    const buffer = await fetchBinaryWithFallback(url, options, downloadTimeoutMs, maxOszBytes);
    if (!buffer || buffer.length === 0) {
      continue;
    }

    await mkdir(destinationDir, { recursive: true });

    const extracted = await extractOsz(buffer, destinationDir);
    const osuFiles = extracted.filter((file) => file.toLowerCase().endsWith(".osu"));

    const match = await indexExtractedFiles(osuFiles, targetMd5, options);
    if (match !== null) {
      return match;
    }

    if (osuFiles.length === 1) {
      const onlyMd5 = await fileMd5(osuFiles[0]);
      if (onlyMd5 !== null && onlyMd5 === targetMd5) {
        return osuFiles[0];
      }
    }
  }

  options.onWarning?.(`Beatmapset ${setId} mirror'lardan indirilemedi. İsterseniz .osz dosyasını elle bırakabilirsiniz.`);
  return null;
}

export async function locateOrDownloadBeatmap(
  md5: string,
  options: BeatmapLocatorOptions
): Promise<string | null> {
  const local = await findBeatmapByMd5Local(md5, {
    osuSongsDir: options.osuSongsDir,
    cacheDir: options.cacheDir,
    indexFilePath: options.indexFilePath,
    concurrency: options.concurrency,
    signal: options.signal,
    onStage: options.onStage,
    onWarning: options.onWarning
  });

  if (local !== null) {
    return local;
  }

  if ((options.mirrors ?? DEFAULT_MIRRORS).length === 0 && !options.beatmapSetIdHint) {
    return null;
  }

  return downloadBeatmapByMd5FromMirror(md5, options);
}
