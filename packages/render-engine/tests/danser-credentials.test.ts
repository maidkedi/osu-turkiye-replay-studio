import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scoreboardWarningFromLog, syncDanserCredentials, withScoreboardRetry } from "../src/danser-credentials.js";

const board = (b: Record<string, unknown>) => ({ Gameplay: { ScoreBoard: b } });
const online = board({ Show: true, HideOthers: false, Mode: "Normal" });
const country = board({ Show: true, HideOthers: false, Mode: "Country" });
const playerOnly = board({ Show: true, HideOthers: true, Mode: "Country" });
const osuApi = { clientId: "123", clientSecret: "test-secret" };
const login = { clientId: "123", accessToken: "a1", refreshToken: "r1", expiry: "2030-01-01T00:00:00.000Z" };
let danserDir: string;
let file: string;
const saved = async () => JSON.parse(await readFile(file, "utf-8"));

beforeEach(async () => {
  danserDir = await mkdtemp(path.join(os.tmpdir(), "danser-cred-"));
  file = path.join(danserDir, "settings", "credentials.json");
});
afterEach(() => rm(danserDir, { recursive: true, force: true }));

describe("syncDanserCredentials", () => {
  it("does nothing, and asks for no login, when no online scoreboard is shown", async () => {
    const getLogin = vi.fn();
    expect(await syncDanserCredentials({ danserDir, osuApi, configs: [playerOnly], getLogin })).toEqual({
      written: false
    });
    expect(getLogin).not.toHaveBeenCalled();
    await expect(readFile(file)).rejects.toThrow();
  });

  it("warns when the API details are missing", async () => {
    const res = await syncDanserCredentials({ danserDir, osuApi: undefined, configs: [online] });
    expect(res.warning).toContain("osu! API");
    await expect(readFile(file)).rejects.toThrow();
  });

  it("writes the details once for global scores and replaces them when they change", async () => {
    const getLogin = vi.fn();
    const run = (api: typeof osuApi) =>
      syncDanserCredentials({ danserDir, osuApi: api, configs: [playerOnly, online], getLogin });
    expect(await run(osuApi)).toEqual({ written: true });
    expect(await run(osuApi)).toEqual({ written: false });
    expect(await run({ ...osuApi, clientSecret: "new-secret" })).toEqual({ written: true });
    expect(await saved()).toMatchObject({ ClientSecret: "new-secret", AuthType: "ClientCredentials" });
    expect(getLogin).not.toHaveBeenCalled();
  });

  it("uses the login for country scores, follows renewed tokens, and drops it for global", async () => {
    const run = (configs: Array<Record<string, unknown>>, l = login) =>
      syncDanserCredentials({ danserDir, osuApi, configs, getLogin: async () => ({ login: l }) });
    expect(await run([country])).toEqual({ written: true });
    expect(await saved()).toMatchObject({ AuthType: "AuthorizationCode", AccessToken: "a1", RefreshToken: "r1" });
    expect((await run([country])).written).toBe(false);
    await run([country], { ...login, accessToken: "a2" });
    expect((await saved()).AccessToken).toBe("a2");
    await run([online]);
    expect(await saved()).toMatchObject({ AuthType: "ClientCredentials", AccessToken: "", RefreshToken: "" });
  });

  it("warns when country is chosen without a login", async () => {
    const res = await syncDanserCredentials({ danserDir, osuApi, configs: [country] });
    expect(res.warning).toContain("giriş yapılmamış");
  });

  it("explains danser's own connection errors", () => {
    expect(scoreboardWarningFromLog("Loading skin")).toBeNull();
    expect(scoreboardWarningFromLog('Error connecting to osu!api: oauth2: "invalid_client"')).toContain("Client ID");
    expect(scoreboardWarningFromLog("Error connecting to osu!api: 403 Forbidden")).toContain("supporter");
  });
});

describe("withScoreboardRetry", () => {
  const dropped = 'Error connecting to osu!api: Get "https://osu.ppy.sh/x": net/http: TLS handshake timeout';

  /** Plays one list of output lines per start; like danser, it stops when told to. */
  const play = async (runs: string[][], signal?: AbortSignal) => {
    const emitter = new EventEmitter();
    const seen: string[] = [];
    emitter.on("log", (p: { line: string }) => seen.push(p.line));
    let starts = 0;
    const result = withScoreboardRetry(
      async (e, s) => {
        for (const line of runs[Math.min(starts++, runs.length - 1)]!) {
          e.emit("log", { line });
          if (s.aborted) throw new Error("aborted");
        }
        return "video";
      },
      emitter,
      signal
    );
    return { result: await result.catch((err: Error) => err.message), starts, seen };
  };

  it("starts again after a dropped connection, without reporting it", async () => {
    expect(await play([[dropped, "rec"], ["rec"]])).toEqual({ result: "video", starts: 2, seen: ["rec"] });
  });

  it("gives up after three retries, still renders, and reports it", async () => {
    expect(await play([[dropped, "rec"]])).toEqual({ result: "video", starts: 4, seen: [dropped, "rec"] });
  });

  it("does not retry when osu! says no, or when the user cancels", async () => {
    for (const line of ["Error connecting to osu!api: 401 Unauthorized", 'Error connecting to osu!api: oauth2: "invalid_client"']) {
      expect((await play([[line]])).starts).toBe(1);
    }
    expect(await play([[dropped]], AbortSignal.abort())).toMatchObject({ result: "aborted", starts: 1 });
  });
});
