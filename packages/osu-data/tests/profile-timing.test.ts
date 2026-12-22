import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildRenderContextWithMeta, serializeOsrBuffer } from "../src/index.js";

let dir: string;
let replayPath: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "osu-profile-timing-"));
  replayPath = path.join(dir, "a.osr");
  await writeFile(replayPath, 
    serializeOsrBuffer({
      gameMode: 0, gameVersion: 20230101, beatmapMd5: "0123456789abcdef0123456789abcdef",
      playerName: "oyuncu", replayMd5: "", n300: 100, n100: 5, n50: 2, nGeki: 0, nKatu: 0, nMiss: 0,
      totalScore: 5000000, maxCombo: 107, perfect: false, modsBitmask: 0,
      timestamp: "2026-01-01T00:00:00.000Z", onlineScoreId: "0", compressedData: Buffer.from([0])
    })
  );
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const json = (value: unknown): Response => new Response(JSON.stringify(value), { status: 200 });

function run(fetchFn: (url: string) => Promise<Response>, signal?: AbortSignal) {
  return buildRenderContextWithMeta({
    replayPath,
    settings: {
      osuSongsDir: path.join(dir, "Songs"),
      cacheDir: path.join(dir, "cache"),
      beatmapMirrors: ["https://mirror.test/d"],
      osuApi: { clientId: "1", clientSecret: "s" }
    } as never,
    allowMissingBeatmap: true,
    signal,
    fetchFn: ((input: string | URL) => fetchFn(String(input))) as unknown as typeof fetch
  });
}

describe("buildRenderContextWithMeta profile timing", () => {
  it("does not make the profile wait for the beatmap search", async () => {
    let profileAsked = (): void => {};
    const asked = new Promise<void>((resolve) => (profileAsked = resolve));
    const result = await run(async (url) => {
      if (url.includes("/oauth/token")) return json({ access_token: "t", expires_in: 3600 });
      if (url.includes("/api/v2/users/")) {
        profileAsked();
        return json({ id: 7, username: "oyuncu", country_code: "TR", statistics: { global_rank: 5 } });
      }
      if (url.includes("a.ppy.sh")) return new Response(Buffer.from("AVATAR"), { status: 200 });
      // Every beatmap request hangs until the profile has been asked for.
      await asked;
      return new Response("", { status: 404 });
    });
    expect(result.beatmapFound).toBe(false);
    expect(result.context.player).toMatchObject({ userId: 7, countryCode: "TR", globalRank: 5 });
    expect(result.context.player.avatarPath).not.toBeNull();
  });

  it("fails instead of returning an empty player when it is cut off", async () => {
    const controller = new AbortController();
    await expect(
      run(async (url) => {
        if (url.includes("/oauth/token")) return json({ access_token: "t", expires_in: 3600 });
        if (url.includes("/api/v2/users/")) controller.abort();
        throw new Error("aborted");
      }, controller.signal)
    ).rejects.toThrow();
  });
});
