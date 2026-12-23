/**
 * GitHub Auto-Updater wrapper for the Electron main process.
 *
 * Packaged installers (NSIS on Windows, AppImage on Linux) use electron-updater.
 * Portable builds (zip / tar.gz) and dev runs only advertise the latest GitHub
 * release, because there is no installer to swap underneath the running app.
 */
import { app } from "electron";
import dns from "node:dns";
import { existsSync } from "node:fs";
import path from "node:path";
import electronUpdater from "electron-updater";

function getAutoUpdater(): (typeof import("electron-updater"))["autoUpdater"] {
  return (electronUpdater as typeof import("electron-updater")).autoUpdater;
}

const REPO_OWNER = "maidkedi";
const REPO_NAME = "osu-turkiye-replay-studio";
const LATEST_RELEASE_URL = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const RELEASES_PAGE_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const FETCH_TIMEOUT_MS = 12_000;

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

export interface AppUpdaterOptions {
  onStateChange: (status: UpdaterStatus) => void;
  hasActiveRender: () => boolean;
  openExternal: (url: string) => Promise<void>;
  isSmokeTest?: boolean;
}

interface GitHubRelease {
  tag_name?: string;
  html_url?: string;
  name?: string;
  body?: string;
}

function stripPrefix(value: string): string {
  return value.trim().replace(/^v/i, "");
}

function parseSemver(value: string): number[] {
  const core = stripPrefix(value).split("-")[0] ?? "";
  const parts = core.split(".");
  const major = Number.parseInt(parts[0] ?? "0", 10);
  const minor = Number.parseInt(parts[1] ?? "0", 10);
  const patch = Number.parseInt(parts[2] ?? "0", 10);
  return [
    Number.isFinite(major) ? major : 0,
    Number.isFinite(minor) ? minor : 0,
    Number.isFinite(patch) ? patch : 0
  ];
}

export function compareSemver(a: string, b: string): number {
  const left = parseSemver(a);
  const right = parseSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) {
      return left[i] > right[i] ? 1 : -1;
    }
  }
  return 0;
}

function normalizeTag(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = stripPrefix(value);
  return trimmed.length > 0 ? trimmed : null;
}

function conciseError(error: unknown): string {
  if (error instanceof Error) {
    const name = error.name === "TimeoutError" ? "Zaman aşımı" : error.message;
    return name.length > 180 ? `${name.slice(0, 177)}...` : name;
  }
  return String(error);
}

function computeSupportsAutoInstall(): boolean {
  if (!app.isPackaged) return false;
  if (process.platform === "win32") {
    return existsSync(path.join(path.dirname(process.execPath), "Uninstall OsuReplayStudio.exe"));
  }
  if (process.platform === "linux") {
    return Boolean(process.env.APPIMAGE);
  }
  return false;
}

export class AppUpdaterService {
  private readonly options: AppUpdaterOptions;
  private readonly supportsAutoInstall: boolean;
  private readonly currentVersion: string;
  private state: UpdaterStatus;

  constructor(options: AppUpdaterOptions) {
    this.options = options;
    this.supportsAutoInstall = computeSupportsAutoInstall();
    this.currentVersion = app.getVersion();
    this.state = {
      phase: "idle",
      currentVersion: this.currentVersion,
      latestVersion: null,
      releaseNotes: null,
      releaseUrl: RELEASES_PAGE_URL,
      percent: 0,
      bytesPerSecond: 0,
      transferred: 0,
      total: 0,
      error: null,
      supportsAutoInstall: this.supportsAutoInstall
    };

    if (this.supportsAutoInstall) {
      const updater = getAutoUpdater();
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = true;
      updater.allowPrerelease = false;
      updater.allowDowngrade = false;
      this.attachAutoUpdaterListeners();
    }
  }

  private emit(): void {
    this.options.onStateChange(this.getStatus());
  }

  private patch(patchValues: Partial<UpdaterStatus>): void {
    this.state = { ...this.state, ...patchValues };
    this.emit();
  }

  private attachAutoUpdaterListeners(): void {
    const updater = getAutoUpdater();
    updater.on("checking-for-update", () => {
      this.patch({ phase: "checking", error: null });
    });

    updater.on("update-available", (info: { version?: string }) => {
      this.patch({
        phase: "available",
        latestVersion: normalizeTag(info?.version) ?? this.state.latestVersion,
        percent: 0,
        bytesPerSecond: 0,
        transferred: 0,
        total: 0,
        error: null
      });
    });

    updater.on("update-not-available", () => {
      this.patch({
        phase: "up-to-date",
        latestVersion: this.state.latestVersion ?? this.currentVersion,
        error: null
      });
    });

    updater.on("download-progress", (progress: {
      percent?: number;
      bytesPerSecond?: number;
      transferred?: number;
      total?: number;
    }) => {
      this.patch({
        phase: "downloading",
        percent: Number(progress.percent ?? 0) || 0,
        bytesPerSecond: Number(progress.bytesPerSecond ?? 0) || 0,
        transferred: Number(progress.transferred ?? 0) || 0,
        total: Number(progress.total ?? 0) || 0
      });
    });

    updater.on("update-downloaded", (info: { version?: string; releaseNotes?: unknown }) => {
      const notes = typeof info?.releaseNotes === "string" ? info.releaseNotes : null;
      this.patch({
        phase: "downloaded",
        latestVersion: normalizeTag(info?.version) ?? this.state.latestVersion,
        releaseNotes: notes,
        percent: 100,
        transferred: this.state.total || this.state.transferred,
        total: this.state.total,
        error: null
      });
    });

    updater.on("error", (error: unknown) => {
      this.patch({ phase: "error", error: conciseError(error) });
    });
  }

  getStatus(): UpdaterStatus {
    return { ...this.state };
  }

  async check(): Promise<UpdaterStatus> {
    if (this.supportsAutoInstall) {
      this.patch({ phase: "checking", error: null });
      try {
        await getAutoUpdater().checkForUpdates();
      } catch (error) {
        this.patch({ phase: "error", error: conciseError(error) });
      }
      return this.getStatus();
    }

    this.patch({ phase: "checking", error: null });
    try {
      dns.setDefaultResultOrder("ipv4first");
      const response = await fetch(LATEST_RELEASE_URL, {
        headers: {
          "User-Agent": "osu-turkiye-replay-studio-updater",
          Accept: "application/vnd.github+json"
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
      });
      if (!response.ok) {
        throw new Error(`GitHub ${response.status}`);
      }
      const release = (await response.json()) as GitHubRelease;
      const tag = normalizeTag(release.tag_name);
      if (!tag) {
        throw new Error("Sürüm etiketi bulunamadı");
      }
      const url = typeof release.html_url === "string" ? release.html_url : RELEASES_PAGE_URL;
      const notes =
        typeof release.body === "string" && release.body.length > 0
          ? release.body
          : typeof release.name === "string"
            ? release.name
            : null;

      if (compareSemver(tag, this.currentVersion) > 0) {
        this.patch({
          phase: "portable-available",
          latestVersion: tag,
          releaseUrl: url,
          releaseNotes: notes,
          error: null
        });
      } else {
        this.patch({
          phase: "up-to-date",
          latestVersion: tag,
          releaseUrl: url,
          releaseNotes: notes,
          percent: 0,
          bytesPerSecond: 0,
          transferred: 0,
          total: 0,
          error: null
        });
      }
    } catch (error) {
      this.patch({ phase: "error", error: conciseError(error) });
    }
    return this.getStatus();
  }

  async download(): Promise<UpdaterStatus> {
    if (this.supportsAutoInstall) {
      try {
        await getAutoUpdater().downloadUpdate();
      } catch (error) {
        this.patch({ phase: "error", error: conciseError(error) });
      }
      return this.getStatus();
    }

    const url = this.state.releaseUrl;
    if (url) {
      try {
        await this.options.openExternal(url);
      } catch (error) {
        this.patch({ phase: "error", error: conciseError(error) });
      }
    }
    return this.getStatus();
  }

  async installNow(): Promise<{ ok: boolean; message?: string }> {
    if (this.options.hasActiveRender()) {
      return { ok: false, message: "Aktif render işi devam ediyor; render bitince yeniden başlatın." };
    }

    if (this.supportsAutoInstall && this.state.phase === "downloaded") {
      setImmediate(() => getAutoUpdater().quitAndInstall(false, true));
      return { ok: true };
    }

    const url = this.state.releaseUrl;
    if (url) {
      try {
        await this.options.openExternal(url);
        return { ok: true };
      } catch {
        return { ok: false, message: "Sürüm sayfası açılamadı." };
      }
    }

    return { ok: false, message: "Yüklenecek güncelleme hazır değil." };
  }

  scheduleStartupCheck(delayMs = 4000): void {
    if (!app.isPackaged || this.options.isSmokeTest) return;
    const timer = setTimeout(() => {
      void this.check().catch(() => {});
    }, delayMs);
    timer.unref();
  }
}
