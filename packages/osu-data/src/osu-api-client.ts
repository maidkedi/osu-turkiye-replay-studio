import dns from "node:dns";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  PlaystyleInputSchema,
  RenderPlayerSchema,
  type PlayerCardData,
  type PlaystyleInput,
  type RenderPlayer
} from "@osu-render/contracts";
import { createHash } from "node:crypto";
import { extractPlayerCardData } from "./player-card-data.js";

try {
  dns.setDefaultResultOrder("ipv4first");
} catch {
  // Ignore on runtimes that do not support setDefaultResultOrder.
}

export interface OsuApiOptions {
  clientId?: string | null;
  clientSecret?: string | null;
  cacheDir: string;
  fetchFn?: typeof fetch;
  fallback?: Partial<RenderPlayer>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

const TOKEN_URL = "https://osu.ppy.sh/oauth/token";
const TOKEN_SKEW_MS = 60_000;
const DEFAULT_API_TIMEOUT_MS = 12_000;

function createApiSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(Math.max(500, Math.trunc(timeoutMs)));
  if (!externalSignal) {
    return timeoutSignal;
  }
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([timeoutSignal, externalSignal]);
  }
  const controller = new AbortController();
  const abort = (reason: unknown): void => {
    if (!controller.signal.aborted) {
      controller.abort(reason);
    }
  };
  if (externalSignal.aborted) {
    abort(externalSignal.reason);
    return controller.signal;
  }
  timeoutSignal.addEventListener("abort", () => abort(timeoutSignal.reason), { once: true });
  externalSignal.addEventListener("abort", () => abort(externalSignal.reason), { once: true });
  return controller.signal;
}

function resolveFetch(options: OsuApiOptions): typeof fetch | null {
  if (typeof options.fetchFn === "function") return options.fetchFn;
  if (typeof globalThis.fetch === "function") return globalThis.fetch.bind(globalThis);
  return null;
}

function resolveClientId(options: OsuApiOptions): string | null {
  const value = options.clientId ?? process.env.OSU_CLIENT_ID ?? null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveClientSecret(options: OsuApiOptions): string | null {
  const value = options.clientSecret ?? process.env.OSU_CLIENT_SECRET ?? null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function tokenCachePath(options: OsuApiOptions): string {
  return path.join(options.cacheDir, "osu-api-token.json");
}

export async function getOsuClientCredentialsToken(
  options: OsuApiOptions
): Promise<string | null> {
  const clientId = resolveClientId(options);
  const clientSecret = resolveClientSecret(options);
  if (!clientId || !clientSecret) return null;

  const fetchFn = resolveFetch(options);
  if (!fetchFn) return null;

  const cachePath = tokenCachePath(options);

  try {
    const raw = await readFile(cachePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<CachedToken>;
    if (
      typeof parsed.accessToken === "string" &&
      parsed.accessToken.length > 0 &&
      typeof parsed.expiresAtMs === "number" &&
      Number.isFinite(parsed.expiresAtMs) &&
      parsed.expiresAtMs - Date.now() > TOKEN_SKEW_MS
    ) {
      return parsed.accessToken;
    }
  } catch {
    // cache missing or unreadable: fall through to a fresh request
  }

  if (options.signal?.aborted) return null;

  try {
    const response = await fetchFn(TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "client_credentials",
        scope: "public"
      }),
      signal: createApiSignal(options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS, options.signal)
    });

    if (!response.ok) return null;

    const payload = (await response.json()) as unknown;
    if (payload === null || typeof payload !== "object") return null;

    const record = payload as Record<string, unknown>;
    const accessToken = record.access_token;
    const expiresIn = record.expires_in;

    if (typeof accessToken !== "string" || accessToken.length === 0) {
      return null;
    }

    const seconds =
      typeof expiresIn === "number" && Number.isFinite(expiresIn) ? expiresIn : 0;
    const expiresAtMs = Date.now() + seconds * 1000;

    try {
      await mkdir(options.cacheDir, { recursive: true });
      const cached: CachedToken = { accessToken, expiresAtMs };
      await writeFile(cachePath, JSON.stringify(cached, null, 2), "utf8");
    } catch {
      // caching is best effort only
    }

    return accessToken;
  } catch {
    return null;
  }
}

async function fileExists(target: string): Promise<boolean> {
  try {
    const info = await stat(target);
    return info.isFile();
  } catch {
    return false;
  }
}

function buildFallbackPlayer(
  usernameOrId: string,
  options: OsuApiOptions
): RenderPlayer {
  const fallback = options.fallback ?? {};
  const trimmed = usernameOrId.trim();
  return {
    userId: fallback.userId ?? null,
    username: fallback.username ?? (trimmed.length > 0 ? trimmed : "Player"),
    avatarPath: fallback.avatarPath ?? null,
    countryCode: (fallback.countryCode ?? "XX").toUpperCase(),
    globalRank: fallback.globalRank ?? null,
    countryRank: fallback.countryRank ?? null,
    ...(fallback.playstyle ? { playstyle: fallback.playstyle } : {})
  };
}

/**
 * Uzaktaki bir resmi (rozet) önbelleğe indirir; dosya adı adresin özetidir, aynı rozet bir daha
 * indirilmez. Hata olursa null (kart o rozet için gri kutu çizer).
 */
async function cacheRemoteImage(
  fetchFn: typeof fetch,
  url: string | null,
  dir: string,
  options: OsuApiOptions
): Promise<string | null> {
  if (!url || !/^https:\/\//i.test(url)) return null;
  const ext = (path.extname(new URL(url).pathname).toLowerCase().match(/^\.(png|jpe?g|gif|webp)$/)?.[0]) ?? ".png";
  const target = path.join(dir, `${createHash("sha1").update(url).digest("hex")}${ext}`);
  if (await fileExists(target)) return target;
  try {
    const response = await fetchFn(url, {
      method: "GET",
      signal: createApiSignal(options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS, options.signal)
    });
    if (!response.ok) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length === 0) return null;
    await mkdir(dir, { recursive: true });
    await writeFile(target, buffer);
    return target;
  } catch {
    return null;
  }
}

export async function resolvePlayerProfile(
  usernameOrId: string,
  options: OsuApiOptions
): Promise<RenderPlayer> {
  const fallbackPlayer = buildFallbackPlayer(usernameOrId, options);

  const token = await getOsuClientCredentialsToken(options);
  if (!token) {
    return RenderPlayerSchema.parse(fallbackPlayer);
  }

  const fetchFn = resolveFetch(options);
  if (!fetchFn) {
    return RenderPlayerSchema.parse(fallbackPlayer);
  }

  if (options.signal?.aborted) {
    return RenderPlayerSchema.parse(fallbackPlayer);
  }

  try {
    const endpoint = `https://osu.ppy.sh/api/v2/users/${encodeURIComponent(
      usernameOrId.trim()
    )}/osu`;

    const response = await fetchFn(endpoint, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json"
      },
      signal: createApiSignal(options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS, options.signal)
    });

    if (!response.ok) {
      return RenderPlayerSchema.parse(fallbackPlayer);
    }

    const payload = (await response.json()) as unknown;
    if (payload === null || typeof payload !== "object") {
      return RenderPlayerSchema.parse(fallbackPlayer);
    }

    const record = payload as Record<string, unknown>;

    const id = typeof record.id === "number" ? record.id : null;
    const username =
      typeof record.username === "string" && record.username.length > 0
        ? record.username
        : fallbackPlayer.username;

    const rawCountry =
      typeof record.country_code === "string" ? record.country_code.trim() : "";
    const countryCode =
      rawCountry.length === 2 ? rawCountry.toUpperCase() : "XX";

    const statisticsRaw: Record<string, unknown> | null =
      record.statistics !== null && typeof record.statistics === "object"
        ? (record.statistics as Record<string, unknown>)
        : null;

    const globalRank =
      statisticsRaw &&
      typeof statisticsRaw.global_rank === "number" &&
      Number.isFinite(statisticsRaw.global_rank) &&
      statisticsRaw.global_rank > 0
        ? statisticsRaw.global_rank
        : null;

    const countryRank =
      statisticsRaw &&
      typeof statisticsRaw.country_rank === "number" &&
      Number.isFinite(statisticsRaw.country_rank) &&
      statisticsRaw.country_rank > 0
        ? statisticsRaw.country_rank
        : null;

    let playstyle: PlaystyleInput[] | undefined;
    if (Array.isArray(record.playstyle)) {
      const parsedStyles: PlaystyleInput[] = [];
      for (const entry of record.playstyle) {
        const result = PlaystyleInputSchema.safeParse(
          typeof entry === "string" ? entry.trim().toLowerCase() : entry
        );
        if (result.success && !parsedStyles.includes(result.data)) {
          parsedStyles.push(result.data);
        }
      }
      if (parsedStyles.length > 0) {
        playstyle = parsedStyles;
      }
    }
    if (!playstyle && fallbackPlayer.playstyle) {
      playstyle = fallbackPlayer.playstyle;
    }

    let avatarPath: string | null = fallbackPlayer.avatarPath;

    if (id !== null) {
      const avatarUrl =
        typeof record.avatar_url === "string" && record.avatar_url.length > 0
          ? record.avatar_url
          : `https://a.ppy.sh/${id}`;

      const avatarDir = path.join(options.cacheDir, "avatars");
      const avatarPathOnDisk = path.join(avatarDir, `${id}.png`);

      if (!(await fileExists(avatarPathOnDisk))) {
        try {
          const avatarResponse = await fetchFn(avatarUrl, {
            method: "GET",
            signal: createApiSignal(options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS, options.signal)
          });
          if (avatarResponse.ok) {
            const buffer = Buffer.from(await avatarResponse.arrayBuffer());
            if (buffer.length > 0) {
              await mkdir(avatarDir, { recursive: true });
              await writeFile(avatarPathOnDisk, buffer);
              avatarPath = avatarPathOnDisk;
            }
          }
        } catch {
          avatarPath = fallbackPlayer.avatarPath;
        }
      } else {
        avatarPath = avatarPathOnDisk;
      }
    }

    // Oyuncu kartı: aynı cevaptan (ek istek yok). Rozet resimleri avatar gibi önbelleğe iner;
    // render sırasında internete bağımlı olunmaz.
    let card: PlayerCardData | undefined;
    const extracted = extractPlayerCardData(record, "osu");
    if (extracted) {
      card = extracted.data;
      card.badges = await Promise.all(
        card.badges.map(async (badge, i) => ({
          ...badge,
          imagePath: await cacheRemoteImage(
            fetchFn,
            extracted.badgeUrls[i],
            path.join(options.cacheDir, "badges"),
            options
          )
        }))
      );
    }

    const player: RenderPlayer = {
      userId: id,
      username,
      avatarPath,
      countryCode,
      globalRank,
      countryRank,
      ...(playstyle ? { playstyle } : {}),
      ...(card ? { card } : {})
    };

    return RenderPlayerSchema.parse(player);
  } catch {
    return RenderPlayerSchema.parse(fallbackPlayer);
  }
}

/**
 * Best-effort lookup of official osu! API v2 score PP for comparison display.
 * Never throws; returns null when offline, unauthenticated, or score not found.
 */
export async function resolveOfficialScorePp(
  onlineScoreId: string | null | undefined,
  options: OsuApiOptions
): Promise<number | null> {
  if (!onlineScoreId) return null;
  const trimmed = onlineScoreId.trim();
  if (trimmed.length === 0 || trimmed === "0" || !/^\d+$/.test(trimmed)) {
    return null;
  }

  const token = await getOsuClientCredentialsToken(options);
  if (!token) return null;

  const fetchFn = resolveFetch(options);
  if (!fetchFn) return null;

  if (options.signal?.aborted) return null;

  try {
    const response = await fetchFn(
      `https://osu.ppy.sh/api/v2/scores/osu/${encodeURIComponent(trimmed)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json"
        },
        signal: createApiSignal(options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS, options.signal)
      }
    );
    if (!response.ok) return null;

    const payload = (await response.json()) as unknown;
    if (payload === null || typeof payload !== "object") return null;
    const rawPp = (payload as Record<string, unknown>).pp;
    if (typeof rawPp === "number" && Number.isFinite(rawPp) && rawPp >= 0) {
      return Number(rawPp.toFixed(2));
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Best-effort lookup of beatmapset_id from osu! API v2 by beatmap MD5 checksum.
 * Never throws; returns null when unauthenticated, offline, or not found.
 */
export async function lookupBeatmapSetIdByMd5(
  md5: string,
  options: OsuApiOptions
): Promise<number | null> {
  const normalized = md5.trim().toLowerCase();
  if (normalized.length === 0) return null;

  const token = await getOsuClientCredentialsToken(options);
  if (!token) return null;

  const fetchFn = resolveFetch(options);
  if (!fetchFn) return null;

  if (options.signal?.aborted) return null;

  try {
    const response = await fetchFn(
      `https://osu.ppy.sh/api/v2/beatmaps/lookup?checksum=${encodeURIComponent(normalized)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json"
        },
        signal: createApiSignal(options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS, options.signal)
      }
    );
    if (!response.ok) return null;

    const payload = (await response.json()) as unknown;
    if (payload === null || typeof payload !== "object") return null;
    const setId = (payload as Record<string, unknown>).beatmapset_id;
    if (typeof setId === "number" && Number.isInteger(setId) && setId > 0) {
      return setId;
    }
    return null;
  } catch {
    return null;
  }
}
