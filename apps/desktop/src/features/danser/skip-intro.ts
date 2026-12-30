import { deepCloneJson, getAtPath, setAtPath, type JsonRecord } from "./danser-helpers";

const ALWAYS_SKIP_INTRO = ["Gameplay", "AlwaysSkipIntro"] as const;

/** Whether the song's intro is skipped; anything the user has not changed comes from `defaults`. */
export function readSkipIntro(profile: JsonRecord | undefined, defaults: JsonRecord): boolean {
  return (getAtPath(profile, [...ALWAYS_SKIP_INTRO]) ?? getAtPath(defaults, [...ALWAYS_SKIP_INTRO])) === true;
}

export function applySkipIntro(profile: JsonRecord | undefined, skip: boolean): JsonRecord {
  return setAtPath(deepCloneJson(profile ?? {}), [...ALWAYS_SKIP_INTRO], skip);
}
