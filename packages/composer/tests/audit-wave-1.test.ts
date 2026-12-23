import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RenderContext } from "@osu-render/contracts";
import { resolveAssetPath } from "../src/renderer.js";

const makeContext = (overrides?: Partial<RenderContext>): RenderContext =>
  ({
    player: {
      name: "tester",
      country: "TR",
      avatarPath: undefined,
      mods: []
    },
    beatmap: {
      title: "Test Beatmap",
      artist: "Test Artist",
      difficulty: "Insane",
      backgroundPath: undefined
    },
    score: {
      score: 1234567,
      accuracy: 0.9876,
      n300: 400,
      n100: 10,
      n50: 2,
      nMiss: 0,
      nGeki: 50,
      nKatu: 30,
      combo: 500,
      maxCombo: 500
    },
    mods: [],
    timestamp: new Date("2024-01-01T00:00:00Z"),
    ...overrides
  }) as unknown as RenderContext;

let workspaceRoot: string;
let assetsRoot: string;
let outsideFile: string;

beforeEach(async () => {
  workspaceRoot = await mkdtemp(path.join(tmpdir(), "audit-wave-1-"));
  assetsRoot = path.join(workspaceRoot, "assets");
  await mkdir(assetsRoot, { recursive: true });

  // file inside assetsRoot
  await writeFile(path.join(assetsRoot, "inside.png"), "inside");

  // file outside both roots (sibling of workspaceRoot)
  outsideFile = path.join(workspaceRoot, "..", path.basename(workspaceRoot) + "-outside.png");
  await writeFile(outsideFile, "outside");
});

afterEach(async () => {
  await rm(workspaceRoot, { recursive: true, force: true });
  await rm(outsideFile, { recursive: true, force: true });
});

describe("resolveAssetPath confinement", () => {
  it("rejects relative traversal escaping assetsRoot/workspaceRoot even if the target exists", async () => {
    const result = await resolveAssetPath("../../outside.png", makeContext(), {
      assetsRoot,
      workspaceRoot
    });
    expect(result).toBeNull();
  });

  it("rejects static absolute paths outside assetsRoot/workspaceRoot even if the target exists", async () => {
    const result = await resolveAssetPath(outsideFile, makeContext(), {
      assetsRoot,
      workspaceRoot
    });
    expect(result).toBeNull();
  });

  it("allows relative files inside assetsRoot", async () => {
    const result = await resolveAssetPath("inside.png", makeContext(), {
      assetsRoot,
      workspaceRoot
    });
    expect(result).toBe(path.join(assetsRoot, "inside.png"));
  });

  it("allows dynamic bound absolute avatar path outside assetsRoot when it exists", async () => {
    const context = makeContext({
      player: {
        userId: 1,
        username: "tester",
        avatarPath: outsideFile,
        countryCode: "TR",
        globalRank: 1,
        countryRank: 1
      }
    });

    const result = await resolveAssetPath("{{player.avatarPath}}", context, {
      assetsRoot,
      workspaceRoot
    });
    expect(result).toBe(path.resolve(outsideFile));
  });
});
