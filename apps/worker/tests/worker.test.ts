import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { RenderContext, RenderManifest } from "@osu-render/contracts";
import {
  buildServer,
  loadDebianCpuProfile,
  resolveProfileOptions,
  type JobExecutor
} from "../src/index.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, "..", "..", "..");

const SAMPLE_CONTEXT: RenderContext = {
  player: {
    userId: 7562902,
    username: "mrekk",
    avatarPath: null,
    countryCode: "AU",
    globalRank: 1,
    countryRank: 1
  },
  beatmap: {
    md5: "d41d8cd98f00b204e9800998ecf8427e",
    beatmapId: 123456,
    beatmapSetId: 654321,
    artist: "Camellia",
    title: "Ghost",
    version: "Extra",
    creator: "Mapper",
    backgroundPath: null,
    starRating: 9.42,
    osuFilePath: "/tmp/sample.osu"
  },
  score: {
    mods: ["HD", "DT"],
    modsBitmask: 72,
    accuracy: 98.76,
    pp: 1345.67,
    maxCombo: 1200,
    n300: 950,
    n100: 15,
    n50: 1,
    nMiss: 0,
    grade: "SH",
    totalScore: 42000000
  },
  custom: {
    message: "DEFAULT MESSAGE",
    skinPath: null,
    profileOverride: null
  }
};

function makeFakeManifest(jobId: string): RenderManifest {
  return {
    jobId,
    slug: `job_${jobId}`,
    createdAt: new Date().toISOString(),
    durationMs: 25,
    videoDurationSec: 120,
    encoder: "libx264",
    resolution: { width: 1280, height: 720, fps: 60 },
    timing: {
      videoDurationSec: 120,
      fadeInStart: 2,
      fadeInDuration: 0.45,
      fadeOutStart: 110,
      fadeOutDuration: 0.45,
      hudEnd: 110.45,
      resultsOffset: 1
    },
    outputs: {
      finalVideoPath: `/tmp/${jobId}_final.mp4`,
      hudPngPath: `/tmp/${jobId}_hud.png`,
      thumbnailPngPath: `/tmp/${jobId}_thumbnail.png`,
      manifestPath: `/tmp/${jobId}_manifest.json`
    },
    context: SAMPLE_CONTEXT
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitForCondition(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 3000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for condition");
}

describe("@osu-render/worker HTTP API and queue", () => {
  const activeServers: FastifyInstance[] = [];

  afterEach(async () => {
    while (activeServers.length > 0) {
      const server = activeServers.pop();
      if (server) {
        await server.close();
      }
    }
  });

  function createServer(options: Parameters<typeof buildServer>[0] = {}): FastifyInstance {
    const server = buildServer({
      workspaceRoot: REPO_ROOT,
      apiKey: "",
      ...options
    });
    activeServers.push(server);
    return server;
  }

  it("GET /health reports engine status, assets, templates, and queue concurrency=1", async () => {
    const server = createServer();
    const res = await server.inject({ method: "GET", url: "/health" });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.engine).toBe("@osu-render/worker");
    expect(body.platform).toBe(process.platform);
    expect(body.templatesCount).toBeGreaterThanOrEqual(2);
    expect(body.assets).toEqual(
      expect.objectContaining({
        mods: expect.any(Number),
        grades: expect.any(Number),
        fonts: expect.any(Number),
        frames: expect.any(Number)
      })
    );
    expect(body.queue).toEqual({
      concurrency: 1,
      activeJobId: null,
      queuedCount: 0,
      totalJobs: 0
    });
  });

  it("GET /api/v1/templates returns built-in hud_default and thumbnail_default", async () => {
    const server = createServer();
    const res = await server.inject({ method: "GET", url: "/api/v1/templates" });

    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      templates: Array<{
        id: string;
        name: string;
        purpose: string;
        canvas: { width: number; height: number };
        layerCount: number;
      }>;
    };

    const ids = body.templates.map((t) => t.id);
    expect(ids).toContain("hud_default");
    expect(ids).toContain("thumbnail_default");

    const thumb = body.templates.find((t) => t.id === "thumbnail_default");
    expect(thumb?.purpose).toBe("thumbnail");
    expect(thumb?.canvas).toEqual({ width: 1280, height: 720 });
    expect(thumb?.layerCount).toBeGreaterThan(0);
  });

  it("POST /api/v1/thumbnail renders valid PNG and WebP buffers with dimension headers", async () => {
    const server = createServer();

    const pngRes = await server.inject({
      method: "POST",
      url: "/api/v1/thumbnail",
      payload: {
        context: SAMPLE_CONTEXT,
        templateId: "thumbnail_default",
        customMessage: "NEW TOP PLAY!",
        format: "png"
      }
    });

    expect(pngRes.statusCode).toBe(200);
    expect(pngRes.headers["content-type"]).toBe("image/png");
    expect(pngRes.headers["x-image-width"]).toBe("1280");
    expect(pngRes.headers["x-image-height"]).toBe("720");

    const pngBuf = pngRes.rawPayload;
    expect(pngBuf.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    );
    const pngMeta = await sharp(pngBuf).metadata();
    expect(pngMeta.format).toBe("png");
    expect(pngMeta.width).toBe(1280);
    expect(pngMeta.height).toBe(720);

    const webpRes = await server.inject({
      method: "POST",
      url: "/api/v1/thumbnail",
      payload: {
        context: SAMPLE_CONTEXT,
        templateId: "thumbnail_default",
        customMessage: "",
        format: "webp",
        quality: 85
      }
    });

    expect(webpRes.statusCode).toBe(200);
    expect(webpRes.headers["content-type"]).toBe("image/webp");
    expect(webpRes.headers["x-image-width"]).toBe("1280");
    expect(webpRes.headers["x-image-height"]).toBe("720");

    const webpBuf = webpRes.rawPayload;
    expect(webpBuf.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(webpBuf.subarray(8, 12).toString("ascii")).toBe("WEBP");
    const webpMeta = await sharp(webpBuf).metadata();
    expect(webpMeta.format).toBe("webp");
    expect(webpMeta.width).toBe(1280);
    expect(webpMeta.height).toBe(720);
  });

  it("POST /api/v1/thumbnail rejects path traversal templateId", async () => {
    const server = createServer();
    const res = await server.inject({
      method: "POST",
      url: "/api/v1/thumbnail",
      payload: {
        context: SAMPLE_CONTEXT,
        templateId: "../../config/Render"
      }
    });

    expect(res.statusCode).toBe(400);
  });

  it("protects /api/v1/* with optional API key while leaving /health public", async () => {
    const server = createServer({ apiKey: "secret-worker-token" });

    const healthRes = await server.inject({ method: "GET", url: "/health" });
    expect(healthRes.statusCode).toBe(200);

    const noAuthRes = await server.inject({ method: "GET", url: "/api/v1/templates" });
    expect(noAuthRes.statusCode).toBe(401);

    const wrongKeyRes = await server.inject({
      method: "GET",
      url: "/api/v1/templates",
      headers: { "x-api-key": "wrong-token" }
    });
    expect(wrongKeyRes.statusCode).toBe(401);

    const headerKeyRes = await server.inject({
      method: "GET",
      url: "/api/v1/templates",
      headers: { "x-api-key": "secret-worker-token" }
    });
    expect(headerKeyRes.statusCode).toBe(200);

    const bearerRes = await server.inject({
      method: "GET",
      url: "/api/v1/templates",
      headers: { authorization: "Bearer secret-worker-token" }
    });
    expect(bearerRes.statusCode).toBe(200);
  });

  it("enforces single-worker queue concurrency=1 and supports AbortController cancel", async () => {
    let currentlyRunning = 0;
    let maxConcurrent = 0;
    const executionOrder: string[] = [];
    const deferreds = new Map<string, ReturnType<typeof createDeferred<RenderManifest>>>();
    const abortedJobIds = new Set<string>();

    const mockExecutor: JobExecutor = async ({ request, signal, emitter }) => {
      currentlyRunning++;
      maxConcurrent = Math.max(maxConcurrent, currentlyRunning);
      executionOrder.push(request.jobId);

      emitter?.emit("job-progress", {
        jobId: request.jobId,
        stage: "danser_pass1",
        percent: 40,
        stagePercent: 50,
        message: "Mock danser pass",
        timestamp: new Date().toISOString()
      });

      const gate = createDeferred<RenderManifest>();
      deferreds.set(request.jobId, gate);

      if (signal) {
        signal.addEventListener("abort", () => {
          abortedJobIds.add(request.jobId);
          gate.reject(new Error("Aborted"));
        });
      }

      try {
        return await gate.promise;
      } finally {
        currentlyRunning--;
      }
    };

    const server = createServer({ jobExecutor: mockExecutor });

    const job1Res = await server.inject({
      method: "POST",
      url: "/api/v1/jobs",
      payload: { replayPath: path.join(REPO_ROOT, "workspace", "replay1.osr"), profile: "debian-cpu" }
    });
    expect(job1Res.statusCode).toBe(202);
    const job1 = job1Res.json() as { jobId: string; status: string; createdAt: string };

    const job2Res = await server.inject({
      method: "POST",
      url: "/api/v1/jobs",
      payload: { replayPath: path.join(REPO_ROOT, "workspace", "replay2.osr"), profile: "windows-nvenc" }
    });
    expect(job2Res.statusCode).toBe(202);
    const job2 = job2Res.json() as { jobId: string; status: string; createdAt: string };

    await waitForCondition(() => deferreds.has(job1.jobId));

    // Only job1 is running; job2 must remain queued
    expect(currentlyRunning).toBe(1);
    expect(maxConcurrent).toBe(1);
    expect(deferreds.has(job2.jobId)).toBe(false);

    const healthMid = (await server.inject({ method: "GET", url: "/health" })).json();
    expect(healthMid.queue).toEqual({
      concurrency: 1,
      activeJobId: job1.jobId,
      queuedCount: 1,
      totalJobs: 2
    });

    // Complete job1 -> job2 should begin
    deferreds.get(job1.jobId)!.resolve(makeFakeManifest(job1.jobId));
    await waitForCondition(() => deferreds.has(job2.jobId));
    expect(maxConcurrent).toBe(1);

    const job1Detail = (
      await server.inject({ method: "GET", url: `/api/v1/jobs/${job1.jobId}` })
    ).json();
    expect(job1Detail.status).toBe("completed");
    expect(job1Detail.percent).toBe(100);
    expect(job1Detail.manifest?.jobId).toBe(job1.jobId);

    // Cancel active job2 via API
    const cancelRes = await server.inject({
      method: "POST",
      url: `/api/v1/jobs/${job2.jobId}/cancel`
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(abortedJobIds.has(job2.jobId)).toBe(true);

    await waitForCondition(async () => {
      const detail = (
        await server.inject({ method: "GET", url: `/api/v1/jobs/${job2.jobId}` })
      ).json();
      return detail.status === "cancelled" && detail.finishedAt !== null;
    });

    const listRes = await server.inject({ method: "GET", url: "/api/v1/jobs" });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().jobs).toHaveLength(2);
    expect(executionOrder).toEqual([job1.jobId, job2.jobId]);

    const missingRes = await server.inject({
      method: "GET",
      url: "/api/v1/jobs/non-existent-job"
    });
    expect(missingRes.statusCode).toBe(404);
  });

  it("loads debian-cpu profile with linux_x264 and 1280x720@60", async () => {
    const profile = await loadDebianCpuProfile();
    expect(profile).toEqual({
      id: "debian-cpu",
      platformProfile: "linux_x264",
      resolution: { width: 1280, height: 720, fps: 60 },
      ffmpeg: { encoder: "libx264", preset: "veryfast", crf: 22 }
    });

    const resolved = await resolveProfileOptions("debian-cpu");
    expect(resolved).toEqual({
      platformProfile: "linux_x264",
      resolutionOverride: { width: 1280, height: 720, fps: 60 }
    });

    const winResolved = await resolveProfileOptions("windows-nvenc");
    expect(winResolved).toEqual({
      platformProfile: "windows_nvenc"
    });
  });

  it("W-1: refuses non-loopback host without apiKey unless allowUnauthenticated is set", async () => {
    expect(() =>
      buildServer({
        workspaceRoot: REPO_ROOT,
        assetsRoot: path.join(REPO_ROOT, "assets"),
        host: "0.0.0.0",
        apiKey: ""
      })
    ).toThrow(/non-loopback/i);

    const withKey = buildServer({
      workspaceRoot: REPO_ROOT,
      assetsRoot: path.join(REPO_ROOT, "assets"),
      host: "0.0.0.0",
      apiKey: "test-key"
    });
    await withKey.close();

    const withOptOut = buildServer({
      workspaceRoot: REPO_ROOT,
      assetsRoot: path.join(REPO_ROOT, "assets"),
      host: "0.0.0.0",
      apiKey: "",
      allowUnauthenticated: true
    });
    await withOptOut.close();
  });

  it("W-2: POST /api/v1/jobs rejects template/overlay/rawVideo/input/output paths outside allowed roots", async () => {
    const server = createServer();
    const safeReplay = path.join(REPO_ROOT, "workspace", "a.osr");
    const badPayloads = [
      { replayPath: safeReplay, hudTemplatePath: "/etc/passwd" },
      { replayPath: safeReplay, thumbnailTemplatePath: "../../../../secret.json" },
      { replayPath: safeReplay, extraOverlays: ["C:/Windows/System32/evil.json"] },
      { replayPath: safeReplay, rawVideoOverridePath: "C:/outside/video.mp4" },
      { replayPath: "C:/outside/evil.osr" },
      { replayPath: safeReplay, osuFilePath: "../../outside/map.osu" },
      { replayPath: safeReplay, skinPath: "C:/outside/skin.osk" },
      { replayPath: safeReplay, outputDir: "C:/outside/output" }
    ];

    for (const payload of badPayloads) {
      const res = await server.inject({
        method: "POST",
        url: "/api/v1/jobs",
        payload
      });
      expect(res.statusCode).toBe(400);
    }
  });
});
