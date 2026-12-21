#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  TemplateSchema,
  type RenderJobProgress,
  type RenderJobRequest
} from "@osu-render/contracts";
import { buildRenderContext } from "@osu-render/osu-data";
import { composeTemplate, exportImageFormat } from "@osu-render/composer";
import { executeRenderJob, slugifyRenderJob } from "@osu-render/render-engine";
import {
  loadAppSettings,
  resolveProfileOptions,
  resolveSafeTemplatePath,
  resolveWorkspaceRoot,
  WorkerProfileNameSchema
} from "./config.js";
import { buildServer } from "./server.js";

function printUsage(): void {
  const usage = [
    "Usage: osu-render-worker <command> [options]",
    "",
    "Commands:",
    "  render     --osr <path> [--osk <path>] [--osu <path>] [--message \"...\"]",
    "             [--profile windows-nvenc|debian-cpu] [--out <dir>]",
    "             [--hud-template <path>] [--thumb-template <path>]",
    "",
    "  thumbnail  --osr <path> [--osu <path>] [--message \"...\"]",
    "             [--template <id|path>] [--format png|webp|jpeg] [--out <filePath>]",
    "",
    "  serve      [--host 0.0.0.0] [--port 4170]"
  ].join("\n");
  console.log(usage);
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function resolveTemplateArg(
  templateArg: string,
  assetsRoot: string
): Promise<string> {
  const trimmed = templateArg.trim();
  const looksLikePath =
    trimmed.endsWith(".json") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    path.isAbsolute(trimmed);

  if (looksLikePath) {
    const resolved = path.resolve(trimmed);
    if (!(await fileExists(resolved))) {
      throw new Error(`Template file not found: ${resolved}`);
    }
    return resolved;
  }

  const safePath = resolveSafeTemplatePath(assetsRoot, trimmed);
  if (!safePath || !(await fileExists(safePath))) {
    throw new Error(`Template "${trimmed}" not found in ${path.join(assetsRoot, "templates")}`);
  }
  return safePath;
}

async function handleRenderCommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      osr: { type: "string" },
      osk: { type: "string" },
      osu: { type: "string" },
      message: { type: "string" },
      profile: { type: "string" },
      out: { type: "string" },
      "hud-template": { type: "string" },
      "thumb-template": { type: "string" },
      help: { type: "boolean", short: "h" }
    },
    strict: true
  });

  if (values.help) {
    printUsage();
    return;
  }

  if (!values.osr) {
    throw new Error("render requires --osr <path>");
  }

  const profileName = values.profile
    ? WorkerProfileNameSchema.parse(values.profile)
    : "auto";
  const profileOptions = await resolveProfileOptions(profileName);

  const workspaceRoot = resolveWorkspaceRoot();
  const assetsRoot = path.join(workspaceRoot, "assets");
  const settings = await loadAppSettings(workspaceRoot);

  const outputDir = values.out ? path.resolve(values.out) : settings.outputDir;
  const request: RenderJobRequest = {
    jobId: randomUUID(),
    replayPath: path.resolve(values.osr),
    skinPath: values.osk ? path.resolve(values.osk) : null,
    osuFilePath: values.osu ? path.resolve(values.osu) : null,
    outputDir,
    hudTemplatePath: values["hud-template"]
      ? path.resolve(values["hud-template"])
      : undefined,
    thumbnailTemplatePath: values["thumb-template"]
      ? path.resolve(values["thumb-template"])
      : undefined,
    extraOverlays: [],
    customMessage: values.message ?? "",
    profileOverride: null,
    platformProfile: profileOptions.platformProfile,
    resolutionOverride: profileOptions.resolutionOverride
  };

  const emitter = new EventEmitter();
  emitter.on("job-progress", (progress: RenderJobProgress) => {
    console.log(
      `[${progress.stage}] ${progress.percent.toFixed(1)}% (${progress.stagePercent.toFixed(1)}%) - ${progress.message}`
    );
  });

  const manifest = await executeRenderJob({
    request,
    settings,
    assetsRoot,
    emitter
  });

  console.log(`Manifest: ${manifest.outputs.manifestPath}`);
}

async function handleThumbnailCommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      osr: { type: "string" },
      osu: { type: "string" },
      message: { type: "string" },
      template: { type: "string", default: "thumbnail_default" },
      format: { type: "string", default: "png" },
      quality: { type: "string", default: "90" },
      out: { type: "string" },
      help: { type: "boolean", short: "h" }
    },
    strict: true
  });

  if (values.help) {
    printUsage();
    return;
  }

  if (!values.osr) {
    throw new Error("thumbnail requires --osr <path>");
  }

  const format = values.format;
  if (format !== "png" && format !== "webp" && format !== "jpeg") {
    throw new Error(`Unsupported --format "${format}". Expected png, webp, or jpeg.`);
  }

  const quality = Number(values.quality);
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) {
    throw new Error(`Invalid --quality "${values.quality}". Expected integer 1..100.`);
  }

  const workspaceRoot = resolveWorkspaceRoot();
  const assetsRoot = path.join(workspaceRoot, "assets");
  const settings = await loadAppSettings(workspaceRoot);

  const templatePath = await resolveTemplateArg(
    values.template ?? "thumbnail_default",
    assetsRoot
  );
  const templateRaw = await readFile(templatePath, "utf-8");
  const template = TemplateSchema.parse(JSON.parse(templateRaw));

  const context = await buildRenderContext({
    replayPath: path.resolve(values.osr),
    settings,
    osuFilePath: values.osu ? path.resolve(values.osu) : null,
    customMessage: values.message ?? ""
  });

  const composed = await composeTemplate(template, context, {
    assetsRoot,
    workspaceRoot
  });
  const outputBuffer = await exportImageFormat(composed.pngBuffer, format, quality);

  const slug = slugifyRenderJob(context);
  const outPath = values.out
    ? path.resolve(values.out)
    : path.join(settings.outputDir, `${slug}_thumbnail.${format}`);

  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, outputBuffer);

  console.log(
    JSON.stringify(
      {
        ok: true,
        outputPath: outPath,
        templateId: template.id,
        format,
        width: composed.width,
        height: composed.height,
        bytes: outputBuffer.byteLength
      },
      null,
      2
    )
  );
}

async function handleServeCommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      host: { type: "string", default: process.env.HOST ?? "127.0.0.1" },
      port: { type: "string", default: process.env.PORT ?? "4170" },
      "api-key": { type: "string" },
      "allow-unauthenticated": { type: "boolean", default: false },
      help: { type: "boolean", short: "h" }
    },
    strict: true
  });

  if (values.help) {
    printUsage();
    return;
  }

  const host = values.host ?? "127.0.0.1";
  const port = Number(values.port ?? "4170");
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid --port "${values.port}". Expected integer 0..65535.`);
  }

  const server = buildServer({
    logger: true,
    host,
    apiKey: values["api-key"],
    allowUnauthenticated: Boolean(values["allow-unauthenticated"])
  });

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.log.info({ signal }, "Shutting down worker server…");
    try {
      await server.close();
      process.exit(0);
    } catch (error) {
      server.log.error(error, "Error during graceful shutdown");
      process.exit(1);
    }
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  const address = await server.listen({ host, port });
  console.log(`@osu-render/worker listening on ${address}`);
}

export async function runCli(rawArgv: string[]): Promise<void> {
  const argv = rawArgv[0] === "--" ? rawArgv.slice(1) : rawArgv;
  const subcommand = argv[0];

  if (!subcommand || subcommand === "-h" || subcommand === "--help") {
    printUsage();
    return;
  }

  const rest = argv.slice(1);
  switch (subcommand) {
    case "render":
      await handleRenderCommand(rest);
      break;
    case "thumbnail":
      await handleThumbnailCommand(rest);
      break;
    case "serve":
      await handleServeCommand(rest);
      break;
    default:
      throw new Error(`Unknown command "${subcommand}". Expected render, thumbnail, or serve.`);
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const current = path.resolve(fileURLToPath(import.meta.url));
  const target = path.resolve(entry);
  return process.platform === "win32"
    ? current.toLowerCase() === target.toLowerCase()
    : current === target;
}

if (isMainModule()) {
  runCli(process.argv.slice(2)).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}`);
    process.exit(1);
  });
}
