import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import AdmZip from "adm-zip";
import { OsuLogin } from "./osu-login";
import { extractOszForReplay } from "./osz-extract";

type Server = http.Server;

const toBase64 = (plain: string): string => Buffer.from(plain, "utf8").toString("base64");
const fromBase64 = (cipher: string): string => Buffer.from(cipher, "base64").toString("utf8");

let tempRoot = "";
const servers: Server[] = [];

function listen(server: Server, port = 0): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "localhost", () => {
      server.removeListener("error", reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

async function freePort(): Promise<number> {
  const server = http.createServer();
  const port = await listen(server);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function startOsuApi(): Promise<{ baseUrl: string; tokenCalls: number; meCalls: number }> {
  const calls = { tokenCalls: 0, meCalls: 0 };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    res.setHeader("Content-Type", "application/json");
    if (req.method === "POST" && url.pathname === "/oauth/token") {
      calls.tokenCalls += 1;
      res.end(
        JSON.stringify({
          access_token: "access-token-value",
          refresh_token: "refresh-token-value",
          expires_in: 86400
        })
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/v2/me") {
      calls.meCalls += 1;
      res.end(JSON.stringify({ username: "Egemen", country_code: "TR", is_supporter: true }));
      return;
    }
    res.writeHead(404).end("{}");
  });
  servers.push(server);
  return listen(server).then((port) => ({
    baseUrl: `http://localhost:${port}`,
    get tokenCalls() {
      return calls.tokenCalls;
    },
    get meCalls() {
      return calls.meCalls;
    }
  }));
}

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), "osu-login-wave1-"));
});

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true });
    tempRoot = "";
  }
});

describe("OsuLogin encrypted storage", () => {
  it("stores the login encrypted and reads it back on a fresh instance", async () => {
    const api = await startOsuApi();
    const callbackPort = await freePort();
    const filePath = path.join(tempRoot, "osu-login.json");

    const login = new OsuLogin({
      filePath,
      port: callbackPort,
      baseUrl: api.baseUrl,
      encrypt: toBase64,
      decrypt: fromBase64,
      getApi: () => Promise.resolve({ clientId: "client-id", clientSecret: "client-secret" }),
      openUrl: (url) => {
        const parsed = new URL(url);
        const redirect = parsed.searchParams.get("redirect_uri") ?? "";
        const state = parsed.searchParams.get("state") ?? "";
        void fetch(`${redirect}?code=auth-code&state=${state}`).catch(() => {});
        return Promise.resolve();
      }
    });

    const status = await login.login();
    expect(status.user).toEqual({ username: "Egemen", countryCode: "TR", isSupporter: true });
    expect(api.tokenCalls).toBe(1);
    expect(api.meCalls).toBe(1);

    const raw = await (await import("node:fs/promises")).readFile(filePath, "utf8");
    const stored = JSON.parse(raw) as { encrypted?: boolean; data?: string };
    expect(stored.encrypted).toBe(true);
    expect(typeof stored.data).toBe("string");
    expect(raw).not.toContain("access-token-value");
    expect(raw).not.toContain("refresh-token-value");
    expect(raw).not.toContain("client-secret");

    const reopened = new OsuLogin({
      filePath,
      port: callbackPort,
      baseUrl: api.baseUrl,
      encrypt: toBase64,
      decrypt: fromBase64,
      getApi: () => Promise.resolve({ clientId: "client-id", clientSecret: "client-secret" }),
      openUrl: () => Promise.resolve()
    });
    const restored = await reopened.getDanserLogin();
    expect(restored.warning).toBeUndefined();
    expect(restored.login?.accessToken).toBe("access-token-value");
    expect(restored.login?.refreshToken).toBe("refresh-token-value");
    expect((await reopened.status()).user?.username).toBe("Egemen");
    expect(api.tokenCalls).toBe(1);
  });

  it("still reads a legacy plaintext login file", async () => {
    const api = await startOsuApi();
    const filePath = path.join(tempRoot, "osu-login.json");
    const expiry = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString();
    await writeFile(
      filePath,
      JSON.stringify({
        clientId: "client-id",
        accessToken: "legacy-access",
        refreshToken: "legacy-refresh",
        expiry,
        username: "Legacy",
        countryCode: "TR",
        isSupporter: false
      }),
      "utf8"
    );

    const login = new OsuLogin({
      filePath,
      port: await freePort(),
      baseUrl: api.baseUrl,
      decrypt: fromBase64,
      getApi: () => Promise.resolve({ clientId: "client-id", clientSecret: "client-secret" }),
      openUrl: () => Promise.resolve()
    });

    const status = await login.status();
    expect(status.user).toEqual({ username: "Legacy", countryCode: "TR", isSupporter: false });
    const restored = await login.getDanserLogin();
    expect(restored.login?.accessToken).toBe("legacy-access");
    expect(api.tokenCalls).toBe(0);
  });
});

describe("extractOszForReplay", () => {
  it("rejects an archive with more than 2000 entries", async () => {
    const zip = new AdmZip();
    for (let index = 0; index < 2005; index += 1) {
      zip.addFile(`extra/file-${index}.txt`, Buffer.from(`x${index}`, "utf8"));
    }
    const oszPath = path.join(tempRoot, "beatmap.osz");
    zip.writeZip(oszPath);

    const songsDir = path.join(tempRoot, "songs");
    await expect(extractOszForReplay(oszPath, songsDir, "0".repeat(32))).rejects.toThrow(
      /maksimum dosya sınırını/i
    );
  });
});
