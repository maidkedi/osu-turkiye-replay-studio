import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type {
  AppSettings,
  RenderContext,
  RenderJobProgress,
  RenderJobRequest,
  RenderJobStage,
  RenderManifest
} from "@osu-render/contracts";
import {
  executeRenderJob,
  type ExecuteRenderJobOptions
} from "@osu-render/render-engine";
import {
  loadAppSettings,
  resolveProfileOptions,
  type WorkerProfileName
} from "./config.js";

export type JobExecutor = (options: ExecuteRenderJobOptions) => Promise<RenderManifest>;

export interface EnqueueWorkerJobInput {
  replayPath: string;
  skinPath?: string | null;
  osuFilePath?: string | null;
  customMessage?: string;
  profileOverride?: string | null;
  profile?: WorkerProfileName;
  outputDir?: string;
  slug?: string;
  hudTemplatePath?: string;
  thumbnailTemplatePath?: string;
  extraOverlays?: string[];
  contextOverride?: RenderContext;
  rawVideoOverridePath?: string;
}

export interface WorkerJobRecord {
  jobId: string;
  status: RenderJobStage;
  percent: number;
  stagePercent: number;
  message: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  replayPath: string;
  skinPath: string | null;
  osuFilePath: string | null;
  customMessage: string;
  profile: WorkerProfileName;
  outputDir: string | null;
  manifest: RenderManifest | null;
  error: string | null;
}

export interface WorkerQueueStats {
  concurrency: 1;
  activeJobId: string | null;
  queuedCount: number;
  totalJobs: number;
}

export interface WorkerJobQueueOptions {
  workspaceRoot: string;
  assetsRoot: string;
  settingsPath?: string;
  jobExecutor?: JobExecutor;
}

interface InternalJobEntry {
  record: WorkerJobRecord;
  input: EnqueueWorkerJobInput;
  abortController: AbortController;
}

const TERMINAL_STAGES = new Set<RenderJobStage>(["completed", "cancelled", "failed"]);

export class WorkerJobQueue {
  private readonly workspaceRoot: string;
  private readonly assetsRoot: string;
  private readonly settingsPath?: string;
  private readonly jobExecutor: JobExecutor;

  private readonly entries = new Map<string, InternalJobEntry>();
  private readonly pendingIds: string[] = [];
  private activeJobId: string | null = null;
  private activeRunPromise: Promise<void> | null = null;
  private pumping = false;

  constructor(options: WorkerJobQueueOptions) {
    this.workspaceRoot = options.workspaceRoot;
    this.assetsRoot = options.assetsRoot;
    this.settingsPath = options.settingsPath;
    this.jobExecutor = options.jobExecutor ?? executeRenderJob;
  }

  enqueue(input: EnqueueWorkerJobInput): WorkerJobRecord {
    const jobId = randomUUID();
    const now = new Date().toISOString();

    const record: WorkerJobRecord = {
      jobId,
      status: "queued",
      percent: 0,
      stagePercent: 0,
      message: "Job queued.",
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      replayPath: input.replayPath,
      skinPath: input.skinPath ?? null,
      osuFilePath: input.osuFilePath ?? null,
      customMessage: input.customMessage ?? "",
      profile: input.profile ?? "auto",
      outputDir: input.outputDir ?? null,
      manifest: null,
      error: null
    };

    const entry: InternalJobEntry = {
      record,
      input,
      abortController: new AbortController()
    };

    this.entries.set(jobId, entry);
    this.pendingIds.push(jobId);

    void this.pump();

    return this.cloneRecord(record);
  }

  getJob(jobId: string): WorkerJobRecord | null {
    const entry = this.entries.get(jobId);
    return entry ? this.cloneRecord(entry.record) : null;
  }

  listJobs(): WorkerJobRecord[] {
    return Array.from(this.entries.values(), (entry) => this.cloneRecord(entry.record));
  }

  getStats(): WorkerQueueStats {
    return {
      concurrency: 1,
      activeJobId: this.activeJobId,
      queuedCount: this.pendingIds.length,
      totalJobs: this.entries.size
    };
  }

  cancelJob(jobId: string): { found: boolean; cancelled: boolean; job: WorkerJobRecord | null } {
    const entry = this.entries.get(jobId);
    if (!entry) {
      return { found: false, cancelled: false, job: null };
    }

    if (TERMINAL_STAGES.has(entry.record.status)) {
      return {
        found: true,
        cancelled: false,
        job: this.cloneRecord(entry.record)
      };
    }

    const pendingIdx = this.pendingIds.indexOf(jobId);
    if (pendingIdx !== -1) {
      this.pendingIds.splice(pendingIdx, 1);
      entry.abortController.abort();
      entry.record.status = "cancelled";
      entry.record.message = "Job cancelled before start.";
      entry.record.finishedAt = new Date().toISOString();
      return {
        found: true,
        cancelled: true,
        job: this.cloneRecord(entry.record)
      };
    }

    // Active job: trigger AbortController
    entry.abortController.abort();
    entry.record.status = "cancelled";
    entry.record.message = "Cancellation requested.";
    return {
      found: true,
      cancelled: true,
      job: this.cloneRecord(entry.record)
    };
  }

  async shutdown(timeoutMs = 5000): Promise<void> {
    while (this.pendingIds.length > 0) {
      const id = this.pendingIds.shift();
      if (id) {
        this.cancelJob(id);
      }
    }
    if (this.activeJobId) {
      this.cancelJob(this.activeJobId);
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

  private async pump(): Promise<void> {
    if (this.pumping || this.activeJobId !== null) {
      return;
    }

    this.pumping = true;
    try {
      while (this.pendingIds.length > 0) {
        const nextId = this.pendingIds.shift();
        if (!nextId) break;

        const entry = this.entries.get(nextId);
        if (!entry || entry.abortController.signal.aborted) {
          continue;
        }

        this.activeJobId = nextId;
        const runPromise = this.runEntry(entry);
        this.activeRunPromise = runPromise;
        try {
          await runPromise;
        } finally {
          this.activeRunPromise = null;
          this.activeJobId = null;
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  private async runEntry(entry: InternalJobEntry): Promise<void> {
    const { record, input, abortController } = entry;
    record.startedAt = new Date().toISOString();
    record.status = "resolving_data";
    record.message = "Starting render job…";

    const emitter = new EventEmitter();
    emitter.on("job-progress", (progress: RenderJobProgress) => {
      if (abortController.signal.aborted) {
        return;
      }
      record.status = progress.stage;
      record.percent = progress.percent;
      record.stagePercent = progress.stagePercent;
      record.message = progress.message;
    });

    try {
      const settings: AppSettings = await loadAppSettings(
        this.workspaceRoot,
        this.settingsPath
      );
      const profileOptions = await resolveProfileOptions(input.profile);
      const outputDir = input.outputDir ?? settings.outputDir;
      record.outputDir = outputDir;

      if (abortController.signal.aborted) {
        record.status = "cancelled";
        record.message = "Job cancelled.";
        record.finishedAt = new Date().toISOString();
        return;
      }

      const request: RenderJobRequest = {
        jobId: record.jobId,
        replayPath: input.replayPath,
        skinPath: input.skinPath ?? null,
        osuFilePath: input.osuFilePath ?? null,
        outputDir,
        slug: input.slug,
        hudTemplatePath: input.hudTemplatePath,
        thumbnailTemplatePath: input.thumbnailTemplatePath,
        extraOverlays: input.extraOverlays ?? [],
        customMessage: input.customMessage ?? "",
        profileOverride: input.profileOverride ?? null,
        platformProfile: profileOptions.platformProfile,
        resolutionOverride: profileOptions.resolutionOverride
      };

      const manifest = await this.jobExecutor({
        request,
        settings,
        assetsRoot: this.assetsRoot,
        signal: abortController.signal,
        emitter,
        contextOverride: input.contextOverride,
        rawVideoOverridePath: input.rawVideoOverridePath
      });

      if (abortController.signal.aborted) {
        record.status = "cancelled";
        record.message = "Job cancelled.";
        record.finishedAt = new Date().toISOString();
        return;
      }

      record.status = "completed";
      record.percent = 100;
      record.stagePercent = 100;
      record.message = "Render job completed.";
      record.manifest = manifest;
      record.finishedAt = new Date().toISOString();
    } catch (error) {
      if (abortController.signal.aborted) {
        record.status = "cancelled";
        record.message = "Job cancelled.";
        record.error = null;
      } else {
        record.status = "failed";
        const message = error instanceof Error ? error.message : String(error);
        record.error = message;
        record.message = `Render job failed: ${message}`;
      }
      record.finishedAt = new Date().toISOString();
    }
  }

  private cloneRecord(record: WorkerJobRecord): WorkerJobRecord {
    return {
      ...record,
      manifest: record.manifest ? structuredClone(record.manifest) : null
    };
  }
}
