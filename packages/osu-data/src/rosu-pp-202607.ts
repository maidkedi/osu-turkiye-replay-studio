/**
 * Pure Node.js WebAssembly loader and typed wrapper for the vendored
 * `rosu_pp_202607` PP calculation engine.
 *
 * This module deliberately avoids every browser/DOM API: it only touches
 * `node:fs`, `node:module`, `node:path` and `node:url`.
 */

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const ROSU_PP_ENGINE_ID = "rosu-pp-202607" as const;

export interface RosuPp202607Input {
  osuContent: string | Uint8Array;
  modsBitmask: number;
  lazer?: boolean;
  mode?: number;
  clockRate?: number;
  maxCombo?: number;
  n300?: number;
  n100?: number;
  n50?: number;
  nMiss?: number;
  nGeki?: number;
  nKatu?: number;
  legacyTotalScore?: number;
  sliderEndHits?: number;
  largeTickHits?: number;
  smallTickHits?: number;
  passedObjects?: number;
}

export interface RosuPp202607Result {
  engine: typeof ROSU_PP_ENGINE_ID;
  starRating: number;
  pp: number;
  rawStarRating: number;
  rawPp: number;
  maxPossibleCombo: number;
  ppAim: number;
  ppSpeed: number;
  ppAcc: number;
  ppReading: number;
  ppFlashlight: number;
  effectiveMissCount: number;
  ar: number;
  od: number;
  nSliders: number;
  nCircles: number;
  nSpinners: number;
  nLargeTicks: number;
  mode: number;
  lazer: boolean;
}

interface WasmMemory {
  readonly buffer: ArrayBuffer;
}

interface WasmGlobal {
  Memory: new (...args: unknown[]) => WasmMemory;
  Module: new (bytes: Uint8Array) => object;
  Instance: new (mod: object, imports?: Record<string, unknown>) => {
    exports: Record<string, unknown>;
  };
}

interface RosuPpExports {
  memory: WasmMemory;
  wasm_alloc(len: number): number;
  wasm_dealloc(ptr: number, len: number): void;
  calculate_score(
    mapPtr: number,
    mapLen: number,
    paramsPtr: number,
    paramsLen: number,
    outPtr: number,
    outLen: number,
  ): number;
}

const WASM_FILENAME = "rosu_pp_202607.wasm";

/** Module-level singleton cache of the instantiated WASM exports. */
let cachedExports: RosuPpExports | null = null;

/**
 * Resolves the filesystem path of the vendored WASM module, probing a fixed
 * sequence of candidates and returning the first one that actually exists.
 */
export function resolveRosuPpWasmPath(): string {
  const searched: string[] = [];
  const candidates: string[] = [];

  const envPath = process.env.OSU_PP_WASM_PATH;
  if (typeof envPath === "string" && envPath.trim().length > 0) {
    candidates.push(envPath.trim());
  }

  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  candidates.push(
    path.resolve(moduleDir, "..", "vendor", "rosu-pp-202607", WASM_FILENAME),
    path.resolve(moduleDir, ".", "vendor", "rosu-pp-202607", WASM_FILENAME),
    path.resolve(
      moduleDir,
      "..",
      "..",
      "..",
      "packages",
      "osu-data",
      "vendor",
      "rosu-pp-202607",
      WASM_FILENAME,
    ),
  );

  const resourcesPath = (
    process as NodeJS.Process & { resourcesPath?: string }
  ).resourcesPath;
  if (typeof resourcesPath === "string" && resourcesPath.length > 0) {
    candidates.push(
      path.join(resourcesPath, "rosu-pp-202607", WASM_FILENAME),
      path.join(
        resourcesPath,
        "app.asar.unpacked",
        "dist-electron",
        "vendor",
        "rosu-pp-202607",
        WASM_FILENAME,
      ),
      path.join(
        resourcesPath,
        "app.asar.unpacked",
        "node_modules",
        "@osu-render",
        "osu-data",
        "vendor",
        "rosu-pp-202607",
        WASM_FILENAME,
      ),
    );
  }

  try {
    const resolved = createRequire(import.meta.url).resolve(
      "@osu-render/osu-data/vendor/rosu-pp-202607/rosu_pp_202607.wasm",
    );
    candidates.push(resolved);
    if (resolved.includes("app.asar")) {
      candidates.push(resolved.replace("app.asar", "app.asar.unpacked"));
    }
  } catch {
    // Package resolution is optional; ignore failures.
  }

  candidates.push(
    path.resolve(
      process.cwd(),
      "packages",
      "osu-data",
      "vendor",
      "rosu-pp-202607",
      WASM_FILENAME,
    ),
  );

  for (const candidate of candidates) {
    searched.push(candidate);
    try {
      if (existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Path probing must never throw.
    }
  }

  throw new Error(
    "Unable to locate the vendored rosu-pp-202607 WebAssembly module (" +
      `${WASM_FILENAME}).\n` +
      "Set the OSU_PP_WASM_PATH environment variable, or ensure one of the " +
      "following locations exists:\n" +
      searched.map((p) => `  - ${p}`).join("\n"),
  );
}

/**
 * Lazily instantiates the WASM module and caches its exports.
 */
function getRosuPpExports(): RosuPpExports {
  if (cachedExports !== null) {
    return cachedExports;
  }

  const wasm = (globalThis as unknown as { WebAssembly?: WasmGlobal }).WebAssembly;
  if (!wasm) {
    throw new Error("Node.js WebAssembly runtime is unavailable.");
  }

  const wasmPath = resolveRosuPpWasmPath();
  const bytes = readFileSync(wasmPath);
  const module = new wasm.Module(bytes);
  const instance = new wasm.Instance(module, {});
  const exports = instance.exports as unknown as Partial<RosuPpExports>;

  if (
    !(exports.memory instanceof wasm.Memory) ||
    typeof exports.wasm_alloc !== "function" ||
    typeof exports.wasm_dealloc !== "function" ||
    typeof exports.calculate_score !== "function"
  ) {
    throw new Error(
      `The WebAssembly module at ${wasmPath} is missing required exports ` +
        "(memory, wasm_alloc, wasm_dealloc, calculate_score).",
    );
  }

  cachedExports = exports as RosuPpExports;
  return cachedExports;
}

function optNum(v: number | undefined): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : -1;
}

function safeRound(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Number(value.toFixed(2));
}

/**
 * Calculates difficulty rating and PP for a beatmap (given as `.osu` content)
 * using the vendored rosu-pp-202607 engine.
 */
export function calculateRosuPp202607(
  input: RosuPp202607Input,
): RosuPp202607Result {
  const exports = getRosuPpExports();

  const mapBytes: Uint8Array =
    typeof input.osuContent === "string"
      ? Buffer.from(input.osuContent, "utf8")
      : input.osuContent;

  let mods = input.modsBitmask >>> 0;
  if ((mods & 512) !== 0) {
    mods |= 64; // NC implies DT
  }
  if ((mods & 16384) !== 0) {
    mods |= 32; // PF implies SD
  }
  mods = mods >>> 0;

  const params = new Float64Array(16);
  params[0] = optNum(input.mode);
  params[1] = mods;
  params[2] = (input.lazer ?? false) ? 1 : 0;
  params[3] =
    typeof input.clockRate === "number" &&
    Number.isFinite(input.clockRate) &&
    input.clockRate > 0
      ? input.clockRate
      : -1;
  params[4] = optNum(input.maxCombo);
  params[5] = optNum(input.n300);
  params[6] = optNum(input.n100);
  params[7] = optNum(input.n50);
  params[8] = optNum(input.nMiss);
  params[9] = optNum(input.nGeki);
  params[10] = optNum(input.nKatu);
  params[11] = optNum(input.legacyTotalScore);
  params[12] = optNum(input.sliderEndHits);
  params[13] = optNum(input.largeTickHits);
  params[14] = optNum(input.smallTickHits);
  params[15] = optNum(input.passedObjects);

  const mapLen = mapBytes.byteLength;
  if (mapLen === 0) {
    throw new Error(`${ROSU_PP_ENGINE_ID} requires non-empty .osu beatmap content.`);
  }
  const paramsBytes = 16 * 8;
  const outBytes = 16 * 8;

  // Allocate BEFORE touching memory.buffer so growth cannot detach views.
  const mapPtr = exports.wasm_alloc(mapLen);
  if (mapPtr === 0) {
    throw new Error(`${ROSU_PP_ENGINE_ID} failed to allocate ${mapLen} bytes in WASM memory.`);
  }
  let paramsPtr = 0;
  let outPtr = 0;

  try {
    paramsPtr = exports.wasm_alloc(paramsBytes);
    outPtr = exports.wasm_alloc(outBytes);
    if (paramsPtr === 0 || outPtr === 0) {
      throw new Error(`${ROSU_PP_ENGINE_ID} failed to allocate parameter buffers in WASM memory.`);
    }

    const mapView = new Uint8Array(exports.memory.buffer, mapPtr, mapLen);
    mapView.set(mapBytes);

    const paramsView = new Float64Array(exports.memory.buffer, paramsPtr, 16);
    paramsView.set(params);

    const rc = exports.calculate_score(
      mapPtr,
      mapLen,
      paramsPtr,
      16,
      outPtr,
      16,
    );

    if (rc !== 0) {
      let reason = "unknown error";
      if (rc === 1) {
        reason = "invalid arguments";
      } else if (rc === 2) {
        reason = "beatmap decode failed";
      } else if (rc === 3) {
        reason = "mode conversion failed";
      }
      throw new Error(
        `${ROSU_PP_ENGINE_ID} calculate_score failed with code ${rc} (${reason}).`,
      );
    }

    const outView = new Float64Array(exports.memory.buffer, outPtr, 16);
    const out = new Float64Array(16);
    out.set(outView);

    const rawStarRating = out[0];
    const rawPp = out[1];
    const lazer = params[2] === 1;

    return {
      engine: ROSU_PP_ENGINE_ID,
      starRating: safeRound(rawStarRating),
      pp: safeRound(rawPp),
      rawStarRating: Number.isFinite(rawStarRating) ? rawStarRating : 0,
      rawPp: Number.isFinite(rawPp) ? rawPp : 0,
      maxPossibleCombo: out[2],
      ppAim: out[3],
      ppSpeed: out[4],
      ppAcc: out[5],
      ppReading: out[6],
      ppFlashlight: out[7],
      effectiveMissCount: out[8],
      ar: out[9],
      od: out[10],
      nSliders: out[11],
      nCircles: out[12],
      nSpinners: out[13],
      nLargeTicks: out[14],
      mode: Number.isFinite(out[15]) ? out[15] : params[0],
      lazer,
    };
  } finally {
    if (outPtr !== 0) {
      try {
        exports.wasm_dealloc(outPtr, outBytes);
      } catch {
        // Ignore deallocation failures.
      }
    }
    if (paramsPtr !== 0) {
      try {
        exports.wasm_dealloc(paramsPtr, paramsBytes);
      } catch {
        // Ignore deallocation failures.
      }
    }
    try {
      exports.wasm_dealloc(mapPtr, mapLen);
    } catch {
      // Ignore deallocation failures.
    }
  }
}
