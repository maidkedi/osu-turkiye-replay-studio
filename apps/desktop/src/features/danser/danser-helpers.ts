export type JsonRecord = Record<string, unknown>;

export function isPlainObject(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function deepCloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function deepMergeOverrides(
  base: JsonRecord,
  overrides: JsonRecord | undefined
): JsonRecord {
  const out = deepCloneJson(base);
  if (!overrides) return out;
  const mergeInto = (target: JsonRecord, source: JsonRecord): void => {
    for (const [key, value] of Object.entries(source)) {
      if (value === undefined) continue;
      if (isPlainObject(value) && isPlainObject(target[key])) {
        mergeInto(target[key] as JsonRecord, value);
      } else {
        target[key] = deepCloneJson(value);
      }
    }
  };
  mergeInto(out, overrides);
  return out;
}

export function getAtPath(obj: unknown, path: readonly string[]): unknown {
  let cur: unknown = obj;
  for (const key of path) {
    if (!isPlainObject(cur) || !(key in cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

export function setAtPath(
  root: JsonRecord,
  path: readonly string[],
  value: unknown
): JsonRecord {
  const next = deepCloneJson(root);
  let cur: JsonRecord = next;
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i]!;
    if (!isPlainObject(cur[key])) {
      cur[key] = {};
    }
    cur = cur[key] as JsonRecord;
  }
  cur[path[path.length - 1]!] = deepCloneJson(value);
  return next;
}

export function deleteAtPath(root: JsonRecord, path: readonly string[]): JsonRecord {
  const next = deepCloneJson(root);
  const stack: Array<{ parent: JsonRecord; key: string }> = [];
  let cur: JsonRecord = next;
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i]!;
    if (!isPlainObject(cur[key])) return next;
    stack.push({ parent: cur, key });
    cur = cur[key] as JsonRecord;
  }
  delete cur[path[path.length - 1]!];
  for (let i = stack.length - 1; i >= 0; i--) {
    const { parent, key } = stack[i]!;
    const child = parent[key];
    if (isPlainObject(child) && Object.keys(child).length === 0) {
      delete parent[key];
    }
  }
  return next;
}

export function valuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => valuesEqual(v, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => k in b && valuesEqual(a[k], b[k]));
  }
  return false;
}

/**
 * Returns ONLY keys that differ from `base` so persisted profile overrides stay minimal
 * and always inherit untouched defaults from `config/Render.json`.
 */
export function pruneMatchingOverrides(
  overrides: JsonRecord,
  base: JsonRecord
): JsonRecord {
  const result: JsonRecord = {};
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) continue;
    const baseVal = base[key];
    if (isPlainObject(value) && isPlainObject(baseVal)) {
      const nested = pruneMatchingOverrides(value, baseVal);
      if (Object.keys(nested).length > 0) {
        result[key] = nested;
      }
    } else if (!valuesEqual(value, baseVal)) {
      result[key] = deepCloneJson(value);
    }
  }
  return result;
}

export function countOverrideLeaves(overrides: unknown): number {
  if (!isPlainObject(overrides)) return 0;
  let count = 0;
  for (const value of Object.values(overrides)) {
    if (isPlainObject(value)) {
      if (isHsvColor(value)) {
        count += 1;
      } else {
        count += countOverrideLeaves(value);
      }
    } else if (value !== undefined) {
      count += 1;
    }
  }
  return count;
}

export function isHsvColor(
  value: unknown
): value is { Hue: number; Saturation: number; Value: number } {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length === 3 &&
    typeof value.Hue === "number" &&
    typeof value.Saturation === "number" &&
    typeof value.Value === "number"
  );
}

export function hsvToHex(h: number, s: number, v: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const val = Math.max(0, Math.min(1, v));
  const c = val * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = val - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = (n: number) => Math.round((n + m) * 255).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}
