import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolvePlayerProfile } from "../src/osu-api-client.js";

const SAMPLE_USER = {
  id: 15687371,
  username: "oyuncu",
  country_code: "TR",
  avatar_url: "https://a.ppy.sh/15687371",
  statistics: { global_rank: 125127, country_rank: 1035 }
};

describe("resolvePlayerProfile failures", () => {
  let cacheDir: string;
  beforeAll(async () => {
    cacheDir = await mkdtemp(path.join(os.tmpdir(), "osu-profile-fail-"));
  });
  afterAll(async () => {
    await rm(cacheDir, { recursive: true, force: true });
  });

  const freshDir = async (name: string): Promise<string> => mkdtemp(path.join(cacheDir, `${name}-`));

  it("drops a cached token the API rejects (401) and retries once with a fresh one", async () => {
    const dir = await freshDir("401");
    // Süresi dolmamış ama osu!'nun artık kabul etmediği eski bir token.
    await writeFile(
      path.join(dir, "osu-api-token.json"),
      JSON.stringify({ accessToken: "eski", expiresAtMs: Date.now() + 3_600_000 }),
      "utf8"
    );
    const auth: string[] = [];
    const mockFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url.includes("/oauth/token")) {
        return new Response(JSON.stringify({ access_token: "yeni", expires_in: 3600 }), { status: 200 });
      }
      if (url.includes("/api/v2/users/")) {
        const header = new Headers(init?.headers).get("Authorization") ?? "";
        auth.push(header);
        return header === "Bearer yeni"
          ? new Response(JSON.stringify(SAMPLE_USER), { status: 200 })
          : new Response("{}", { status: 401 });
      }
      return new Response(Buffer.from("AVATAR"), { status: 200 });
    };
    const warnings: string[] = [];
    const player = await resolvePlayerProfile("oyuncu", {
      clientId: "1",
      clientSecret: "s",
      cacheDir: dir,
      fetchFn: mockFetch as unknown as typeof fetch,
      onWarning: (w) => warnings.push(w)
    });
    expect(auth).toEqual(["Bearer eski", "Bearer yeni"]);
    expect(player.countryCode).toBe("TR");
    expect(player.globalRank).toBe(125127);
    expect(player.countryRank).toBe(1035);
    expect(player.avatarPath).not.toBeNull();
    expect(warnings).toEqual([]);
    const cached = JSON.parse(await readFile(path.join(dir, "osu-api-token.json"), "utf8"));
    expect(cached).toMatchObject({ accessToken: "yeni", clientId: "1" });
  });

  it("does not reuse a cached token taken with another Client ID", async () => {
    const dir = await freshDir("client");
    await writeFile(
      path.join(dir, "osu-api-token.json"),
      JSON.stringify({ accessToken: "baska", expiresAtMs: Date.now() + 3_600_000, clientId: "999" }),
      "utf8"
    );
    let tokenRequests = 0;
    const mockFetch = async (input: string | URL): Promise<Response> => {
      const url = String(input);
      if (url.includes("/oauth/token")) {
        tokenRequests += 1;
        return new Response(JSON.stringify({ access_token: "yeni", expires_in: 3600 }), { status: 200 });
      }
      if (url.includes("/api/v2/users/")) return new Response(JSON.stringify(SAMPLE_USER), { status: 200 });
      return new Response(Buffer.from("AVATAR"), { status: 200 });
    };
    const player = await resolvePlayerProfile("oyuncu", {
      clientId: "1",
      clientSecret: "s",
      cacheDir: dir,
      fetchFn: mockFetch as unknown as typeof fetch
    });
    expect(tokenRequests).toBe(1);
    expect(player.countryCode).toBe("TR");
  });

  it("warns instead of silently falling back when the player is not found", async () => {
    const dir = await freshDir("404");
    const mockFetch = async (input: string | URL): Promise<Response> => {
      const url = String(input);
      if (url.includes("/oauth/token")) {
        return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    };
    const warnings: string[] = [];
    const player = await resolvePlayerProfile("eski_ad", {
      clientId: "1",
      clientSecret: "s",
      cacheDir: dir,
      fetchFn: mockFetch as unknown as typeof fetch,
      onWarning: (w) => warnings.push(w)
    });
    expect(player.countryCode).toBe("XX");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("eski_ad");
    expect(warnings[0]).toContain("bulunamadı");
  });

  it("warns when the token request is rejected (wrong credentials)", async () => {
    const dir = await freshDir("token");
    const mockFetch = async (): Promise<Response> => new Response("{}", { status: 401 });
    const warnings: string[] = [];
    await resolvePlayerProfile("oyuncu", {
      clientId: "1",
      clientSecret: "yanlis",
      cacheDir: dir,
      fetchFn: mockFetch as unknown as typeof fetch,
      onWarning: (w) => warnings.push(w)
    });
    expect(warnings.some((w) => w.includes("Client ID / Client Secret"))).toBe(true);
    expect(warnings.some((w) => w.includes("osu! profili alınamadı"))).toBe(true);
  });

  it("stays silent without credentials (offline mode is a choice)", async () => {
    const warnings: string[] = [];
    const player = await resolvePlayerProfile("oyuncu", {
      clientId: null,
      clientSecret: null,
      cacheDir: await freshDir("offline"),
      onWarning: (w) => warnings.push(w)
    });
    expect(player.countryCode).toBe("XX");
    expect(warnings).toEqual([]);
  });
});
