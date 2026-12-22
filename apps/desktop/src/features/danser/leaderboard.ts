import { deepCloneJson, getAtPath, setAtPath, type JsonRecord } from "./danser-helpers";

/** "custom": Danser penceresinden seçilen Friends / Team modları. */
export type LeaderboardMode = "off" | "player" | "global" | "country" | "custom";

export const LEADERBOARD_OPTIONS: Array<{ id: Exclude<LeaderboardMode, "custom">; label: string }> = [
  { id: "off", label: "Kapalı" },
  { id: "player", label: "Sadece oyuncu" },
  { id: "global", label: "Global sıralama" },
  { id: "country", label: "Ülke sıralaması (osu!supporter)" }
];

const SCOREBOARD = ["Gameplay", "ScoreBoard"] as const;

/** The profile's leaderboard choice; anything the user has not changed comes from `defaults`. */
export function readLeaderboardMode(profile: JsonRecord | undefined, defaults: JsonRecord): LeaderboardMode {
  const read = (key: string) =>
    getAtPath(profile, [...SCOREBOARD, key]) ?? getAtPath(defaults, [...SCOREBOARD, key]);
  if (!read("Show")) return "off";
  if (read("HideOthers")) return "player";
  const mode = read("Mode") ?? "Normal";
  return mode === "Normal" ? "global" : mode === "Country" ? "country" : "custom";
}

export function applyLeaderboardMode(
  profile: JsonRecord | undefined,
  mode: Exclude<LeaderboardMode, "custom">
): JsonRecord {
  let next = deepCloneJson(profile ?? {});
  next = setAtPath(next, [...SCOREBOARD, "Show"], mode !== "off");
  if (mode === "off") return next;
  next = setAtPath(next, [...SCOREBOARD, "HideOthers"], mode === "player");
  if (mode === "player") return next;
  return setAtPath(next, [...SCOREBOARD, "Mode"], mode === "country" ? "Country" : "Normal");
}
