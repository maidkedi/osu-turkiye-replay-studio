import { readFile } from "node:fs/promises";

/**
 * danser only skips an intro when the first note comes later than the approach time, and that
 * time depends on the mods. The slowest one (lazer's Difficulty Adjust at AR -10) is 3 seconds.
 */
const MAX_APPROACH_MS = 3000;

export function firstHitObjectMs(osuContent: string): number | null {
  let inHitObjects = false;
  let first: number | null = null;
  for (const rawLine of osuContent.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("[")) {
      inHitObjects = line === "[HitObjects]";
      continue;
    }
    if (!inHitObjects || line === "" || line.startsWith("//")) continue;
    const time = Number.parseFloat(line.split(",")[2] ?? "");
    if (Number.isFinite(time) && (first === null || time < first)) first = time;
  }
  return first;
}

/**
 * Whether danser skips the intro for both 1v1 players, whatever their mods. On a very short intro
 * it could skip for one and not the other, which puts the two recordings seconds apart.
 */
export async function introSkipsForBothPlayers(osuFilePath: string | null | undefined): Promise<boolean> {
  if (!osuFilePath) return false;
  try {
    const first = firstHitObjectMs(await readFile(osuFilePath, "utf-8"));
    return first !== null && first > MAX_APPROACH_MS;
  } catch {
    return false;
  }
}
