import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";

const ROOT_DIR = path.resolve(import.meta.dirname, "..", "..");
const DESKTOP_DIR = path.join(ROOT_DIR, "apps", "desktop");

const MAIN_BUNDLE = path.join(DESKTOP_DIR, "dist-electron", "main.mjs");
const PRELOAD_BUNDLE = path.join(DESKTOP_DIR, "dist-electron", "preload.cjs");
const RENDERER_INDEX = path.join(DESKTOP_DIR, "dist", "index.html");

interface SmokeResultPayload {
  ok: boolean;
  nodeRequireUndefined: boolean;
  bootstrapOk: boolean;
  templateCount: number;
  templateIds?: string[];
  previewWidth?: number;
  previewHeight?: number;
  previewHasAlpha?: boolean;
  previewDataUrl: string;
}

async function isFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}

async function resolveElectronExecutable(): Promise<{
  command: string;
  useShell: boolean;
}> {
  const candidates: Array<{ command: string; useShell: boolean }> =
    process.platform === "win32"
      ? [
          {
            command: path.join(DESKTOP_DIR, "node_modules", "electron", "dist", "electron.exe"),
            useShell: false
          },
          {
            command: path.join(ROOT_DIR, "node_modules", "electron", "dist", "electron.exe"),
            useShell: false
          },
          {
            command: path.join(DESKTOP_DIR, "node_modules", ".bin", "electron.cmd"),
            useShell: true
          }
        ]
      : [
          {
            command: path.join(DESKTOP_DIR, "node_modules", "electron", "dist", "electron"),
            useShell: false
          },
          {
            command: path.join(DESKTOP_DIR, "node_modules", ".bin", "electron"),
            useShell: false
          }
        ];

  for (const candidate of candidates) {
    if (await isFile(candidate.command)) {
      return candidate;
    }
  }

  throw new Error(
    `Could not locate Electron binary in ${DESKTOP_DIR}. Checked:\n${candidates
      .map((c) => `  - ${c.command}`)
      .join("\n")}`
  );
}

function runElectronSmoke(
  command: string,
  useShell: boolean,
  timeoutMs: number
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      OSU_STUDIO_SMOKE_TEST: "1"
    };
    delete env.ELECTRON_RUN_AS_NODE;

    const child = spawn(command, [DESKTOP_DIR], {
      cwd: ROOT_DIR,
      env,
      shell: useShell,
      windowsHide: true
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(
          new Error(
            `Electron smoke test timed out after ${timeoutMs}ms.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`
          )
        );
      }
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    child.on("close", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      }
    });
  });
}

describe("Electron Desktop Smoke E2E", () => {
  it("verifies production build artifacts exist", async () => {
    expect(await isFile(MAIN_BUNDLE)).toBe(true);
    expect(await isFile(PRELOAD_BUNDLE)).toBe(true);
    expect(await isFile(RENDERER_INDEX)).toBe(true);
  });

  it("launches real Electron app in smoke mode and validates security, IPC, templates, and HUD preview PNG", async () => {
    const { command, useShell } = await resolveElectronExecutable();
    const { code, stdout, stderr } = await runElectronSmoke(
      command,
      useShell,
      45_000
    );

    expect(
      code,
      `Electron exited with non-zero code ${String(code)}.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`
    ).toBe(0);

    const smokeLine = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith("SMOKE_RESULT:"));

    expect(
      smokeLine,
      `Missing SMOKE_RESULT line in Electron stdout.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`
    ).toBeDefined();

    const payload = JSON.parse(
      (smokeLine as string).slice("SMOKE_RESULT:".length)
    ) as SmokeResultPayload;

    expect(payload.nodeRequireUndefined).toBe(true);
    expect(payload.bootstrapOk).toBe(true);
    expect(payload.templateCount).toBeGreaterThanOrEqual(2);
    if (Array.isArray(payload.templateIds)) {
      expect(payload.templateIds).toContain("hud_default");
      expect(payload.templateIds).toContain("thumbnail_default");
    }

    expect(payload.previewDataUrl.startsWith("data:image/png;base64,")).toBe(
      true
    );

    const base64Body = payload.previewDataUrl.slice(
      "data:image/png;base64,".length
    );
    const pngBuf = Buffer.from(base64Body, "base64");
    const meta = await sharp(pngBuf).metadata();

    expect(meta.format).toBe("png");
    expect(meta.width).toBe(680);
    expect(meta.height).toBe(240);
    expect(meta.hasAlpha).toBe(true);
    expect(meta.channels).toBe(4);
  });
});
