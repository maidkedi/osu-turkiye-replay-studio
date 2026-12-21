import type { RenderContext } from "@osu-render/contracts";

export interface ResolvedBinding {
  text: string;
  hasEmptyToken: boolean;
  hadTokens: boolean;
}

export function getContextValue(context: RenderContext, dottedPath: string): unknown {
  const trimmedPath = dottedPath.trim();
  if (trimmedPath === "score.gameModeSlug") {
    const mode = context.score.gameMode ?? 0;
    return mode === 1 ? "taiko" : mode === 2 ? "catch" : mode === 3 ? "mania" : "osu";
  }
  const parts = trimmedPath.split(".");
  let current: unknown = context;
  for (const part of parts) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

export function formatBoundValue(dottedPath: string, value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "";
    if (
      dottedPath === "player.globalRank" ||
      dottedPath === "player.countryRank" ||
      dottedPath === "score.maxCombo"
    ) {
      return Math.round(value).toLocaleString("en-US");
    }
    if (dottedPath === "beatmap.starRating" || dottedPath === "score.accuracy") {
      return value.toFixed(2);
    }
    if (dottedPath === "score.pp") {
      return String(Math.round(value));
    }
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map(String).join(",");
  }
  return String(value);
}

export function resolveTemplateString(template: string, context: RenderContext): ResolvedBinding {
  const tokenRegex = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;
  let hasEmptyToken = false;
  let hadTokens = false;

  const text = template.replace(tokenRegex, (_match, key: string) => {
    hadTokens = true;
    const raw = getContextValue(context, key);
    const formatted = formatBoundValue(key, raw);
    if (raw === null || raw === undefined || formatted.trim() === "") {
      hasEmptyToken = true;
    }
    return formatted;
  });

  return { text, hasEmptyToken, hadTokens };
}

export function resolveModsList(
  modsField: string | readonly string[],
  context: RenderContext
): string[] {
  if (typeof modsField !== "string") {
    return modsField
      .map((m) => m.trim().toUpperCase())
      .filter(Boolean);
  }

  const trimmed = modsField.trim();
  if (trimmed === "{{score.mods}}") {
    return context.score.mods.map((m) => m.trim().toUpperCase()).filter(Boolean);
  }

  const resolved = resolveTemplateString(modsField, context);
  return resolved.text
    .split(/[\s,|]+/)
    .map((m) => m.trim().toUpperCase())
    .filter(Boolean);
}
