import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AppSettings, RenderContext, RenderManifest } from "@osu-render/contracts";
import type { EnqueueJobPayload } from "../src/shared/ipc.js";
import { RenderJobQueue, type RenderJobExecutor } from "./job-queue.js";
import { getAppRoots, resolveAppAssetUrl, toAppAssetUrl } from "./paths.js";

const roots = getAppRoots();

const mockSettings: AppSettings = {
  osuSongsDir: os.tmpdir(),
  osuSkinsDir: os.tmpdir(),
  osuReplaysDir: os.tmpdir(),
  danserBinPath: "danser-cli",
  ffmpegBinPath: "ffmpeg",
  ffprobeBinPath: "ffprobe",
  renderConfigPath: path.join(roots.projectRoot, "config", "Render.json"),
  cacheDir: os.tmpdir(),
  outputDir: os.tmpdir(),
  beatmapMirrors: ["https://catboy.best/d"],
  preferredEncoder: "auto",
  osuApi: { clientId: null, clientSecret: null }
};

const mockContext: RenderContext = {
  player: {
    userId: 1,
    username: "QueueTester",
    avatarPath: null,
    countryCode: "TR",
    globalRank: 100,
    countryRank: 5
  },
  beatmap: {
    md5: "abc123",
    beatmapId: 1,
    beatmapSetId: 1,
    artist: "Artist",
    title: "Song",
    version: "Insane",
    creator: "Mapper",
    backgroundPath: null,
    starRating: 6.5,
    osuFilePath: "song.osu"
  },
  score: {
    mods: ["HD", "DT"],
    modsBitmask: 72,
    accuracy: 99.5,
    pp: 550,
    maxCombo: 900,
    n300: 500,
    n100: 5,
    n50: 0,
    nMiss: 0,
    grade: "SH",
    totalScore: 10_000_000
  },
  custom: {
    message: "TEST",
    skinPath: null,
    profileOverride: null
  }
};

function makePayload(slug: string): EnqueueJobPayload {
  return {
    replayPath: `${slug}.osr`,
    customMessage: "TEST",
    contextOverride: mockContext,
    hudTemplateId: "hud_default",
    thumbnailTemplateId: "thumbnail_default",
    timing: {
      fadeInStart: 2.5,
      resultsBeforeEndOffset: 5.5,
      fadeInDuration: 0.4,
      fadeOutDuration: 0.5,
      showResultsScreen: true
    },
    slug
  };
}

function makeManifest(jobId: string, slug: string): RenderManifest {
  return {
    jobId,
    slug,
    createdAt: new Date().toISOString(),
    durationMs: 10,
    videoDurationSec: 60,
    encoder: "h264_nvenc",
    resolution: { width: 2560, height: 1440, fps: 60 },
    timing: {
      videoDurationSec: 60,
      fadeInStart: 2.5,
      fadeInDuration: 0.4,
      fadeOutStart: 54,
      fadeOutDuration: 0.5,
      hudEnd: 54.5,
      resultsOffset: 5.5
    },
    outputs: {
      finalVideoPath: path.join(os.tmpdir(), `${slug}_final.mp4`),
      hudPngPath: path.join(os.tmpdir(), `${slug}_hud.png`),
      thumbnailPngPath: path.join(os.tmpdir(), `${slug}_thumbnail.png`),
      manifestPath: path.join(os.tmpdir(), `${slug}_manifest.json`)
    },
    context: mockContext
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for queue state");
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("RenderJobQueue", () => {
  it("enforces concurrency=1 and cleans up temp HUD template", async () => {
    let running = 0;
    let maxRunning = 0;
    const tempHudPaths: string[] = [];

    const executor: RenderJobExecutor = async (opts) => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      if (opts.request.hudTemplatePath) {
        tempHudPaths.push(opts.request.hudTemplatePath);
      }
      await new Promise((r) => setTimeout(r, 40));
      running--;
      return makeManifest(opts.request.jobId, opts.request.slug ?? "job");
    };

    const queue = new RenderJobQueue({
      assetsRoot: roots.assetsRoot,
      getSettings: async () => mockSettings,
      executor
    });

    const j1 = await queue.enqueue(makePayload("first"));
    const j2 = await queue.enqueue(makePayload("second"));

    await waitFor(
      () =>
        queue.get(j1.jobId)?.status === "completed" &&
        queue.get(j2.jobId)?.status === "completed"
    );

    expect(maxRunning).toBe(1);
    expect(tempHudPaths.length).toBe(2);
    for (const p of tempHudPaths) {
      await expect(stat(p)).rejects.toThrow();
    }
  });

  it("aborts active job and cancels queued job cleanly", async () => {
    let executorStarted = false;
    let observedAbort = false;

    const executor: RenderJobExecutor = async (opts) => {
      executorStarted = true;
      return new Promise<RenderManifest>((resolve, reject) => {
        if (opts.signal?.aborted) {
          observedAbort = true;
          reject(new Error("Aborted"));
          return;
        }
        const timer = setTimeout(() => {
          resolve(makeManifest(opts.request.jobId, opts.request.slug ?? "job"));
        }, 5000);

        opts.signal?.addEventListener("abort", () => {
          observedAbort = true;
          clearTimeout(timer);
          reject(new Error("Aborted"));
        });
      });
    };

    const queue = new RenderJobQueue({
      assetsRoot: roots.assetsRoot,
      getSettings: async () => mockSettings,
      executor
    });

    const active = await queue.enqueue(makePayload("active"));
    const queued = await queue.enqueue(makePayload("queued"));

    await waitFor(() => executorStarted && queue.getActiveJobId() === active.jobId);

    expect(queue.cancel(queued.jobId)).toEqual({ ok: true });
    expect(queue.get(queued.jobId)?.status).toBe("cancelled");

    expect(queue.cancel(active.jobId)).toEqual({ ok: true });
    await waitFor(() => queue.get(active.jobId)?.status === "cancelled" && queue.getActiveJobId() === null);

    expect(observedAbort).toBe(true);
    expect(queue.getActiveJobId()).toBeNull();
  });

  it("enqueues and executes a 1v1 versus job cleanly", async () => {
    let observedAudioMode: string | null = null;
    const queue = new RenderJobQueue({
      assetsRoot: roots.assetsRoot,
      getSettings: async () => mockSettings,
      versusExecutor: async (opts) => {
        observedAudioMode = opts.request.audioMode;
        return makeManifest(opts.request.jobId, "vs_job");
      }
    });

    const job = await queue.enqueueVersus({
      leftReplayPath: "left.osr",
      rightReplayPath: "right.osr",
      audioMode: "stereo_hitsounds",
      statsSource: "left",
      backgroundPreset: "osutr_default",
      resolution: { width: 1920, height: 1080, fps: 60 },
      contextOverride: {
        left: {
          context: mockContext,
          replayPath: "left.osr",
          skinPath: null,
          playstyle: ["keyboard", "mouse"],
          replayDateText: "01/01/2026"
        },
        right: {
          context: { ...mockContext, player: { ...mockContext.player, username: "rival" } },
          replayPath: "right.osr",
          skinPath: null,
          playstyle: ["tablet", "keyboard"],
          replayDateText: "02/01/2026"
        },
        statsSource: "left",
        beatmapStats: { starRating: 6.5, bpm: 180, cs: 4, ar: 9, od: 8, hp: 5, mods: ["HD"] },
        backgroundPreset: "osutr_default",
        customBackgroundPath: null,
        resolution: { width: 1920, height: 1080, fps: 60 }
      }
    });

    await waitFor(() => queue.get(job.jobId)?.status === "completed");
    const done = queue.get(job.jobId);
    expect(done?.mode).toBe("versus");
    expect(done?.playerName).toBe(`${mockContext.player.username} vs rival`);
    expect(observedAudioMode).toBe("stereo_hitsounds");
  });
});

describe("app-asset protocol path safety", () => {
  it("allows files under assets/ and blocks traversal", () => {
    const validFile = path.join(roots.assetsRoot, "frames", "hud_placeholder.png");
    const url = toAppAssetUrl(validFile, roots);
    expect(url).toBe("app-asset://local/assets/frames/hud_placeholder.png");
    expect(resolveAppAssetUrl(url!, roots)).toBe(path.resolve(validFile));

    expect(resolveAppAssetUrl("app-asset://local/assets/../../package.json", roots)).toBeNull();
    expect(resolveAppAssetUrl("app-asset://local/assets/%2e%2e/%2e%2e/package.json", roots)).toBeNull();
    expect(resolveAppAssetUrl("app-asset://local/config/Render.json", roots)).toBeNull();
  });
});
