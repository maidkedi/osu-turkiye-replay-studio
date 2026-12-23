import crypto from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import type { DanserLogin, DanserLoginProvider } from "@osu-render/render-engine";
import type { OsuLoginStatus } from "../src/shared/ipc.js";

export const OSU_LOGIN_PORT = 8294;
const RENEW_BEFORE_MS = 2 * 60 * 60 * 1000; // a long render must not outlive its token
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

interface StoredLogin extends DanserLogin {
  username: string;
  countryCode: string;
  isSupporter: boolean;
}

export interface OsuLoginOptions {
  /** Kept next to app-settings.json, so it survives app updates. */
  filePath: string;
  getApi: () => Promise<{ clientId?: string | null; clientSecret?: string | null }>;
  openUrl: (url: string) => Promise<unknown>;
  baseUrl?: string;
  port?: number;
  /** Optional OS-backed encryption (Electron safeStorage) so tokens are not stored in plaintext. */
  encrypt?: (plain: string) => string;
  decrypt?: (cipher: string) => string;
}

interface EncryptedLoginEnvelope {
  encrypted: true;
  data: string;
}

class LoginExpiredError extends Error {}

/**
 * Browser login to osu! (OAuth authorization code). Needed only for country leaderboards, which
 * osu! gives to supporters who are logged in; everything else works with the API details alone.
 */
export class OsuLogin {
  private readonly baseUrl: string;
  private readonly port: number;
  private cancelPending: (() => void) | null = null;
  private renewing: Promise<StoredLogin> | null = null;

  constructor(private readonly options: OsuLoginOptions) {
    this.baseUrl = options.baseUrl ?? "https://osu.ppy.sh";
    this.port = options.port ?? OSU_LOGIN_PORT;
  }

  private get redirectUri(): string {
    return `http://localhost:${this.port}`;
  }

  private async readApi(): Promise<{ clientId: string; clientSecret: string } | null> {
    const api = await this.options.getApi();
    const clientId = api.clientId?.trim();
    const clientSecret = api.clientSecret?.trim();
    return clientId && clientSecret ? { clientId, clientSecret } : null;
  }

  /** A login belongs to one osu! API app; after the Client ID changes it no longer counts. */
  private async readLogin(clientId: string | undefined): Promise<StoredLogin | null> {
    try {
      const raw = JSON.parse(await readFile(this.options.filePath, "utf8")) as
        | StoredLogin
        | EncryptedLoginEnvelope;
      let login: StoredLogin;
      if ("encrypted" in raw && raw.encrypted === true && typeof raw.data === "string") {
        if (!this.options.decrypt) return null;
        login = JSON.parse(this.options.decrypt(raw.data)) as StoredLogin;
      } else {
        login = raw as StoredLogin;
      }
      return login.refreshToken && login.clientId === clientId ? login : null;
    } catch {
      return null;
    }
  }

  async status(): Promise<OsuLoginStatus> {
    const api = await this.readApi();
    const login = await this.readLogin(api?.clientId);
    return {
      hasApiDetails: api !== null,
      callbackUrl: this.redirectUri,
      user: login
        ? { username: login.username, countryCode: login.countryCode, isSupporter: login.isSupporter }
        : null
    };
  }

  async logout(): Promise<OsuLoginStatus> {
    await rm(this.options.filePath, { force: true });
    return this.status();
  }

  cancel(): void {
    this.cancelPending?.();
  }

  async login(): Promise<OsuLoginStatus> {
    const api = await this.readApi();
    if (!api) throw new Error("Önce Ayarlar'a osu! API bilgilerini (Client ID / Client Secret) girin.");
    this.cancel();
    const code = await this.waitForCode(api.clientId);
    if (this.renewing) {
      await this.renewing.catch(() => {});
    }
    const saving = this.store(api, { grant_type: "authorization_code", code, redirect_uri: this.redirectUri }).finally(
      () => {
        if (this.renewing === saving) this.renewing = null;
      }
    );
    this.renewing = saving;
    await saving;
    return this.status();
  }

  /** The login for a render, renewed first when it is about to run out. */
  readonly getDanserLogin: DanserLoginProvider = async () => {
    const api = await this.readApi();
    const login = await this.readLogin(api?.clientId);
    if (!api || !login) return { login: null };
    if (Date.parse(login.expiry) - Date.now() > RENEW_BEFORE_MS) return { login };
    try {
      this.renewing ??= this.store(api, {
        grant_type: "refresh_token",
        refresh_token: login.refreshToken
      }).finally(() => {
        this.renewing = null;
      });
      return { login: await this.renewing };
    } catch (err) {
      if (err instanceof LoginExpiredError) {
        await rm(this.options.filePath, { force: true });
        return { login: null, warning: "osu! girişinin süresi dolmuş. Ülke sıralaması için yeniden giriş yapın." };
      }
      if (Date.parse(login.expiry) > Date.now()) return { login };
      return { login: null, warning: "osu! girişi yenilenemedi (bağlantı sorunu). Ülke sıralaması gösterilemiyor." };
    }
  };

  private waitForCode(clientId: string): Promise<string> {
    const state = crypto.randomBytes(32).toString("hex");
    return new Promise((resolve, reject) => {
      const finish = (error: Error | null, code = ""): void => {
        clearTimeout(timer);
        if (this.cancelPending === cancel) this.cancelPending = null;
        server.closeAllConnections?.();
        server.close();
        if (error) reject(error);
        else resolve(code);
      };
      const cancel = (): void => finish(new Error("Giriş iptal edildi."));
      const server = http.createServer((req, res) => {
        const params = new URL(req.url ?? "/", this.redirectUri).searchParams;
        // Anything without our own state (favicon requests, other pages) is not osu! answering.
        if (params.get("state") !== state) {
          res.writeHead(404, { Connection: "close" }).end();
          return;
        }
        const code = params.get("code");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
        res.end(
          `<!doctype html><meta charset="utf-8"><title>osu!türkiye Replay Studio</title><p style="font:18px sans-serif;text-align:center;margin-top:20vh">${
            code ? "Tamam! Bu sekmeyi kapatıp uygulamaya dönebilirsin." : "Giriş yapılmadı. Bu sekmeyi kapatabilirsin."
          }</p>`,
          () => finish(code ? null : new Error("osu! sayfasında izin verilmedi."), code ?? "")
        );
      });
      const timer = setTimeout(
        () => finish(new Error("Giriş tamamlanmadı (5 dakika doldu). Callback URL'yi kontrol edip yeniden deneyin.")),
        LOGIN_TIMEOUT_MS
      );
      this.cancelPending = cancel;
      server.on("error", (err: NodeJS.ErrnoException) =>
        finish(new Error(err.code === "EADDRINUSE" ? `${this.port} portu başka bir program tarafından kullanılıyor.` : err.message))
      );
      server.listen(this.port, "localhost", () => {
        const url = new URL("/oauth/authorize", this.baseUrl);
        url.search = new URLSearchParams({
          client_id: clientId,
          redirect_uri: this.redirectUri,
          response_type: "code",
          scope: "public identify",
          state
        }).toString();
        this.options.openUrl(url.toString()).catch((err: unknown) => finish(err instanceof Error ? err : new Error(String(err))));
      });
    });
  }

  private async store(
    api: { clientId: string; clientSecret: string },
    grant: Record<string, string>
  ): Promise<StoredLogin> {
    const response = await fetch(new URL("/oauth/token", this.baseUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ client_id: api.clientId, client_secret: api.clientSecret, ...grant }),
      signal: AbortSignal.timeout(15_000)
    });
    if (response.status === 400 || response.status === 401) {
      throw new LoginExpiredError("osu! girişi kabul etmedi. Ayarlar'daki Client ID / Client Secret'ı kontrol edin.");
    }
    if (!response.ok) throw new Error(`osu! girişi başarısız (HTTP ${response.status}).`);
    const token = (await response.json()) as { access_token: string; refresh_token: string; expires_in: number };
    const previous = grant.grant_type === "refresh_token" ? await this.readLogin(api.clientId) : null;
    const login: StoredLogin = {
      clientId: api.clientId,
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      expiry: new Date(Date.now() + token.expires_in * 1000).toISOString(),
      username: previous?.username ?? "",
      countryCode: previous?.countryCode ?? "",
      isSupporter: previous?.isSupporter ?? false
    };
    // Save first: a renewed token replaces the old one, which osu! no longer accepts.
    await this.save(login);
    try {
      const me = await fetch(new URL("/api/v2/me", this.baseUrl), {
        headers: { Authorization: `Bearer ${login.accessToken}`, Accept: "application/json" },
        signal: AbortSignal.timeout(15_000)
      });
      if (me.ok) {
        const user = (await me.json()) as { username?: string; country_code?: string; is_supporter?: boolean };
        login.username = user.username ?? login.username;
        login.countryCode = user.country_code ?? login.countryCode;
        login.isSupporter = user.is_supporter === true;
        await this.save(login);
      }
    } catch {
      // Only the name and supporter badge are missing; the login itself works.
    }
    return login;
  }

  private async save(login: StoredLogin): Promise<void> {
    const json = JSON.stringify(login, null, 2);
    const payload = this.options.encrypt
      ? JSON.stringify({ encrypted: true, data: this.options.encrypt(json) } satisfies EncryptedLoginEnvelope, null, 2)
      : json;
    await writeFile(this.options.filePath, payload, { encoding: "utf8", mode: 0o600 });
  }
}

export function osuLoginPath(settingsPath: string): string {
  return path.join(path.dirname(settingsPath), "osu-login.json");
}
