import { timingSafeEqual } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { z } from "zod";
import {
  DimensionsSchema,
  RenderContextSchema,
  TemplateSchema,
  type RenderContext,
  type TemplatePurpose
} from "@osu-render/contracts";
import { composeTemplate, exportImageFormat } from "@osu-render/composer";
import {
  loadAppSettings,
  resolveSafeTemplatePath,
  resolveWorkspaceRoot,
  WorkerProfileNameSchema
} from "./config.js";
import { WorkerJobQueue, type JobExecutor } from "./job-queue.js";

export interface WorkerServerOptions {
  workspaceRoot?: string;
  assetsRoot?: string;
  settingsPath?: string;
  host?: string;
  apiKey?: string;
  allowUnauthenticated?: boolean;
  logger?: boolean;
  jobExecutor?: JobExecutor;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return LOOPBACK_HOSTS.has(normalized);
}

function isPathInside(targetPath: string, rootDir: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(rootDir);
  if (process.platform === "win32") {
    const t = resolvedTarget.toLowerCase();
    const r = resolvedRoot.toLowerCase();
    return t === r || t.startsWith(r + path.sep);
  }
  return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + path.sep);
}

function isAllowedWorkerPath(candidate: string, allowedRoots: readonly string[]): boolean {
  if (!candidate || candidate.includes("\0")) return false;
  // Linux reads "C:/x" as a relative path, which would count as inside the root.
  if (path.win32.isAbsolute(candidate) && !path.isAbsolute(candidate)) return false;
  return allowedRoots.some((root) => {
    const resolved = path.isAbsolute(candidate)
      ? path.resolve(candidate)
      : path.resolve(root, candidate);
    return isPathInside(resolved, root);
  });
}

export interface TemplateSummary {
  id: string;
  name: string;
  purpose: TemplatePurpose;
  canvas: {
    width: number;
    height: number;
  };
  layerCount: number;
}

const ThumbnailRequestSchema = z.object({
  context: RenderContextSchema,
  templateId: z.string().min(1).default("thumbnail_default"),
  customMessage: z.string().optional(),
  format: z.enum(["png", "webp", "jpeg"]).default("png"),
  quality: z.number().int().min(1).max(100).default(90),
  videoResolution: DimensionsSchema.optional()
});

const CreateJobRequestSchema = z.object({
  replayPath: z.string().min(1),
  skinPath: z.string().nullable().optional(),
  osuFilePath: z.string().nullable().optional(),
  customMessage: z.string().optional(),
  profileOverride: z.string().nullable().optional(),
  profile: WorkerProfileNameSchema.default("auto"),
  outputDir: z.string().min(1).optional(),
  slug: z.string().optional(),
  hudTemplatePath: z.string().optional(),
  thumbnailTemplatePath: z.string().optional(),
  extraOverlays: z.array(z.string()).optional(),
  contextOverride: RenderContextSchema.optional(),
  rawVideoOverridePath: z.string().min(1).optional()
});

const FORMAT_CONTENT_TYPE: Record<"png" | "webp" | "jpeg", string> = {
  png: "image/png",
  webp: "image/webp",
  jpeg: "image/jpeg"
};

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf-8");
  const bufB = Buffer.from(b, "utf-8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function extractApiKey(request: FastifyRequest): string | null {
  const headerKey = request.headers["x-api-key"];
  if (typeof headerKey === "string" && headerKey.trim().length > 0) {
    return headerKey.trim();
  }

  const authHeader = request.headers.authorization;
  if (typeof authHeader === "string") {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match && match[1].trim().length > 0) {
      return match[1].trim();
    }
  }

  return null;
}

async function countFilesInDir(dirPath: string): Promise<number> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).length;
  } catch {
    return 0;
  }
}

async function scanTemplates(assetsRoot: string): Promise<TemplateSummary[]> {
  const templatesDir = path.join(assetsRoot, "templates");
  let entries;
  try {
    entries = await readdir(templatesDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const templates: TemplateSummary[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".json")) {
      continue;
    }

    try {
      const raw = await readFile(path.join(templatesDir, entry.name), "utf-8");
      const parsed = TemplateSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        continue;
      }

      const tpl = parsed.data;
      templates.push({
        id: tpl.id,
        name: tpl.name ?? tpl.id,
        purpose: tpl.purpose,
        canvas: tpl.canvas,
        layerCount: tpl.layers.length
      });
    } catch {
      // Skip malformed JSON files in templates directory
    }
  }

  templates.sort((a, b) => a.id.localeCompare(b.id));
  return templates;
}

export function buildServer(options: WorkerServerOptions = {}): FastifyInstance {
  const workspaceRoot = resolveWorkspaceRoot(options.workspaceRoot);
  const assetsRoot = options.assetsRoot
    ? path.resolve(options.assetsRoot)
    : path.join(workspaceRoot, "assets");
  const effectiveApiKey = (
    options.apiKey !== undefined ? options.apiKey : process.env.WORKER_API_KEY
  )?.trim() ?? "";
  const bindHost = options.host ?? process.env.HOST ?? "127.0.0.1";

  if (!isLoopbackHost(bindHost) && effectiveApiKey.length === 0 && !options.allowUnauthenticated) {
    throw new Error(
      `Refusing to bind unauthenticated worker server to non-loopback host "${bindHost}". Provide --api-key / WORKER_API_KEY or --allow-unauthenticated.`
    );
  }

  const queue = new WorkerJobQueue({
    workspaceRoot,
    assetsRoot,
    settingsPath: options.settingsPath,
    jobExecutor: options.jobExecutor
  });

  const app = Fastify({
    logger: options.logger ?? false
  });

  if (effectiveApiKey.length > 0) {
    app.addHook("onRequest", async (request, reply) => {
      const urlPath = request.url.split("?")[0] ?? "";
      if (urlPath === "/api/v1" || urlPath.startsWith("/api/v1/")) {
        const provided = extractApiKey(request);
        if (!provided || !constantTimeEquals(provided, effectiveApiKey)) {
          return reply.code(401).send({
            error: "Unauthorized",
            message: "Missing or invalid API key."
          });
        }
      }
    });
  }

  app.addHook("onClose", async () => {
    await queue.shutdown();
  });

  app.get("/health", async () => {
    const [templates, mods, grades, fonts, frames] = await Promise.all([
      scanTemplates(assetsRoot),
      countFilesInDir(path.join(assetsRoot, "mods")),
      countFilesInDir(path.join(assetsRoot, "grades")),
      countFilesInDir(path.join(assetsRoot, "fonts")),
      countFilesInDir(path.join(assetsRoot, "frames"))
    ]);

    return {
      ok: true,
      engine: "@osu-render/worker",
      platform: process.platform,
      templatesCount: templates.length,
      assets: {
        mods,
        grades,
        fonts,
        frames
      },
      queue: queue.getStats()
    };
  });

  app.get("/api/v1/templates", async () => {
    const templates = await scanTemplates(assetsRoot);
    return { templates };
  });

  app.post("/api/v1/thumbnail", async (request, reply) => {
    const parsed = ThumbnailRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: "Invalid request body",
        details: parsed.error.flatten()
      });
    }

    const { context, templateId, customMessage, format, quality, videoResolution } =
      parsed.data;

    const templatePath = resolveSafeTemplatePath(assetsRoot, templateId);
    if (!templatePath) {
      return reply.code(400).send({
        error: "Invalid templateId",
        message: "templateId must contain only alphanumeric characters, underscores, or hyphens."
      });
    }

    let rawTemplate: string;
    try {
      rawTemplate = await readFile(templatePath, "utf-8");
    } catch {
      return reply.code(404).send({
        error: "Template not found",
        templateId
      });
    }

    const template = TemplateSchema.parse(JSON.parse(rawTemplate));
    const effectiveContext: RenderContext =
      customMessage !== undefined
        ? {
            ...context,
            custom: {
              ...context.custom,
              message: customMessage
            }
          }
        : context;

    const composed = await composeTemplate(template, effectiveContext, {
      assetsRoot,
      workspaceRoot,
      videoResolution
    });

    const outputBuffer = await exportImageFormat(composed.pngBuffer, format, quality);

    return reply
      .code(200)
      .header("Content-Type", FORMAT_CONTENT_TYPE[format])
      .header("X-Image-Width", String(composed.width))
      .header("X-Image-Height", String(composed.height))
      .send(outputBuffer);
  });

  app.post("/api/v1/jobs", async (request, reply) => {
    const parsed = CreateJobRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: "Invalid job payload",
        details: parsed.error.flatten()
      });
    }

    const data = parsed.data;
    const settings = await loadAppSettings(workspaceRoot, options.settingsPath);
    const allowedTemplateRoots = [assetsRoot, workspaceRoot];
    const allowedInputRoots = [
      workspaceRoot,
      settings.osuSongsDir,
      settings.osuSkinsDir,
      settings.osuReplaysDir
    ];
    const allowedOutputRoots = [workspaceRoot, settings.outputDir];

    if (!isAllowedWorkerPath(data.replayPath, allowedInputRoots)) {
      return reply.code(400).send({
        error: "Invalid path",
        message: "replayPath must reside inside workspaceRoot or configured osu! directories."
      });
    }
    if (
      data.osuFilePath !== undefined &&
      data.osuFilePath !== null &&
      data.osuFilePath.trim().length > 0 &&
      !isAllowedWorkerPath(data.osuFilePath, allowedInputRoots)
    ) {
      return reply.code(400).send({
        error: "Invalid path",
        message: "osuFilePath must reside inside workspaceRoot or configured osu! directories."
      });
    }
    if (
      data.skinPath !== undefined &&
      data.skinPath !== null &&
      data.skinPath.trim().length > 0
    ) {
      const skinVal = data.skinPath.trim();
      const isPlainSkinName =
        !skinVal.includes("/") &&
        !skinVal.includes("\\") &&
        !skinVal.includes("\0") &&
        skinVal !== "." &&
        skinVal !== "..";
      if (!isPlainSkinName && !isAllowedWorkerPath(skinVal, [workspaceRoot, settings.osuSkinsDir])) {
        return reply.code(400).send({
          error: "Invalid path",
          message: "skinPath must be a plain skin name or reside inside workspaceRoot / osuSkinsDir."
        });
      }
    }
    if (data.outputDir !== undefined && !isAllowedWorkerPath(data.outputDir, allowedOutputRoots)) {
      return reply.code(400).send({
        error: "Invalid path",
        message: "outputDir must reside inside workspaceRoot or configured outputDir."
      });
    }

    const templateChecks: Array<[string, string | undefined]> = [
      ["hudTemplatePath", data.hudTemplatePath],
      ["thumbnailTemplatePath", data.thumbnailTemplatePath]
    ];
    for (const [field, val] of templateChecks) {
      if (val !== undefined && !isAllowedWorkerPath(val, allowedTemplateRoots)) {
        return reply.code(400).send({
          error: "Invalid path",
          message: `${field} must reside inside assetsRoot or workspaceRoot.`
        });
      }
    }
    if (data.extraOverlays) {
      for (const overlayPath of data.extraOverlays) {
        if (!isAllowedWorkerPath(overlayPath, allowedTemplateRoots)) {
          return reply.code(400).send({
            error: "Invalid path",
            message: "extraOverlays entries must reside inside assetsRoot or workspaceRoot."
          });
        }
      }
    }
    if (
      data.rawVideoOverridePath !== undefined &&
      !isAllowedWorkerPath(data.rawVideoOverridePath, [workspaceRoot])
    ) {
      return reply.code(400).send({
        error: "Invalid path",
        message: "rawVideoOverridePath must reside inside workspaceRoot."
      });
    }

    const job = queue.enqueue(data);
    return reply.code(202).send({
      jobId: job.jobId,
      status: job.status,
      createdAt: job.createdAt
    });
  });

  app.get("/api/v1/jobs", async () => {
    return {
      jobs: queue.listJobs()
    };
  });

  app.get<{ Params: { id: string } }>("/api/v1/jobs/:id", async (request, reply) => {
    const job = queue.getJob(request.params.id);
    if (!job) {
      return reply.code(404).send({
        error: "Job not found",
        jobId: request.params.id
      });
    }
    return job;
  });

  app.post<{ Params: { id: string } }>(
    "/api/v1/jobs/:id/cancel",
    async (request, reply) => {
      const result = queue.cancelJob(request.params.id);
      if (!result.found) {
        return reply.code(404).send({
          error: "Job not found",
          jobId: request.params.id
        });
      }
      return {
        ok: true,
        cancelled: result.cancelled,
        job: result.job
      };
    }
  );

  return app;
}
