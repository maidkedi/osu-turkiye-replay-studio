import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OsuLogin } from "./osu-login";

let dir: string;
let osu: http.Server;
let baseUrl: string;
let port: number;
let api = { clientId: "123", clientSecret: "test-secret" };
let tokenStatus = 200;
let grants: Array<Record<string, string>> = [];
const filePath = () => path.join(dir, "osu-login.json");

const listen = (server: http.Server) =>
  new Promise<number>((r) => server.listen(0, "localhost", () => r((server.address() as AddressInfo).port)));

/** Stands in for the user's browser: osu! sends it back to the app with a code. */
const browser = (params: Record<string, string>) => async (url: string) => {
  const asked = new URL(url).searchParams;
  const back = new URL(asked.get("redirect_uri")!);
  back.search = new URLSearchParams({ state: asked.get("state")!, ...params }).toString();
  await fetch(back);
};

const make = (openUrl: (url: string) => Promise<unknown>) =>
  new OsuLogin({ filePath: filePath(), getApi: async () => api, openUrl, baseUrl, port });

const expireIn = async (ms: number) => {
  const login = JSON.parse(await readFile(filePath(), "utf8"));
  await writeFile(filePath(), JSON.stringify({ ...login, expiry: new Date(Date.now() + ms).toISOString() }));
};

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "osu-login-"));
  api = { clientId: "123", clientSecret: "test-secret" };
  tokenStatus = 200;
  grants = [];
  osu = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url === "/oauth/token") {
        grants.push(JSON.parse(body));
        const n = grants.length;
        res.writeHead(tokenStatus);
        res.end(JSON.stringify({ access_token: `a${n}`, refresh_token: `r${n}`, expires_in: 86400 }));
      } else {
        res.end(JSON.stringify({ username: "tester", country_code: "TR", is_supporter: true }));
      }
    });
  });
  baseUrl = `http://localhost:${await listen(osu)}`;
  const probe = http.createServer();
  port = await listen(probe);
  await new Promise((r) => probe.close(r));
});

afterEach(async () => {
  osu.closeAllConnections();
  await new Promise((r) => osu.close(r));
  await rm(dir, { recursive: true, force: true });
});

describe("OsuLogin", () => {
  it("logs in through the browser and keeps the login after a restart", async () => {
    const status = await make(browser({ code: "c1" })).login();
    expect(status.user).toEqual({ username: "tester", countryCode: "TR", isSupporter: true });
    expect(grants[0]).toMatchObject({ grant_type: "authorization_code", code: "c1", client_id: "123" });
    const restarted = make(async () => {});
    expect((await restarted.status()).user?.username).toBe("tester");
    expect((await restarted.getDanserLogin()).login).toMatchObject({ accessToken: "a1", refreshToken: "r1" });
    expect(grants).toHaveLength(1);
  });

  it("ignores answers that do not carry its own state", async () => {
    let status = 0;
    const login = make(async (url) => {
      const back = new URL(new URL(url).searchParams.get("redirect_uri")!);
      status = (await fetch(`${back.origin}/?code=stolen&state=wrong`)).status;
      await browser({ code: "real" })(url);
    });
    await login.login();
    expect(status).toBe(404);
    expect(grants.map((g) => g.code)).toEqual(["real"]);
  });

  it("reports a refusal, can be cancelled, and can start again right away", async () => {
    await expect(make(browser({ error: "access_denied" })).login()).rejects.toThrow("izin verilmedi");
    let opened = (): void => {};
    const isOpen = new Promise<void>((r) => (opened = r));
    let first = true;
    const login = make(async (url) => {
      if (first) {
        first = false;
        opened();
      } else await browser({ code: "c" })(url);
    });
    const pending = expect(login.login()).rejects.toThrow("iptal");
    await isOpen;
    expect((await login.login()).user?.username).toBe("tester");
    await pending;
  });

  it("renews once when several renders ask at the same time, and stores the new token", async () => {
    const login = make(browser({ code: "c" }));
    await login.login();
    await expireIn(60_000);
    const both = await Promise.all([login.getDanserLogin(), login.getDanserLogin()]);
    expect(both.map((b) => b.login?.accessToken)).toEqual(["a2", "a2"]);
    expect(grants[1]).toMatchObject({ grant_type: "refresh_token", refresh_token: "r1" });
    expect(JSON.parse(await readFile(filePath(), "utf8"))).toMatchObject({ refreshToken: "r2", username: "tester" });
  });

  it("asks for a new login when osu! refuses the renewal, but not when osu! is down", async () => {
    const login = make(browser({ code: "c" }));
    await login.login();
    await expireIn(60_000);
    tokenStatus = 503;
    expect((await login.getDanserLogin()).login?.accessToken).toBe("a1");
    await expireIn(-1);
    expect((await login.getDanserLogin()).warning).toContain("bağlantı");
    expect((await login.status()).user).not.toBeNull();
    tokenStatus = 401;
    expect((await login.getDanserLogin()).warning).toContain("yeniden giriş");
    expect((await login.status()).user).toBeNull();
  });

  it("drops the login when the Client ID changes, and after logging out", async () => {
    const login = make(browser({ code: "c" }));
    await login.login();
    api = { ...api, clientId: "456" };
    expect((await login.status()).user).toBeNull();
    expect((await login.getDanserLogin()).login).toBeNull();
    api = { ...api, clientId: "123" };
    expect((await login.logout()).user).toBeNull();
  });
});
