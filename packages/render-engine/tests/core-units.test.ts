import { describe, it, expect, afterEach } from "vitest";
import crypto from "node:crypto";
import { mkdtemp, readFile, rm, writeFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { unpackOskSkin } from "../src/osk-manager.js";
import { createPatchedDanserConfig } from "../src/config-patcher.js";
import { computeOverlayTiming } from "../src/timing.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe("osk-manager", () => {
  it("unpacks a nested-root .osk and flattens the single root folder", async () => {
    const skinsDir = await makeTempDir("skins-");
    const oskPath = path.join(skinsDir, "My Nested Skin v2.osk");

    const zip = new AdmZip();
    zip.addFile("My Nested Skin v2/skin.ini", Buffer.from("[General]\nName=Test"));
    zip.addFile("My Nested Skin v2/cursor.png", Buffer.from("fake-png-data"));
    await writeFile(oskPath, zip.toBuffer());

    const result = await unpackOskSkin(oskPath, path.join(skinsDir, "extracted"));

    expect(result.skinName).toMatch(/^__auto_My_Nested_Skin_v2_[0-9a-f]{8}$/);
    expect(result.flattenedSingleRoot).toBe(true);
    expect(result.fromCache).toBe(false);

    const skinIniPath = path.join(result.skinDir, "skin.ini");
    const s = await stat(skinIniPath);
    expect(s.isFile()).toBe(true);

    const content = await readFile(skinIniPath, "utf-8");
    expect(content).toContain("[General]");
  });

  it("returns fromCache on second unpack of the same .osk", async () => {
    const skinsDir = await makeTempDir("skins-cache-");
    const oskPath = path.join(skinsDir, "Repeat.osk");

    const zip = new AdmZip();
    zip.addFile("Repeat/skin.ini", Buffer.from("[General]\nName=Repeat"));
    await writeFile(oskPath, zip.toBuffer());

    const extractBase = path.join(skinsDir, "out");
    const first = await unpackOskSkin(oskPath, extractBase);
    expect(first.fromCache).toBe(false);

    const second = await unpackOskSkin(oskPath, extractBase);
    expect(second.fromCache).toBe(true);
    expect(second.skinDir).toBe(first.skinDir);
  });

  it("ignores zip-slip entries with path traversal", async () => {
    const skinsDir = await makeTempDir("skins-slipsafe-");
    const oskPath = path.join(skinsDir, "Evil.osk");

    const zip = new AdmZip();
    zip.addFile("SafeSkin/skin.ini", Buffer.from("[General]"));
    zip.addFile("placeholder.txt", Buffer.from("malicious"));
    const evilEntry = zip.getEntry("placeholder.txt");
    if (evilEntry) {
      evilEntry.entryName = "../../evil.txt";
    }
    await writeFile(oskPath, zip.toBuffer());

    const result = await unpackOskSkin(oskPath, path.join(skinsDir, "out"));

    const evilPath = path.resolve(result.skinDir, "..", "..", "evil.txt");
    let evilExists = true;
    try {
      await stat(evilPath);
    } catch {
      evilExists = false;
    }
    expect(evilExists).toBe(false);

    const skinIniPath = path.join(result.skinDir, "skin.ini");
    const s = await stat(skinIniPath);
    expect(s.isFile()).toBe(true);
  });
});

describe("config-patcher", () => {
  const baseConfigRelPath = "../../../config/Render.json";

  async function sha256File(filePath: string): Promise<string> {
    const buf = await readFile(filePath);
    return crypto.createHash("sha256").update(buf).digest("hex");
  }

  it("patches config for windows_nvenc and cleans up", async () => {
    const realConfigPath = path.resolve(import.meta.dirname, baseConfigRelPath);
    const hashBefore = await sha256File(realConfigPath);

    const danserDir = await makeTempDir("danser-");
    const tempOutputDir = await makeTempDir("temp-out-");

    const patched = await createPatchedDanserConfig({
      jobId: "test-win",
      baseRenderConfigPath: realConfigPath,
      danserDir,
      osuSongsDir: "/fake/songs",
      osuSkinsDir: "/fake/skins",
      osuReplaysDir: "/fake/replays",
      skinName: "DefaultSkin",
      tempOutputDir,
      platformProfile: "windows_nvenc",
      nvencAvailable: true
    });

    expect(patched.encoder).toBe("h264_nvenc");

    const settingsPath = path.join(danserDir, "settings", `auto_test-win.json`);
    const raw = JSON.parse(await readFile(settingsPath, "utf-8")) as Record<string, any>;

    expect(raw.General.OsuSongsDir).toBe("/fake/songs");
    expect(raw.General.OsuSkinsDir).toBe("/fake/skins");
    expect(raw.General.OsuReplaysDir).toBe("/fake/replays");
    expect(raw.Skin.CurrentSkin).toBe("DefaultSkin");
    expect(raw.Recording.OutputDir).toBe(tempOutputDir);
    expect(raw.Recording.Encoder).toBe("h264_nvenc");
    expect(raw.Recording.h264_nvenc.CQ).toBe(15);

    await patched.cleanup();

    let deleted = true;
    try { await stat(settingsPath); } catch { deleted = false; }
    expect(deleted).toBe(false);

    const hashAfter = await sha256File(realConfigPath);
    expect(hashAfter).toBe(hashBefore);
  });

  it("patches config for linux_x264 and cleans up", async () => {
    const realConfigPath = path.resolve(import.meta.dirname, baseConfigRelPath);
    const hashBefore = await sha256File(realConfigPath);

    const danserDir = await makeTempDir("danser-linux-");
    const tempOutputDir = await makeTempDir("temp-out-linux-");

    const patched = await createPatchedDanserConfig({
      jobId: "test-linux",
      baseRenderConfigPath: realConfigPath,
      danserDir,
      osuSongsDir: "/fake/songs",
      osuSkinsDir: "/fake/skins",
      osuReplaysDir: "/fake/replays",
      skinName: null,
      tempOutputDir,
      platformProfile: "linux_x264"
    });

    expect(patched.encoder).toBe("libx264");

    const settingsPath = path.join(danserDir, "settings", `auto_test-linux.json`);
    const raw = JSON.parse(await readFile(settingsPath, "utf-8")) as Record<string, any>;

    expect(raw.Recording.Encoder).toBe("libx264");
    expect(raw.Recording.libx264.CRF).toBe(14);

    await patched.cleanup();

    let deleted = true;
    try { await stat(settingsPath); } catch { deleted = false; }
    expect(deleted).toBe(false);

    const hashAfter = await sha256File(realConfigPath);
    expect(hashAfter).toBe(hashBefore);
  });
});

describe("timing", () => {
  it("computes standard overlay timing for a 15s video", () => {
    const result = computeOverlayTiming({
      videoDurationSec: 15,
      leadInHold: 2,
      resultsScreenTime: 5,
      timeline: { fadeOutDuration: 0.45 }
    });

    expect(result.fadeInStart).toBe(2);
    expect(result.resultsOffset).toBe(6);
    expect(result.hudEnd).toBe(9);
    expect(result.fadeOutStart).toBeCloseTo(8.55, 2);
    expect(result.fadeInDuration).toBe(0.45);
    expect(result.fadeOutDuration).toBe(0.45);
  });

  it("proportionally clamps fade durations on a very short video", () => {
    const result = computeOverlayTiming({
      videoDurationSec: 2.5,
      fadeInStartOverride: 2.0,
      resultsOffsetOverride: 0.1,
      timeline: { fadeInDuration: 0.45, fadeOutDuration: 0.45 }
    });

    const availableWindow = result.hudEnd - result.fadeInStart;
    expect(availableWindow).toBeCloseTo(0.4, 2);
    expect(result.fadeInDuration + result.fadeOutDuration).toBeLessThanOrEqual(0.41);
    expect(result.fadeInStart).toBe(2.0);
    expect(result.hudEnd).toBeCloseTo(2.4, 2);
  });

  it("handles fadeOutMode none with zero fade out", () => {
    const result = computeOverlayTiming({
      videoDurationSec: 15,
      leadInHold: 2,
      resultsScreenTime: 5,
      timeline: { fadeOutMode: "none" }
    });

    expect(result.fadeOutDuration).toBe(0);
    expect(result.resultsOffset).toBe(0);
  });
});
