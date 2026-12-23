import { EventEmitter } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/** A user's own osu! login. Global scores work without one; country scores do not. */
export interface DanserLogin {
  clientId: string;
  accessToken: string;
  refreshToken: string;
  /** ISO date. */
  expiry: string;
}

export type DanserLoginProvider = () => Promise<{ login: DanserLogin | null; warning?: string }>;

function readScoreboard(config: Record<string, unknown>): { online: boolean; needsLogin: boolean } {
  const gameplay = config.Gameplay as Record<string, unknown> | undefined;
  const board = gameplay?.ScoreBoard as Record<string, unknown> | undefined;
  const online = board?.Show === true && board.HideOthers !== true;
  return { online, needsLogin: online && ["Country", "Friends", "Team"].includes(String(board?.Mode)) };
}

/** Danser keeps rendering when scores can't be fetched and only mentions it in its output. */
export function scoreboardWarningFromLog(line: string): string | null {
  if (!line.includes("Error connecting to osu!api")) return null;
  const reason = /invalid_client|401|invalid_request/.test(line)
    ? "Ayarlar'daki Client ID / Client Secret yanlış ya da giriş geçersiz"
    : /403/.test(line)
      ? "osu! izin vermedi (ülke sıralaması için osu!supporter gerekir)"
      : "osu! API'ye bağlanılamadı";
  return `Skor tablosu çekilemedi, videoda sadece oyuncunun satırı görünür: ${reason}.`;
}

const credentialLocks = new Map<string, Promise<unknown>>();

function withCredentialLock<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  const key = process.platform === "win32" ? path.resolve(filePath).toLowerCase() : path.resolve(filePath);
  const prev = credentialLocks.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  const tracked = next.finally(() => {
    if (credentialLocks.get(key) === tracked) {
      credentialLocks.delete(key);
    }
  });
  credentialLocks.set(key, tracked);
  return next;
}

/**
 * Scrubs secret credentials (tokens and client secret) from danser's credentials.json
 * after a render finishes so tokens are not left sitting on disk in plaintext.
 */
export async function clearDanserCredentials(danserDir: string): Promise<void> {
  const filePath = path.join(danserDir, "settings", "credentials.json");
  await withCredentialLock(filePath, async () => {
    let current: Record<string, unknown>;
    try {
      current = JSON.parse(await readFile(filePath, "utf-8")) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!current.AccessToken && !current.RefreshToken && !current.ClientSecret) {
      return;
    }
    await writeFile(
      filePath,
      JSON.stringify(
        {
          ClientId: "",
          ClientSecret: "",
          AuthType: "ClientCredentials",
          CallbackPort: current.CallbackPort ?? 8294,
          AccessToken: "",
          Expiry: "0001-01-01T00:00:00Z",
          RefreshToken: ""
        },
        null,
        "\t"
      ),
      { encoding: "utf-8", mode: 0o600 }
    );
  });
}

/**
 * Danser fetches the online scoreboard itself and reads its osu! login from
 * settings/credentials.json. The app's settings are the source of truth; this copies them there,
 * but only when a render needs them. Returns a warning for the user when scores can't be shown.
 */
export async function syncDanserCredentials(options: {
  danserDir: string;
  osuApi: { clientId?: string | null; clientSecret?: string | null } | undefined;
  configs: Array<Record<string, unknown>>;
  getLogin?: DanserLoginProvider;
}): Promise<{ written: boolean; warning?: string }> {
  const boards = options.configs.map(readScoreboard);
  if (!boards.some((b) => b.online)) return { written: false };

  const clientId = options.osuApi?.clientId?.trim();
  const clientSecret = options.osuApi?.clientSecret?.trim();
  if (!clientId || !clientSecret) {
    return {
      written: false,
      warning: "Skor tablosu için Ayarlar'a osu! API bilgilerini girin. Videoda sadece oyuncunun satırı görünür."
    };
  }

  let login: DanserLogin | null = null;
  let warning: string | undefined;
  if (boards.some((b) => b.needsLogin)) {
    const result = await options.getLogin?.();
    login = result?.login ?? null;
    if (!login) {
      warning =
        result?.warning ??
        "Ülke sıralaması için osu! ile giriş yapılmamış. Videoda sadece oyuncunun satırı görünür.";
    }
  }

  const filePath = path.join(options.danserDir, "settings", "credentials.json");
  return withCredentialLock(filePath, async () => {
    let current: Record<string, unknown> = {};
    try {
      current = JSON.parse(await readFile(filePath, "utf-8")) as Record<string, unknown>;
    } catch {
      // Missing or unreadable: start from scratch.
    }

    const sameApp = current.ClientId === clientId && current.ClientSecret === clientSecret;
    const upToDate = login
      ? sameApp && current.AuthType === "AuthorizationCode" && current.AccessToken === login.accessToken
      : sameApp && current.AuthType === "ClientCredentials"; // keep the token danser has cached
    if (upToDate) return warning !== undefined ? { written: false, warning } : { written: false };

    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(
      filePath,
      JSON.stringify(
        {
          ClientId: clientId,
          ClientSecret: clientSecret,
          AuthType: login ? "AuthorizationCode" : "ClientCredentials",
          CallbackPort: current.CallbackPort ?? 8294,
          AccessToken: login?.accessToken ?? "",
          Expiry: login?.expiry ?? "0001-01-01T00:00:00Z",
          RefreshToken: login?.refreshToken ?? ""
        },
        null,
        "\t"
      ),
      { encoding: "utf-8", mode: 0o600 }
    );
    return warning !== undefined ? { written: true, warning } : { written: true };
  });
}

const MAX_SCOREBOARD_RETRIES = 3;

/** Dropped connections and timeouts, as opposed to osu! answering "no". */
export function isScoreboardConnectionFailure(line: string): boolean {
  return line.includes("Error connecting to osu!api") && !/oauth2:|osu!api: \d{3}\b/.test(line);
}

/**
 * Danser asks for the scores once, before recording, and carries on without them when the connection
 * drops. That happens now and then, so start it again instead of losing the scoreboard.
 */
export async function withScoreboardRetry<T>(
  run: (emitter: EventEmitter, signal: AbortSignal) => Promise<T>,
  emitter: EventEmitter | undefined,
  signal: AbortSignal | undefined
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    const restart = new AbortController();
    const attemptEmitter = new EventEmitter();
    attemptEmitter.on("progress", (payload) => emitter?.emit("progress", payload));
    attemptEmitter.on("log", (payload: { line: string }) => {
      if (restart.signal.aborted) return;
      if (attempt < MAX_SCOREBOARD_RETRIES && isScoreboardConnectionFailure(payload.line)) {
        restart.abort();
        return;
      }
      emitter?.emit("log", payload);
    });
    try {
      return await run(attemptEmitter, signal ? AbortSignal.any([signal, restart.signal]) : restart.signal);
    } catch (err) {
      if (!restart.signal.aborted || signal?.aborted) throw err;
    }
  }
}
