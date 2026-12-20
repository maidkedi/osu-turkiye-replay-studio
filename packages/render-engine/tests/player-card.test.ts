import { describe, expect, it } from "vitest";

import { PlayerCardOptionsSchema } from "@osu-render/contracts";
import { buildFfmpegOverlayArgs } from "../src/ffmpeg-compositor.js";
import {
  correlateEnvelopes,
  findFadeInEnd,
  isConfidentMatch,
  parseBrightnessSeries,
  speedFromModsBitmask
} from "../src/intro-sync.js";
import { mergeDanserOverrides, planCardDanser, resolveCardTimeline } from "../src/player-card-plan.js";

const opts = (o: unknown = {}) => PlayerCardOptionsSchema.parse({ enabled: true, ...(o as object) });

describe("findFadeInEnd (danser'ın siyah açılışı)", () => {
  it("finds the frame where the fade-in reaches the plateau", () => {
    const fps = 60;
    const series: Array<[number, number]> = [];
    for (let i = 0; i < 180; i++) {
      const t = i / fps;
      // 0,45 sn siyah (16), 0,45–0,95 arası yükseliş, sonra 120'de düz
      const y = t < 0.45 ? 16 : t < 0.95 ? 16 + ((t - 0.45) / 0.5) * 104 : 120;
      series.push([t, y]);
    }
    expect(findFadeInEnd(series, fps)).toBeCloseTo(0.95, 1);
  });

  it("returns 0 when there is no fade or the background stays dark", () => {
    expect(findFadeInEnd(Array.from({ length: 120 }, (_, i) => [i / 60, 90] as [number, number]), 60)).toBe(0);
    const dark = Array.from({ length: 120 }, (_, i) => [i / 60, i < 30 ? 2 : 10] as [number, number]);
    expect(findFadeInEnd(dark, 60)).toBe(0);
  });

  it("parses ffmpeg metadata=print output", () => {
    const stderr = [
      "[Parsed_metadata_2 @ 0x1] frame:0    pts:0       pts_time:0",
      "[Parsed_metadata_2 @ 0x1] lavfi.signalstats.YAVG=16.2",
      "[Parsed_metadata_2 @ 0x1] frame:1    pts:1       pts_time:0.0166667",
      "[Parsed_metadata_2 @ 0x1] lavfi.signalstats.YAVG=17.5"
    ].join("\n");
    expect(parseBrightnessSeries(stderr)).toEqual([[0, 16.2], [0.0166667, 17.5]]);
  });
});

describe("correlateEnvelopes (ilk nota ses eşleşmesi)", () => {
  // Deterministik sözde rastgele "vuruşlar"
  function pulses(n: number, seed: number): Float32Array {
    const out = new Float32Array(n);
    let x = seed;
    for (let i = 0; i < n; i++) {
      x = (x * 1103515245 + 12345) % 2147483648;
      out[i] = x / 2147483648 > 0.9 ? 1 + (x % 7) / 7 : 0;
    }
    return out;
  }

  it("locates a video excerpt inside the song", () => {
    const song = pulses(3000, 42);
    const part = song.slice(1234, 1234 + 1000);
    const r = correlateEnvelopes(part, song);
    expect(r.offset).toBe(1234);
    expect(r.best).toBeGreaterThan(0.99);
    expect(isConfidentMatch(r)).toBe(true);
  });

  it("rejects unrelated audio", () => {
    const r = correlateEnvelopes(pulses(1000, 7), pulses(3000, 99));
    expect(isConfidentMatch(r)).toBe(false);
  });

  it("maps DT/NC/HT mods to playback speed", () => {
    expect(speedFromModsBitmask(0)).toBe(1);
    expect(speedFromModsBitmask(64)).toBe(1.5);
    expect(speedFromModsBitmask(64 | 512)).toBe(1.5);
    expect(speedFromModsBitmask(256)).toBe(0.75);
  });
});

describe("planCardDanser", () => {
  it("holds notes for the card duration when the card opens the video", () => {
    const plan = planCardDanser(opts({ durationSec: 6 }), 1500, 1);
    expect(plan.holdSec).toBe(6);
    expect(plan.danserOverrides).toEqual({
      Playfield: { LeadInTime: 0, LeadInHold: 6, Logo: { Enabled: false } }
    });
    expect(plan.extraArgs).toEqual([]);
  });

  it("does not hold when the card appears on the first note, and passes -end for a cut", () => {
    const plan = planCardDanser(
      opts({ start: { mode: "first_note", offsetSec: 1 }, cutAfterFirstNoteSec: 10 }),
      2000,
      1.5
    );
    expect(plan.holdSec).toBe(0);
    // 2 sn + (10 + 3 pay) * 1,5 hız
    expect(plan.extraArgs).toEqual(["-end=21.500"]);
  });

  it("respects an explicit hold and warns when the first note is unknown", () => {
    const plan = planCardDanser(opts({ danserHoldSec: 2, cutAfterFirstNoteSec: 5 }), null, 1);
    expect(plan.holdSec).toBe(2);
    expect(plan.extraArgs).toEqual([]);
    expect(plan.warnings.length).toBe(1);
  });

  it("merges card overrides over the user's danser profile without mutating it", () => {
    const user = { Playfield: { LeadInTime: 5, Scale: 1.1 }, Skin: { CurrentSkin: "x" } };
    const merged = mergeDanserOverrides(user, planCardDanser(opts(), 0, 1).danserOverrides);
    expect(merged).toEqual({
      Playfield: { LeadInTime: 0, LeadInHold: 5, Scale: 1.1, Logo: { Enabled: false } },
      Skin: { CurrentSkin: "x" }
    });
    expect(user.Playfield.LeadInTime).toBe(5);
  });
});

describe("resolveCardTimeline", () => {
  it("places the card at the first note (+offset) on the trimmed timeline and cuts", () => {
    const t = resolveCardTimeline({
      opts: opts({ start: { mode: "first_note", offsetSec: 0.5 }, cutAfterFirstNoteSec: 10 }),
      durationSec: 5,
      rawVideoDurationSec: 60,
      trimSec: 0.95,
      firstNoteRawSec: 7.25
    });
    expect(t.firstNoteSec).toBeCloseTo(6.3);
    expect(t.cardStartSec).toBeCloseTo(6.8);
    expect(t.cutAtSec).toBeCloseTo(16.3);
    expect(t.outputDurationSec).toBeCloseTo(16.3);
    expect(t.warnings).toEqual([]);
  });

  it("falls back to the video start when the first note could not be measured", () => {
    const t = resolveCardTimeline({
      opts: opts({ start: { mode: "first_note", offsetSec: 0 } }),
      durationSec: 5,
      rawVideoDurationSec: 60,
      trimSec: 1,
      firstNoteRawSec: null
    });
    expect(t.cardStartSec).toBe(0);
    expect(t.outputDurationSec).toBe(59);
    expect(t.warnings.length).toBe(1);
  });

  it("keeps the card inside the video", () => {
    const t = resolveCardTimeline({
      opts: opts({ start: { mode: "first_note", offsetSec: 0 }, cutAfterFirstNoteSec: 2 }),
      durationSec: 5,
      rawVideoDurationSec: 60,
      trimSec: 0,
      firstNoteRawSec: 4
    });
    expect(t.cutAtSec).toBe(6);
    expect(t.cardStartSec).toBe(1);
  });
});

describe("buildFfmpegOverlayArgs with player card", () => {
  const base = {
    inputVideoPath: "raw.mp4",
    outputVideoPath: "final.mp4",
    videoDurationSec: 30,
    videoWidth: 2560,
    videoHeight: 1440,
    fps: 60,
    overlays: [
      {
        pngPath: "hud.png",
        width: 680,
        height: 240,
        placement: { anchor: "top-left" as const, offsetX: 0, offsetY: 0, scaleWithVideo: true },
        timing: {
          videoDurationSec: 30, fadeInStart: 5, fadeInDuration: 0.45, fadeOutStart: 29,
          fadeOutDuration: 0.45, hudEnd: 29.5, resultsOffset: 0.5
        }
      }
    ]
  };

  it("trims the input, overlays the card on top with an offset and cuts with a fade", () => {
    const args = buildFfmpegOverlayArgs({
      ...base,
      inputStartSec: 0.95,
      introVideo: { path: "card.mp4", startSec: 6.3 },
      endFade: { atSec: 30, durationSec: 0.5 }
    });
    // -ss girdinin önünde, sadece oynanış videosuna uygulanır
    expect(args.slice(0, 6)).toEqual(["-hide_banner", "-y", "-ss", "0.950", "-i", "raw.mp4"]);
    const off = args.indexOf("-itsoffset");
    expect(args.slice(off, off + 4)).toEqual(["-itsoffset", "6.300", "-i", "card.mp4"]);
    const fc = args[args.indexOf("-filter_complex") + 1];
    // Kart oynanışın hemen üstünde, HUD'un altında: HUD kart ekrandayken de görünür.
    expect(fc.startsWith("[2:v]scale=2560:1440:flags=lanczos[card]; [0:v][card]overlay=0:0:eof_action=pass[withcard]; ")).toBe(true);
    expect(fc).toContain("[withcard][ov0]overlay=x=0:y=0");
    expect(fc).toContain("[base1]fade=t=out:st=29.500:d=0.500,format=yuv420p[vout]");
    expect(args).toContain("aac");
    expect(args[args.indexOf("-t", args.indexOf("-af")) + 1]).toBe("30.000");
  });

  it("works without other overlays and keeps audio copy when not cutting", () => {
    const args = buildFfmpegOverlayArgs({
      ...base,
      overlays: [],
      introVideo: { path: "card.mp4", startSec: 0 }
    });
    expect(args).not.toContain("-itsoffset");
    const fc = args[args.indexOf("-filter_complex") + 1];
    expect(fc).toBe("[1:v]scale=2560:1440:flags=lanczos[card]; [0:v][card]overlay=0:0:eof_action=pass[withcard]; [withcard]format=yuv420p[vout]");
    expect(args[args.indexOf("-c:a") + 1]).toBe("copy");
  });

  it("is unchanged when no card options are given", () => {
    const args = buildFfmpegOverlayArgs(base);
    expect(args.slice(0, 4)).toEqual(["-hide_banner", "-y", "-i", "raw.mp4"]);
    const fc = args[args.indexOf("-filter_complex") + 1];
    expect(fc).toContain("overlay=x=0:y=0:eof_action=pass:enable='between(t,5.0000,29.5000)',format=yuv420p[vout]");
  });
});
