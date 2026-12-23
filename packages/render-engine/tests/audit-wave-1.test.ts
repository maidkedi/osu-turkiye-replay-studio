import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { createPatchedDanserConfig } from "../src/config-patcher.js";
import { clearDanserCredentials, syncDanserCredentials } from "../src/danser-credentials.js";
import { unpackOskSkin } from "../src/osk-manager.js";

let tempRoot = "";

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tempRoot, prefix));
  return dir;
}

const BASE_RENDER_CONFIG = {
  General: {
    OsuSongsDir: "C:/osu/songs",
    OsuSkinsDir: "C:/osu/skins",
    OsuReplaysDir: "C:/osu/replays",
    DiscordPresenceOn: true,
    UnpackOszFiles: true
  },
  Skin: { CurrentSkin: "Default" },
  Recording: {
    FrameWidth: 2560,
    FrameHeight: 1440,
    FPS: 60,
    OutputDir: "C:/render/out",
    Encoder: "libx264",
    h264_nvenc: { Preset: "p5", CQ: 20 },
    libx264: { Preset: "medium", CRF: 18 }
  },
  Playfield: { LeadInHold: 2 },
  Gameplay: {
    ResultsScreenTime: 5,
    ScoreBoard: { Show: true, HideOthers: false, Mode: "Country" }
  },
  Audio: { MusicVolume: 40, SampleVolume: 60 }
};

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(tmpdir(), "render-engine-wave1-"));
});

afterEach(async () => {
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true });
    tempRoot = "";
  }
});

describe("config-patcher: user overrides survive patching", () => {
  async function patch(
    danserOverrides: Record<string, unknown> | undefined,
    options: Partial<Parameters<typeof createPatchedDanserConfig>[0]> = {}
  ) {
    const danserDir = await makeTempDir("danser-");
    const baseConfigPath = await makeTempDir("base-");
    const configPath = path.join(baseConfigPath, "Render.json");
    await writeFile(configPath, JSON.stringify(BASE_RENDER_CONFIG), "utf-8");
    const tempOutputDir = await makeTempDir("out-");

    return createPatchedDanserConfig({
      jobId: "job-1",
      baseRenderConfigPath: configPath,
      danserDir,
      osuSongsDir: "C:/osu/songs",
      osuSkinsDir: "C:/osu/skins",
      osuReplaysDir: "C:/osu/replays",
      tempOutputDir,
      platformProfile: "windows_nvenc",
      intermediateCq: 15,
      danserOverrides,
      ...options
    });
  }

  it("keeps an explicit h264_nvenc CQ instead of intermediateCq", async () => {
    const patched = await patch({
      Recording: { h264_nvenc: { CQ: 11, Preset: "p1" } }
    });

    const recording = patched.rawConfig.Recording as Record<string, unknown>;
    const nvenc = recording.h264_nvenc as Record<string, unknown>;
    expect(nvenc.CQ).toBe(11);
    expect(nvenc.Preset).toBe("p1");
    expect(recording.Encoder).toBe("h264_nvenc");
  });

  it("keeps an explicit libx264 CRF instead of intermediateCq", async () => {
    const patched = await patch(
      { Recording: { libx264: { CRF: 16 } } },
      { platformProfile: "linux_x264" }
    );

    const recording = patched.rawConfig.Recording as Record<string, unknown>;
    const x264 = recording.libx264 as Record<string, unknown>;
    expect(x264.CRF).toBe(16);
    expect(x264.Preset).toBe("veryfast");
    expect(recording.Encoder).toBe("libx264");
  });

  it("falls back to intermediateCq when no override is given", async () => {
    const patched = await patch(undefined);
    const recording = patched.rawConfig.Recording as Record<string, unknown>;
    const nvenc = recording.h264_nvenc as Record<string, unknown>;
    expect(nvenc.CQ).toBe(15);
    expect(nvenc.Preset).toBe("p4");
  });

  it("writes the patched settings file into the danser settings dir", async () => {
    const patched = await patch({ General: { DiscordPresenceOn: true } });
    expect(path.dirname(patched.settingsFilePath)).toBe(
      path.join(path.dirname(path.dirname(patched.settingsFilePath)), "settings")
    );
    expect(patched.settingsFilePath.endsWith(`${patched.settingsName}.json`)).toBe(true);

    const written = JSON.parse(await readFile(patched.settingsFilePath, "utf-8")) as Record<string, unknown>;
    const general = written.General as Record<string, unknown>;
    expect(general.DiscordPresenceOn).toBe(true);
    expect(general.UnpackOszFiles).toBe(false);
    expect((written.Recording as Record<string, unknown>).OutputDir).toBeUndefined;
  });
});

describe("danser-credentials", () => {
  it("syncDanserCredentials writes client credentials for an online scoreboard", async () => {
    const danserDir = await makeTempDir("creds-");
    const result = await syncDanserCredentials({
      danserDir,
      osuApi: { clientId: "abc", clientSecret: "secret" },
      configs: [BASE_RENDER_CONFIG]
    });

    expect(result.written).toBe(true);
    const filePath = path.join(danserDir, "settings", "credentials.json");
    const written = JSON.parse(await readFile(filePath, "utf-8")) as Record<string, unknown>;
    expect(written.ClientId).toBe("abc");
    expect(written.ClientSecret).toBe("secret");
    expect(written.AuthType).toBe("ClientCredentials");
  });

  it("syncDanserCredentials returns a warning when API details are missing", async () => {
    const danserDir = await makeTempDir("creds-");
    const result = await syncDanserCredentials({
      danserDir,
      osuApi: { clientId: null, clientSecret: null },
      configs: [BASE_RENDER_CONFIG]
    });

    expect(result.written).toBe(false);
    expect(result.warning).toBeTruthy();
  });

  it("clearDanserCredentials scrubs tokens and the client secret", async () => {
    const danserDir = await makeTempDir("creds-");
    await mkdir(path.join(danserDir, "settings"), { recursive: true });
    const filePath = path.join(danserDir, "settings", "credentials.json");
    await writeFile(
      filePath,
      JSON.stringify({
        ClientId: "abc",
        ClientSecret: "secret",
        AuthType: "AuthorizationCode",
        CallbackPort: 8294,
        AccessToken: "token",
        Expiry: "2030-01-01T00:00:00Z",
        RefreshToken: "refresh"
      }),
      "utf-8"
    );

    await clearDanserCredentials(danserDir);

    const scrubbed = JSON.parse(await readFile(filePath, "utf-8")) as Record<string, unknown>;
    expect(scrubbed.ClientId).toBe("");
    expect(scrubbed.ClientSecret).toBe("");
    expect(scrubbed.AccessToken).toBe("");
    expect(scrubbed.RefreshToken).toBe("");
  });

  it("clearDanserCredentials is a no-op when no credentials file exists", async () => {
    const danserDir = await makeTempDir("creds-");
    await expect(clearDanserCredentials(danserDir)).resolves.toBeUndefined();
  });
});

describe("osk-manager: unpackOskSkin archive guards", () => {
  it("rejects an archive with more than 4000 file entries", async () => {
    const workDir = await makeTempDir("osk-");
    const skinsDir = path.join(workDir, "skins");

    const zip = new AdmZip();
    for (let i = 0; i < 4005; i += 1) {
      zip.addFile(`file-${String(i).padStart(5, "0")}.txt`, Buffer.from("x"));
    }

    const oskPath = path.join(workDir, "huge.osk");
    await writeFile(oskPath, zip.toBuffer());

    await expect(unpackOskSkin(oskPath, skinsDir)).rejects.toThrow(/maximum entry limit/i);
  });

  it("unpacks a small archive into the skins directory", async () => {
    const workDir = await makeTempDir("osk-");
    const skinsDir = path.join(workDir, "skins");

    const zip = new AdmZip();
    zip.addFile("skin.ini", Buffer.from("[General]\nName: Test"));
    zip.addFile("cursor.png", Buffer.from("not-really-a-png"));

    const oskPath = path.join(workDir, "tiny.osk");
    await writeFile(oskPath, zip.toBuffer());

    const result = await unpackOskSkin(oskPath, skinsDir);
    expect(result.fromCache).toBe(false);
    expect(result.hash8).toMatch(/^[a-f0-9]{8}$/);
    expect(result.skinDir).toBe(path.join(skinsDir, result.skinName));
    expect(await readFile(path.join(result.skinDir, "skin.ini"), "utf-8")).toContain("Name: Test");
  });
});
