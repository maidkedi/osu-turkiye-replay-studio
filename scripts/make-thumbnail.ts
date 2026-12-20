import crypto from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import { composeTemplateFromFile, exportImageFormat } from "@osu-render/composer";
import {
  AppSettingsSchema,
  type AppSettings,
  type PpRulesetMode,
  type RenderContext
} from "@osu-render/contracts";
import { buildRenderContextWithMeta, parseOsrFile } from "@osu-render/osu-data";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

export interface ThumbCliOptions {
  inputs: string[];
  message: string;
  outPath: string | null;
  outDir: string | null;
  template: string;
  ruleset: PpRulesetMode;
  osuPath: string | null;
  profile: string | null;
  format: "png" | "webp" | "jpeg";
  help: boolean;
}

export function parseThumbCliArgs(argv: readonly string[]): ThumbCliOptions {
  const opts: ThumbCliOptions = {
    inputs: [],
    message: "",
    outPath: null,
    outDir: null,
    template: "osuturkiye_thumbnail",
    ruleset: "auto",
    osuPath: null,
    profile: null,
    format: "png",
    help: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--") continue;
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
      continue;
    }
    if ((arg === "-m" || arg === "--message") && argv[i + 1] !== undefined) {
      opts.message = argv[++i]!;
      continue;
    }
    if ((arg === "-o" || arg === "--out") && argv[i + 1] !== undefined) {
      opts.outPath = argv[++i]!;
      continue;
    }
    if (arg === "--out-dir" && argv[i + 1] !== undefined) {
      opts.outDir = argv[++i]!;
      continue;
    }
    if ((arg === "-t" || arg === "--template") && argv[i + 1] !== undefined) {
      opts.template = argv[++i]!;
      continue;
    }
    if ((arg === "-r" || arg === "--ruleset") && argv[i + 1] !== undefined) {
      const val = argv[++i]!.toLowerCase();
      if (val === "auto" || val === "stable" || val === "lazer") {
        opts.ruleset = val;
      } else {
        throw new Error(`Invalid --ruleset value "${val}". Expected auto|stable|lazer.`);
      }
      continue;
    }
    if ((arg === "--osu" || arg === "--osz") && argv[i + 1] !== undefined) {
      opts.osuPath = argv[++i]!;
      continue;
    }
    if ((arg === "-p" || arg === "--profile") && argv[i + 1] !== undefined) {
      opts.profile = argv[++i]!;
      continue;
    }
    if ((arg === "-f" || arg === "--format") && argv[i + 1] !== undefined) {
      const val = argv[++i]!.toLowerCase();
      if (val === "png" || val === "webp" || val === "jpeg" || val === "jpg") {
        opts.format = val === "jpg" ? "jpeg" : val;
      } else {
        throw new Error(`Invalid --format value "${val}". Expected png|webp|jpeg.`);
      }
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${arg}`);
    }
    opts.inputs.push(arg);
  }

  return opts;
}

function slugPart(raw: string, maxLen: number): string {
  const cleaned = raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, maxLen);
  return cleaned || "item";
}

export function buildThumbnailFilename(
  context: RenderContext,
  format: "png" | "webp" | "jpeg" = "png"
): string {
  const player = slugPart(context.player.username, 24);
  const title = slugPart(context.beatmap.title || "beatmap", 32);
  const mods = context.score.mods.length > 0 ? context.score.mods.join("") : "NM";
  const pp = Math.round(context.score.pp);
  const ext = format === "jpeg" ? "jpg" : format;
  return `${player}_${title}_${mods}_${pp}pp_thumbnail.${ext}`;
}

export async function loadAutomationSettings(repoRoot = REPO_ROOT): Promise<AppSettings> {
  const candidates = [
    path.join(repoRoot, "release", "win-unpacked", "data", "workspace", "app-settings.json"),
    path.join(repoRoot, "workspace", "app-settings.json")
  ];

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const raw = JSON.parse(await readFile(candidate, "utf8"));
      return AppSettingsSchema.parse(raw);
    } catch {
      // fall through to next candidate
    }
  }

  const localOsu = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, "osu!")
    : path.join(os.homedir(), "osu!");

  return AppSettingsSchema.parse({
    osuSongsDir: path.join(localOsu, "Songs"),
    osuSkinsDir: path.join(localOsu, "Skins"),
    osuReplaysDir: path.join(localOsu, "Replays"),
    danserBinPath: path.join(repoRoot, "bin", "danser", "danser-cli.exe"),
    ffmpegBinPath: path.join(repoRoot, "bin", "ffmpeg", "ffmpeg.exe"),
    ffprobeBinPath: path.join(repoRoot, "bin", "ffmpeg", "ffprobe.exe"),
    renderConfigPath: path.join(repoRoot, "config", "Render.json"),
    cacheDir: path.join(repoRoot, "workspace", "cache"),
    outputDir: path.join(repoRoot, "workspace", "output"),
    beatmapMirrors: ["https://catboy.best/d", "https://api.nerinyan.moe/d"],
    preferredEncoder: "auto",
    osuApi: { clientId: null, clientSecret: null }
  });
}

async function resolveTemplateFilePath(templateArg: string, repoRoot = REPO_ROOT): Promise<string> {
  if (existsSync(templateArg)) {
    return path.resolve(templateArg);
  }
  const stem = templateArg.replace(/\.json$/i, "");
  const inAssets = path.join(repoRoot, "assets", "templates", `${stem}.json`);
  if (existsSync(inAssets)) {
    return inAssets;
  }
  const inDataAssets = path.join(
    repoRoot,
    "release",
    "win-unpacked",
    "data",
    "assets",
    "templates",
    `${stem}.json`
  );
  if (existsSync(inDataAssets)) {
    return inDataAssets;
  }
  throw new Error(`Template not found: "${templateArg}" (checked ${inAssets})`);
}

async function extractOszIfNeeded(
  osuOrOszPath: string | null,
  replayPath: string,
  cacheDir: string
): Promise<string | null> {
  if (!osuOrOszPath) return null;
  if (!osuOrOszPath.toLowerCase().endsWith(".osz")) {
    return path.resolve(osuOrOszPath);
  }
  const replay = await parseOsrFile(replayPath);
  const buf = await readFile(osuOrOszPath);
  const hash8 = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 8);
  const targetDir = path.join(cacheDir, "osz-extracted", hash8);
  await mkdir(targetDir, { recursive: true });

  const zip = new AdmZip(buf);
  const osuFiles: string[] = [];
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const norm = entry.entryName.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!norm || norm.includes("..")) continue;
    const dest = path.resolve(targetDir, norm);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, entry.getData());
    if (dest.toLowerCase().endsWith(".osu")) osuFiles.push(dest);
  }

  for (const file of osuFiles) {
    const md5 = crypto.createHash("md5").update(await readFile(file)).digest("hex").toLowerCase();
    if (md5 === replay.beatmapMd5.toLowerCase()) return file;
  }
  return osuFiles[0] ?? null;
}

export interface GeneratedThumbnailResult {
  replayPath: string;
  outputPath: string;
  width: number;
  height: number;
  bytes: number;
  elapsedMs: number;
  beatmapFound: boolean;
  warnings: string[];
  context: RenderContext;
}

export async function generateThumbnailFromReplay(options: {
  replayPath: string;
  templatePath: string;
  settings: AppSettings;
  assetsRoot?: string;
  workspaceRoot?: string;
  outputPath?: string | null;
  outputDir?: string | null;
  customMessage?: string;
  osuOrOszPath?: string | null;
  profileOverride?: string | null;
  ppRulesetMode?: PpRulesetMode;
  format?: "png" | "webp" | "jpeg";
}): Promise<GeneratedThumbnailResult> {
  const startedAt = Date.now();
  const format = options.format ?? "png";
  const assetsRoot = options.assetsRoot ?? path.join(REPO_ROOT, "assets");
  const workspaceRoot = options.workspaceRoot ?? REPO_ROOT;

  const explicitOsuPath = await extractOszIfNeeded(
    options.osuOrOszPath ?? null,
    options.replayPath,
    options.settings.cacheDir
  );

  const resolved = await buildRenderContextWithMeta({
    replayPath: options.replayPath,
    settings: options.settings,
    osuFilePath: explicitOsuPath,
    customMessage: options.customMessage ?? "",
    profileOverride: options.profileOverride ?? null,
    ppRulesetMode: options.ppRulesetMode ?? "auto",
    allowMissingBeatmap: true,
    indexFilePath: path.join(workspaceRoot, "workspace", "beatmap-index.json")
  });

  const composed = await composeTemplateFromFile(options.templatePath, resolved.context, {
    assetsRoot,
    workspaceRoot
  });

  const outBuffer =
    format === "png"
      ? composed.pngBuffer
      : await exportImageFormat(composed.pngBuffer, format, 92);

  let finalOutPath = options.outputPath ? path.resolve(options.outputPath) : null;
  if (!finalOutPath) {
    const outDir = options.outputDir
      ? path.resolve(options.outputDir)
      : path.join(options.settings.outputDir, "thumbnails");
    await mkdir(outDir, { recursive: true });
    finalOutPath = path.join(outDir, buildThumbnailFilename(resolved.context, format));
  } else {
    await mkdir(path.dirname(finalOutPath), { recursive: true });
  }

  await writeFile(finalOutPath, outBuffer);

  return {
    replayPath: options.replayPath,
    outputPath: finalOutPath,
    width: composed.width,
    height: composed.height,
    bytes: outBuffer.length,
    elapsedMs: Date.now() - startedAt,
    beatmapFound: resolved.beatmapFound,
    warnings: resolved.warnings,
    context: resolved.context
  };
}

async function expandReplayInputs(inputs: readonly string[]): Promise<string[]> {
  const files: string[] = [];
  for (const input of inputs) {
    const abs = path.resolve(input);
    const info = await stat(abs);
    if (info.isDirectory()) {
      const entries = await readdir(abs, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile() && entry.name.toLowerCase().endsWith(".osr")) {
          files.push(path.join(abs, entry.name));
        }
      }
    } else {
      files.push(abs);
    }
  }
  return files;
}

function printUsage(): void {
  console.log(`Usage:
  pnpm thumb -- <replay.osr|dir> [more.osr...] [options]

Options:
  -m, --message <text>     Optional middle highlight message (e.g. "EZHDDT TOPPLAY?")
  -o, --out <file>         Output image path (single replay mode)
      --out-dir <dir>      Output directory (batch/auto filename mode)
  -t, --template <id|path> Template ID or JSON path (default: osuturkiye_thumbnail)
  -r, --ruleset <mode>     auto | stable | lazer (default: auto)
      --osu <map.osu|.osz> Explicit beatmap .osu or .osz override
  -p, --profile <user>     osu! player name, ID, or profile URL override
  -f, --format <fmt>       png | webp | jpeg (default: png)`);
}

async function main(): Promise<void> {
  const opts = parseThumbCliArgs(process.argv.slice(2));
  if (opts.help || opts.inputs.length === 0) {
    printUsage();
    process.exit(opts.help ? 0 : 1);
  }

  const replays = await expandReplayInputs(opts.inputs);
  if (replays.length === 0) {
    throw new Error("No .osr replay files found in the specified input(s).");
  }
  if (replays.length > 1 && opts.outPath) {
    throw new Error("Use --out-dir instead of --out when processing multiple .osr replays.");
  }

  const settings = await loadAutomationSettings(REPO_ROOT);
  const templatePath = await resolveTemplateFilePath(opts.template, REPO_ROOT);
  console.log(`[thumb] Template: ${path.basename(templatePath)} | Replays: ${replays.length}`);

  for (const replayPath of replays) {
    const res = await generateThumbnailFromReplay({
      replayPath,
      templatePath,
      settings,
      outputPath: opts.outPath,
      outputDir: opts.outDir,
      customMessage: opts.message,
      osuOrOszPath: opts.osuPath,
      profileOverride: opts.profile,
      ppRulesetMode: opts.ruleset,
      format: opts.format
    });

    const c = res.context;
    const modsLabel = c.score.mods.length > 0 ? `+${c.score.mods.join("")}` : "NM";
    console.log(
      `[thumb] OK (${res.elapsedMs}ms) -> ${res.outputPath}\n` +
        `        Player: ${c.player.username} (avatar=${c.player.avatarPath ? "yes" : "fallback"}) | ` +
        `Map: ${c.beatmap.artist} - ${c.beatmap.title} [${c.beatmap.version}] (bg=${c.beatmap.backgroundPath ? "yes" : "fallback"})\n` +
        `        Score: ${modsLabel} | ${c.score.grade} | ${c.beatmap.starRating.toFixed(2)}* | ${Math.round(c.score.pp)}pp | ${c.score.accuracy.toFixed(2)}% | ${c.score.maxCombo.toLocaleString("en-US")}x`
    );
    for (const w of res.warnings) {
      console.warn(`        [warn] ${w}`);
    }
  }
}

const isDirectRun =
  process.argv[1] != null &&
  path.resolve(process.argv[1]).toLowerCase() === path.resolve(__filename).toLowerCase();

if (isDirectRun) {
  main().catch((err: unknown) => {
    console.error(`[thumb] FAILED: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
