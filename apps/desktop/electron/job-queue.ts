import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  TemplateSchema,
  resolveVersusProfile,
  type AppSettings,
  type RenderJobProgress,
  type RenderJobStage,
  type RenderManifest
} from "@osu-render/contracts";
import {
  executeRenderJob,
  executeVersusRenderJob,
  type ExecuteRenderJobOptions,
  type DanserLoginProvider,
  type ExecuteVersusRenderJobOptions
} from "@osu-render/render-engine";
import type {
  EnqueueJobPayload,
  EnqueueVersusJobPayload,
  JobLogEntry,
  JobRecord,
  TimingOverrides
} from "../src/shared/ipc.js";
import { sanitizeId } from "./paths.js";

export type RenderJobExecutor = (options: ExecuteRenderJobOptions) => Promise<RenderManifest>;
export type VersusRenderJobExecutor = (
  options: ExecuteVersusRenderJobOptions
) => Promise<RenderManifest>;

export interface RenderJobQueueOptions {
  assetsRoot: string;
  getSettings: () => Promise<AppSettings>;
  getDanserLogin?: DanserLoginProvider;
  executor?: RenderJobExecutor;
  versusExecutor?: VersusRenderJobExecutor;
  onUpdate?: (job: JobRecord) => void;
  onLog?: (entry: JobLogEntry) => void;
  maxLogsPerJob?: number;
}

type QueuedItem =
  | { kind: "solo"; jobId: string; payload: EnqueueJobPayload }
  | { kind: "versus"; jobId: string; payload: EnqueueVersusJobPayload };

export function applyTimingOverridesToTemplate(
  rawTemplate: unknown,
  timing: TimingOverrides
) {
  const parsed = TemplateSchema.parse(rawTemplate);
  return TemplateSchema.parse({
    ...parsed,
    timeline: {
      ...parsed.timeline,
      fadeInStart: Math.max(0, timing.fadeInStart),
      fadeInDuration: Math.max(0, timing.fadeInDuration),
      fadeOutDuration: Math.max(0, timing.fadeOutDuration),
      fadeOutMode: timing.showResultsScreen ? "before_end" : "none",
      resultsBeforeEndOffset: Math.max(0, timing.resultsBeforeEndOffset)
    }
  });
}

export class RenderJobQueue {
  private readonly assetsRoot: string;
  private readonly getSettings: () => Promise<AppSettings>;
  private readonly getDanserLogin?: DanserLoginProvider;
  private readonly executor: RenderJobExecutor;
  private readonly versusExecutor: VersusRenderJobExecutor;
  private readonly onUpdate?: (job: JobRecord) => void;
  private readonly onLog?: (entry: JobLogEntry) => void;
  private readonly maxLogsPerJob: number;

  private readonly jobs = new Map<string, JobRecord>();
  private readonly jobOrder: string[] = [];
  private readonly pending: QueuedItem[] = [];
  private activeJobId: string | null = null;
  private activeController: AbortController | null = null;
  private activeRunPromise: Promise<void> | null = null;
  private pumpRunning = false;

  constructor(options: RenderJobQueueOptions) {
    this.assetsRoot = options.assetsRoot;
    this.getSettings = options.getSettings;
    this.getDanserLogin = options.getDanserLogin;
    this.executor = options.executor ?? executeRenderJob;
    this.versusExecutor = options.versusExecutor ?? executeVersusRenderJob;
    this.onUpdate = options.onUpdate;
    this.onLog = options.onLog;
    this.maxLogsPerJob = options.maxLogsPerJob ?? 250;
  }

  public list(): JobRecord[] {
    return this.jobOrder
      .slice()
      .reverse()
      .map((id) => this.jobs.get(id))
      .filter((job): job is JobRecord => job !== undefined)
      .map((job) => this.cloneJob(job));
  }

  public get(jobId: string): JobRecord | null {
    const job = this.jobs.get(jobId);
    return job ? this.cloneJob(job) : null;
  }

  public getActiveJobId(): string | null {
    return this.activeJobId;
  }

  public async enqueue(payload: EnqueueJobPayload): Promise<JobRecord> {
    const settings = await this.getSettings();
    const jobId = `job_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const now = new Date().toISOString();
    const outputDir =
      payload.outputDir && payload.outputDir.trim().length > 0
        ? payload.outputDir.trim()
        : settings.outputDir;

    const beatmap = payload.contextOverride.beatmap;
    const beatmapTitle = `${beatmap.artist} - ${beatmap.title} [${beatmap.version}]`;

    const record: JobRecord = {
      jobId,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      status: "queued",
      percent: 0,
      stagePercent: 0,
      message: "Kuyruğa eklendi",
      replayPath: payload.replayPath,
      skinPath: payload.skinPath ?? null,
      customMessage: payload.customMessage ?? "",
      playerName: payload.contextOverride.player.username,
      beatmapTitle,
      outputDir,
      manifest: null,
      error: null,
      logs: []
    };

    this.jobs.set(jobId, record);
    this.jobOrder.push(jobId);
    this.appendLog(record, "info", "queued", `İş kuyruğa alındı: ${beatmapTitle}`);
    this.emitUpdate(record);

    this.pending.push({ kind: "solo", jobId, payload: { ...payload, outputDir } });
    void this.pump();

    return this.cloneJob(record);
  }

  public async enqueueVersus(payload: EnqueueVersusJobPayload): Promise<JobRecord> {
    const settings = await this.getSettings();
    const jobId = `job_1v1_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const now = new Date().toISOString();
    const outputDir =
      payload.outputDir && payload.outputDir.trim().length > 0
        ? payload.outputDir.trim()
        : settings.outputDir;

    const leftPlayer = payload.contextOverride.left.context.player.username;
    const rightPlayer = payload.contextOverride.right.context.player.username;
    const beatmap = payload.contextOverride.left.context.beatmap;
    const beatmapTitle = `${beatmap.artist} - ${beatmap.title} [${beatmap.version}]`;

    const record: JobRecord = {
      jobId,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      status: "queued",
      percent: 0,
      stagePercent: 0,
      message: "1v1 kuyruğa eklendi",
      replayPath: payload.leftReplayPath,
      skinPath: payload.leftSkinPath ?? null,
      customMessage: `1v1 (${payload.audioMode})`,
      playerName: `${leftPlayer} vs ${rightPlayer}`,
      beatmapTitle,
      outputDir,
      manifest: null,
      error: null,
      logs: [],
      mode: "versus"
    };

    this.jobs.set(jobId, record);
    this.jobOrder.push(jobId);
    this.appendLog(record, "info", "queued", `1v1 iş kuyruğa alındı: ${leftPlayer} vs ${rightPlayer}`);
    this.emitUpdate(record);

    this.pending.push({ kind: "versus", jobId, payload: { ...payload, outputDir } });
    void this.pump();

    return this.cloneJob(record);
  }

  public cancel(jobId: string): { ok: boolean } {
    const job = this.jobs.get(jobId);
    if (!job) {
      return { ok: false };
    }

    const pendingIdx = this.pending.findIndex((item) => item.jobId === jobId);
    if (pendingIdx !== -1) {
      this.pending.splice(pendingIdx, 1);
      job.status = "cancelled";
      job.finishedAt = new Date().toISOString();
      job.message = "Kuyrukta iptal edildi";
      this.appendLog(job, "warn", "cancelled", "İş kuyruktayken iptal edildi.");
      this.emitUpdate(job);
      return { ok: true };
    }

    if (this.activeJobId === jobId && this.activeController) {
      this.appendLog(job, "warn", job.status, "İptal sinyali gönderildi, işlem sonlandırılıyor...");
      this.activeController.abort();
      this.emitUpdate(job);
      return { ok: true };
    }

    return { ok: false };
  }

  public async shutdown(timeoutMs = 5000): Promise<void> {
    while (this.pending.length > 0) {
      const next = this.pending.shift();
      if (next) {
        this.cancel(next.jobId);
      }
    }
    if (this.activeJobId) {
      this.cancel(this.activeJobId);
    }
    if (this.activeRunPromise) {
      await Promise.race([
        this.activeRunPromise.catch(() => {}),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, timeoutMs);
          timer.unref();
        })
      ]);
    }
  }

  public clearFinished(): { ok: boolean } {
    const terminal: ReadonlySet<RenderJobStage> = new Set(["completed", "cancelled", "failed"]);
    for (let i = this.jobOrder.length - 1; i >= 0; i--) {
      const id = this.jobOrder[i];
      const job = this.jobs.get(id);
      if (job && terminal.has(job.status)) {
        this.jobs.delete(id);
        this.jobOrder.splice(i, 1);
      }
    }
    return { ok: true };
  }

  private async pump(): Promise<void> {
    if (this.pumpRunning || this.activeJobId !== null) {
      return;
    }
    this.pumpRunning = true;

    try {
      while (this.pending.length > 0) {
        const next = this.pending.shift();
        if (!next) break;
        const job = this.jobs.get(next.jobId);
        if (!job || job.status === "cancelled") {
          continue;
        }
        const runPromise =
          next.kind === "versus"
            ? this.runVersusJob(job, next.payload)
            : this.runSingleJob(job, next.payload);
        this.activeRunPromise = runPromise;
        try {
          await runPromise;
        } finally {
          this.activeRunPromise = null;
        }
      }
    } finally {
      this.pumpRunning = false;
      if (this.pending.length > 0 && this.activeJobId === null) {
        void this.pump();
      }
    }
  }

  private async runSingleJob(job: JobRecord, payload: EnqueueJobPayload): Promise<void> {
    const controller = new AbortController();
    this.activeJobId = job.jobId;
    this.activeController = controller;

    job.startedAt = new Date().toISOString();
    job.status = "resolving_data";
    job.message = "Render hazırlanıyor...";
    this.appendLog(job, "info", "resolving_data", "Render işi başlatıldı.");
    this.emitUpdate(job);

    let tempHudPath: string | null = null;

    try {
      const settings = await this.getSettings();
      const hudId = sanitizeId(payload.hudTemplateId || "hud_default");
      const thumbId = sanitizeId(payload.thumbnailTemplateId || "thumbnail_default");
      const baseHudPath = path.join(this.assetsRoot, "templates", `${hudId}.json`);
      const thumbnailTemplatePath = path.join(this.assetsRoot, "templates", `${thumbId}.json`);

      const rawHud = JSON.parse(await readFile(baseHudPath, "utf8")) as unknown;
      const patchedHud = applyTimingOverridesToTemplate(rawHud, payload.timing);
      tempHudPath = path.join(os.tmpdir(), `osu-studio-hud-${job.jobId}.json`);
      await writeFile(tempHudPath, JSON.stringify(patchedHud, null, 2), "utf8");

      if (controller.signal.aborted) {
        await rm(tempHudPath, { force: true }).catch(() => {});
        tempHudPath = null;
        job.status = "cancelled";
        job.finishedAt = new Date().toISOString();
        job.message = "İptal edildi";
        job.error = null;
        this.appendLog(job, "warn", "cancelled", "Render işi başlatılmadan iptal edildi.");
        this.emitUpdate(job);
        return;
      }

      const emitter = new EventEmitter();
      const seenWarnings = new Set<string>();
      emitter.on("job-warning", (message: string) => {
        if (seenWarnings.has(message)) return;
        seenWarnings.add(message);
        this.appendLog(job, "warn", job.status as RenderJobStage, message);
      });
      emitter.on("job-progress", (progress: RenderJobProgress) => {
        if (controller.signal.aborted) return;
        job.status = progress.stage;
        job.percent = progress.percent;
        job.stagePercent = progress.stagePercent;
        job.message = progress.message;
        this.appendLog(job, "info", progress.stage, progress.message);
        this.emitUpdate(job);
      });

      const manifest = await this.executor({
        request: {
          jobId: job.jobId,
          replayPath: payload.replayPath,
          skinPath: payload.skinPath ?? null,
          osuFilePath: payload.osuFilePath ?? payload.contextOverride.beatmap.osuFilePath ?? null,
          outputDir: job.outputDir,
          slug: payload.slug,
          hudTemplatePath: tempHudPath,
          thumbnailTemplatePath,
          extraOverlays: [],
          customMessage: payload.customMessage ?? "",
          profileOverride: payload.profileOverride ?? null,
          ppRulesetMode: payload.ppRulesetMode ?? payload.contextOverride.score.ppRulesetMode ?? "auto",
          platformProfile: payload.platformProfile ?? "auto",
          danserOverrides: payload.danserOverrides ?? settings.danserProfiles?.solo
        },
        settings,
        assetsRoot: this.assetsRoot,
        signal: controller.signal,
        emitter,
        getDanserLogin: this.getDanserLogin,
        contextOverride: payload.contextOverride
      });

      await rm(tempHudPath, { force: true }).catch(() => {});
      tempHudPath = null;

      if (controller.signal.aborted) {
        job.status = "cancelled";
        job.finishedAt = new Date().toISOString();
        job.message = "İptal edildi";
        job.error = null;
        this.appendLog(job, "warn", "cancelled", "Render işi iptal edildi.");
      } else {
        job.status = "completed";
        job.percent = 100;
        job.stagePercent = 100;
        job.manifest = manifest;
        job.finishedAt = new Date().toISOString();
        job.message = "Render tamamlandı";
        this.appendLog(job, "info", "completed", `Çıktı hazır: ${manifest.outputs.finalVideoPath}`);
      }
      this.emitUpdate(job);
    } catch (error: unknown) {
      if (tempHudPath) {
        await rm(tempHudPath, { force: true }).catch(() => {});
        tempHudPath = null;
      }
      if (controller.signal.aborted) {
        job.status = "cancelled";
        job.finishedAt = new Date().toISOString();
        job.message = "İptal edildi";
        job.error = null;
        this.appendLog(job, "warn", "cancelled", "Render işi kullanıcı tarafından iptal edildi.");
      } else {
        const message = error instanceof Error ? error.message : String(error);
        job.status = "failed";
        job.finishedAt = new Date().toISOString();
        job.error = message;
        job.message = `Hata: ${message}`;
        this.appendLog(job, "error", "failed", message);
      }
      this.emitUpdate(job);
    } finally {
      if (tempHudPath) {
        await rm(tempHudPath, { force: true }).catch(() => {});
      }
      this.activeJobId = null;
      this.activeController = null;
    }
  }

  private async runVersusJob(job: JobRecord, payload: EnqueueVersusJobPayload): Promise<void> {
    const controller = new AbortController();
    this.activeJobId = job.jobId;
    this.activeController = controller;

    job.startedAt = new Date().toISOString();
    job.status = "resolving_data";
    job.message = "1v1 render hazırlanıyor...";
    this.appendLog(job, "info", "resolving_data", "1v1 render işi başlatıldı.");
    this.emitUpdate(job);

    try {
      const settings = await this.getSettings();
      const emitter = new EventEmitter();
      const seenWarnings = new Set<string>();
      emitter.on("job-warning", (message: string) => {
        if (seenWarnings.has(message)) return;
        seenWarnings.add(message);
        this.appendLog(job, "warn", job.status as RenderJobStage, message);
      });
      emitter.on("job-progress", (progress: RenderJobProgress) => {
        if (controller.signal.aborted) return;
        job.status = progress.stage;
        job.percent = progress.percent;
        job.stagePercent = progress.stagePercent;
        job.message = progress.message;
        this.appendLog(job, "info", progress.stage, progress.message);
        this.emitUpdate(job);
      });

      const manifest = await this.versusExecutor({
        request: {
          jobId: job.jobId,
          leftReplayPath: payload.leftReplayPath,
          rightReplayPath: payload.rightReplayPath,
          leftSkinPath: payload.leftSkinPath ?? null,
          rightSkinPath: payload.rightSkinPath ?? null,
          osuFilePath: payload.osuFilePath ?? payload.contextOverride.left.context.beatmap.osuFilePath ?? null,
          outputDir: job.outputDir,
          slug: payload.slug,
          audioMode: payload.audioMode,
          layout: payload.layout ?? "landscape_16_9",
          statsSource: payload.statsSource,
          backgroundPreset: payload.backgroundPreset,
          customBackgroundPath: payload.customBackgroundPath ?? null,
          resolution: payload.resolution,
          ppRulesetMode: payload.ppRulesetMode ?? "auto",
          platformProfile: payload.platformProfile ?? "auto",
          danserOverrides: payload.danserOverrides,
          leftDanserOverrides:
            payload.leftDanserOverrides ?? resolveVersusProfile(settings.danserProfiles, payload.layout, "left"),
          rightDanserOverrides:
            payload.rightDanserOverrides ?? resolveVersusProfile(settings.danserProfiles, payload.layout, "right"),
          contextOverride: payload.contextOverride
        },
        settings,
        assetsRoot: this.assetsRoot,
        signal: controller.signal,
        emitter,
        getDanserLogin: this.getDanserLogin,
        contextOverride: payload.contextOverride
      });

      if (controller.signal.aborted) {
        job.status = "cancelled";
        job.finishedAt = new Date().toISOString();
        job.message = "İptal edildi";
        job.error = null;
        this.appendLog(job, "warn", "cancelled", "1v1 render işi iptal edildi.");
      } else {
        job.status = "completed";
        job.percent = 100;
        job.stagePercent = 100;
        job.manifest = manifest;
        job.finishedAt = new Date().toISOString();
        job.message = "1v1 render tamamlandı";
        this.appendLog(job, "info", "completed", `1v1 çıktı hazır: ${manifest.outputs.finalVideoPath}`);
      }
      this.emitUpdate(job);
    } catch (error: unknown) {
      if (controller.signal.aborted) {
        job.status = "cancelled";
        job.finishedAt = new Date().toISOString();
        job.message = "İptal edildi";
        job.error = null;
        this.appendLog(job, "warn", "cancelled", "1v1 render işi kullanıcı tarafından iptal edildi.");
      } else {
        const message = error instanceof Error ? error.message : String(error);
        job.status = "failed";
        job.finishedAt = new Date().toISOString();
        job.error = message;
        job.message = `Hata: ${message}`;
        this.appendLog(job, "error", "failed", message);
      }
      this.emitUpdate(job);
    } finally {
      this.activeJobId = null;
      this.activeController = null;
    }
  }

  private appendLog(
    job: JobRecord,
    level: JobLogEntry["level"],
    stage: RenderJobStage,
    text: string
  ): void {
    const entry: JobLogEntry = {
      jobId: job.jobId,
      timestamp: new Date().toISOString(),
      level,
      stage,
      text
    };
    job.logs.push(entry);
    if (job.logs.length > this.maxLogsPerJob) {
      job.logs.splice(0, job.logs.length - this.maxLogsPerJob);
    }
    this.onLog?.(entry);
  }

  private emitUpdate(job: JobRecord): void {
    this.onUpdate?.(this.cloneJob(job));
  }

  private cloneJob(job: JobRecord): JobRecord {
    return {
      ...job,
      logs: job.logs.slice()
    };
  }
}
