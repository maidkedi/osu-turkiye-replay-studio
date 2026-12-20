import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RenderContextSchema, type RenderContext } from "@osu-render/contracts";
import { buildServer } from "../../apps/worker/src/index.js";

type WorkerServer = ReturnType<typeof buildServer>;

const ROOT_DIR = path.resolve(import.meta.dirname, "..", "..");
const ASSETS_DIR = path.join(ROOT_DIR, "assets");
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function buildSampleContext(tmpDir: string): RenderContext {
  return RenderContextSchema.parse({
    player: {
      userId: 7562902,
      username: "WorkerE2EPlayer",
      avatarPath: null,
      countryCode: "TR",
      globalRank: 420,
      countryRank: 12
    },
    beatmap: {
      md5: "0123456789abcdef0123456789abcdef",
      beatmapId: 129891,
      beatmapSetId: 39804,
      artist: "Xi",
      title: "FREEDOM DiVE",
      version: "FOUR DIMENSIONS",
      creator: "Nakagawa-Kanon",
      backgroundPath: null,
      starRating: 6.63,
      osuFilePath: path.join(tmpDir, "map.osu")
    },
    score: {
      mods: ["EZ", "HD", "DT"],
      modsBitmask: 74,
      accuracy: 99.14,
      pp: 742.6,
      maxCombo: 2385,
      n300: 1980,
      n100: 12,
      n50: 0,
      nMiss: 0,
      grade: "SH",
      totalScore: 123456789
    },
    custom: {
      message: "EZHDDT TOPPLAY?",
      skinPath: null,
      profileOverride: null
    }
  });
}

describe("Worker HTTP API E2E", () => {
  let server: WorkerServer;
  let baseUrl: string;
  let authServer: WorkerServer;
  let authBaseUrl: string;
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "e2e-worker-api-"));

    server = buildServer({
      workspaceRoot: ROOT_DIR,
      assetsRoot: ASSETS_DIR,
      apiKey: "",
      logger: false
    });
    baseUrl = await server.listen({ host: "127.0.0.1", port: 0 });

    authServer = buildServer({
      workspaceRoot: ROOT_DIR,
      assetsRoot: ASSETS_DIR,
      apiKey: "test-secret-key",
      logger: false
    });
    authBaseUrl = await authServer.listen({ host: "127.0.0.1", port: 0 });
  });

  afterAll(async () => {
    await Promise.allSettled([server?.close(), authServer?.close()]);
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("GET /health returns 200 with ok=true, queue.concurrency=1, and templatesCount>=2", async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      ok: boolean;
      engine: string;
      templatesCount: number;
      queue: { concurrency: number; activeJobId: string | null; queuedCount: number; totalJobs: number };
    };
    expect(body.ok).toBe(true);
    expect(body.engine).toBe("@osu-render/worker");
    expect(body.queue.concurrency).toBe(1);
    expect(body.templatesCount).toBeGreaterThanOrEqual(2);
  });

  it("GET /api/v1/templates includes hud_default and thumbnail_default", async () => {
    const res = await fetch(`${baseUrl}/api/v1/templates`);
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      templates: Array<{ id: string; name: string; purpose: string; canvas: { width: number; height: number } }>;
    };
    const ids = body.templates.map((t) => t.id);
    expect(ids).toContain("hud_default");
    expect(ids).toContain("thumbnail_default");
  });

  it("POST /api/v1/thumbnail renders valid 1280x720 PNG with customMessage", async () => {
    const res = await fetch(`${baseUrl}/api/v1/thumbnail`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        context: buildSampleContext(tmpDir),
        customMessage: "EZHDDT TOPPLAY?",
        format: "png"
      })
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/png");
    expect(res.headers.get("x-image-width")).toBe("1280");
    expect(res.headers.get("x-image-height")).toBe("720");

    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);

    const meta = await sharp(buf).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(1280);
    expect(meta.height).toBe(720);
  });

  it("POST /api/v1/thumbnail renders valid 1280x720 WebP with empty customMessage", async () => {
    const res = await fetch(`${baseUrl}/api/v1/thumbnail`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        context: buildSampleContext(tmpDir),
        customMessage: "",
        format: "webp"
      })
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/webp");

    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(buf.subarray(8, 12).toString("ascii")).toBe("WEBP");

    const meta = await sharp(buf).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.width).toBe(1280);
    expect(meta.height).toBe(720);
  });

  it("enforces x-api-key authentication on protected server while keeping /health public", async () => {
    const healthRes = await fetch(`${authBaseUrl}/health`);
    expect(healthRes.status).toBe(200);

    const noKeyRes = await fetch(`${authBaseUrl}/api/v1/templates`);
    expect(noKeyRes.status).toBe(401);

    const wrongKeyRes = await fetch(`${authBaseUrl}/api/v1/templates`, {
      headers: { "x-api-key": "wrong-key" }
    });
    expect(wrongKeyRes.status).toBe(401);

    const validHeaderRes = await fetch(`${authBaseUrl}/api/v1/templates`, {
      headers: { "x-api-key": "test-secret-key" }
    });
    expect(validHeaderRes.status).toBe(200);
    const validBody = (await validHeaderRes.json()) as { templates: Array<{ id: string }> };
    expect(validBody.templates.map((t) => t.id)).toContain("thumbnail_default");

    const bearerRes = await fetch(`${authBaseUrl}/api/v1/templates`, {
      headers: { authorization: "Bearer test-secret-key" }
    });
    expect(bearerRes.status).toBe(200);
  });

  it("POST /api/v1/jobs enqueues job and GET /api/v1/jobs/:id tracks status cleanly", async () => {
    const missingReplayPath = path.join(tmpDir, "missing_replay.osr");
    const createRes = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        replayPath: missingReplayPath,
        customMessage: "E2E JOB TEST",
        outputDir: path.join(tmpDir, "job-out"),
        profile: "auto"
      })
    });

    expect(createRes.status).toBe(202);
    const created = (await createRes.json()) as {
      jobId: string;
      status: string;
      createdAt: string;
    };
    expect(created.jobId.length).toBeGreaterThan(0);
    expect(created.createdAt.length).toBeGreaterThan(0);

    // Poll until job reaches terminal state (missing replay should fail cleanly)
    let polled: {
      jobId: string;
      status: string;
      error: string | null;
      finishedAt: string | null;
    } | null = null;

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const pollRes = await fetch(`${baseUrl}/api/v1/jobs/${created.jobId}`);
      expect(pollRes.status).toBe(200);
      polled = (await pollRes.json()) as {
        jobId: string;
        status: string;
        error: string | null;
        finishedAt: string | null;
      };
      if (["completed", "failed", "cancelled"].includes(polled.status)) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    expect(polled).not.toBeNull();
    expect(polled?.jobId).toBe(created.jobId);
    expect(polled?.status).toBe("failed");
    expect(typeof polled?.error).toBe("string");
    expect((polled?.error ?? "").length).toBeGreaterThan(0);
    expect(polled?.finishedAt).not.toBeNull();

    // Unknown job ID returns 404
    const notFoundRes = await fetch(`${baseUrl}/api/v1/jobs/nonexistent-job-id`);
    expect(notFoundRes.status).toBe(404);
  });
});
