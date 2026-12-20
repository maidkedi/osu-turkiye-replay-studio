import { describe, expect, it } from "vitest";
import { AppSettingsSchema } from "@osu-render/contracts";
import { computeRemainingSeconds, formatEta } from "./eta.js";

describe("UltraSimpleMode ETA helper & settings schema", () => {
  it("computes remaining seconds accurately and guards noisy startup values", () => {
    expect(computeRemainingSeconds(0, 500)).toBeNull();
    expect(computeRemainingSeconds(1, 5_000)).toBeNull();
    expect(computeRemainingSeconds(25, 500)).toBeNull();
    expect(computeRemainingSeconds(25, 10_000)).toBe(30);
    expect(computeRemainingSeconds(50, 60_000)).toBe(60);
    expect(computeRemainingSeconds(100, 12_000)).toBe(0);
  });

  it("formats ETA in compact Turkish units", () => {
    expect(formatEta(null)).toBe("Hesaplanıyor...");
    expect(formatEta(0)).toBe("0sn");
    expect(formatEta(42)).toBe("42sn");
    expect(formatEta(95)).toBe("1dk 35sn");
    expect(formatEta(3_720)).toBe("1sa 02dk");
  });

  it("persists ultraSimpleMode and remembered .osutpl paths while staying backwards-compatible", () => {
    const legacy = AppSettingsSchema.parse({
      osuSongsDir: "C:/osu/Songs",
      osuSkinsDir: "C:/osu/Skins",
      osuReplaysDir: "C:/osu/Replays",
      danserBinPath: "danser-cli.exe",
      ffmpegBinPath: "ffmpeg.exe",
      ffprobeBinPath: "ffprobe.exe",
      renderConfigPath: "Render.json",
      cacheDir: "cache",
      outputDir: "output"
    });
    expect(legacy.ultraSimpleMode).toBeUndefined();

    const simple = AppSettingsSchema.parse({
      ...legacy,
      ultraSimpleMode: true,
      ultraSimpleLastHudBundlePath: "C:/packs/hud.osutpl",
      ultraSimpleLastThumbnailBundlePath: "C:/packs/thumb.osutpl"
    });
    expect(simple.ultraSimpleMode).toBe(true);
    expect(simple.ultraSimpleLastHudBundlePath).toBe("C:/packs/hud.osutpl");
    expect(simple.ultraSimpleLastThumbnailBundlePath).toBe("C:/packs/thumb.osutpl");
  });
});
