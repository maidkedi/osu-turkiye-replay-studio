import crypto from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import AdmZip from "adm-zip";

export interface PreparedSkinResult {
  skinName: string;
  skinDir: string;
  hash8: string | null;
  fromCache: boolean;
  flattenedSingleRoot: boolean;
}

export function sanitizeSkinSafeName(oskPath: string): string {
  const base = path.basename(oskPath);
  const stripped = base.replace(/\.(osk|zip)$/i, "");
  const replaced = stripped.replace(/[^a-zA-Z0-9_-]+/g, "_");
  const trimmed = replaced.replace(/^_+|_+$/g, "");
  const capped = trimmed.slice(0, 32);
  return capped.length > 0 ? capped : "skin";
}

async function dirHasContent(dirPath: string): Promise<boolean> {
  try {
    const entries = await readdir(dirPath);
    if (entries.length > 0) {
      return true;
    }
    try {
      await stat(path.join(dirPath, "skin.ini"));
      return true;
    } catch {
      return false;
    }
  } catch {
    return false;
  }
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    const s = await stat(p);
    return s.isDirectory();
  } catch {
    return false;
  }
}

async function isFile(p: string): Promise<boolean> {
  try {
    const s = await stat(p);
    return s.isFile();
  } catch {
    return false;
  }
}

function safeJoin(base: string, ...segments: string[]): string | null {
  const resolved = path.resolve(base, ...segments);
  if (!resolved.startsWith(path.resolve(base) + path.sep) && resolved !== path.resolve(base)) {
    return null;
  }
  return resolved;
}

export async function unpackOskSkin(
  oskPath: string,
  osuSkinsDir: string
): Promise<PreparedSkinResult> {
  const buffer = await readFile(oskPath);
  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
  const hash8 = sha256.slice(0, 8);

  const skinName = `__auto_${sanitizeSkinSafeName(oskPath)}_${hash8}`;
  const skinDir = path.join(osuSkinsDir, skinName);

  if (await isDirectory(skinDir)) {
    if (await dirHasContent(skinDir)) {
      return {
        skinName,
        skinDir,
        hash8,
        fromCache: true,
        flattenedSingleRoot: false
      };
    }
    // Empty leftover dir would block the staging rename below (EEXIST) and
    // cause the freshly unpacked skin to be discarded; remove it first.
    await rm(skinDir, { recursive: true, force: true });
  }

  const MAX_OSK_ENTRIES = 4000;
  const MAX_OSK_ENTRY_BYTES = 64 * 1024 * 1024;
  const MAX_OSK_TOTAL_BYTES = 512 * 1024 * 1024;

  const zip = new AdmZip(buffer);
  const allEntries = zip.getEntries();

  interface ZipEntryMeta {
    entry: AdmZip.IZipEntry;
    normalizedName: string;
  }

  const fileEntries: ZipEntryMeta[] = [];

  for (const entry of allEntries) {
    if (entry.isDirectory) continue;

    const rawName = entry.rawEntryName
      ? entry.rawEntryName.toString("utf8").replace(/\\/g, "/")
      : entry.entryName.replace(/\\/g, "/");
    if (rawName.split("/").includes("..")) continue;

    let name = entry.entryName.replace(/\\/g, "/");
    name = name.replace(/^\.\//, "").replace(/^\/+/, "");

    if (name.startsWith("__MACOSX/") || name === ".DS_Store") continue;
    if (name.length === 0) continue;
    const segments = name.split("/").filter((seg) => seg.length > 0 && seg !== ".");
    if (segments.length === 0 || segments.includes("..")) continue;
    name = segments.join("/");

    if (fileEntries.length >= MAX_OSK_ENTRIES) {
      throw new Error(`Skin archive exceeds maximum entry limit (${MAX_OSK_ENTRIES}).`);
    }
    if (entry.header && entry.header.size > MAX_OSK_ENTRY_BYTES) {
      throw new Error(`Skin archive entry "${name}" exceeds maximum size limit.`);
    }

    fileEntries.push({
      entry,
      normalizedName: name
    });
  }

  let flattenedSingleRoot = false;

  if (fileEntries.length > 0) {
    const firstSegments = new Set<string>();
    let allHaveSlash = true;

    for (const fe of fileEntries) {
      const slashIdx = fe.normalizedName.indexOf("/");
      if (slashIdx === -1) {
        allHaveSlash = false;
        break;
      }
      firstSegments.add(fe.normalizedName.slice(0, slashIdx));
    }

    if (allHaveSlash && firstSegments.size === 1) {
      const rootFolder = [...firstSegments][0];
      flattenedSingleRoot = true;

      for (const fe of fileEntries) {
        fe.normalizedName = fe.normalizedName.slice(rootFolder.length + 1);
      }
    }
  }

  await mkdir(osuSkinsDir, { recursive: true });

  const stagingDir = path.join(
    osuSkinsDir,
    `${skinName}.tmp-${crypto.randomUUID()}`
  );

  try {
    await rm(stagingDir, { recursive: true, force: true });
    await mkdir(stagingDir, { recursive: true });

    let totalExtractedBytes = 0;
    for (const fe of fileEntries) {
      if (fe.normalizedName.length === 0) continue;

      const targetPath = safeJoin(stagingDir, ...fe.normalizedName.split("/"));
      if (targetPath === null) continue;

      const data = fe.entry.getData();
      if (data.length > MAX_OSK_ENTRY_BYTES) {
        throw new Error(`Skin archive entry "${fe.normalizedName}" exceeds maximum size limit.`);
      }
      totalExtractedBytes += data.length;
      if (totalExtractedBytes > MAX_OSK_TOTAL_BYTES) {
        throw new Error(`Skin archive exceeds maximum uncompressed size (${MAX_OSK_TOTAL_BYTES} bytes).`);
      }

      await mkdir(path.dirname(targetPath), { recursive: true });
      await writeFile(targetPath, data);
    }

    if (await isDirectory(skinDir)) {
      await rm(stagingDir, { recursive: true, force: true });
    } else {
      const { rename } = await import("node:fs/promises");
      try {
        await rename(stagingDir, skinDir);
      } catch (renameErr: unknown) {
        if (
          typeof renameErr === "object" &&
          renameErr !== null &&
          "code" in renameErr &&
          (renameErr as NodeJS.ErrnoException).code === "EEXIST"
        ) {
          await rm(stagingDir, { recursive: true, force: true });
        } else {
          throw renameErr;
        }
      }
    }
  } catch (err) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  return {
    skinName,
    skinDir,
    hash8,
    fromCache: false,
    flattenedSingleRoot
  };
}

export async function resolveSkinSelection(
  skinPathOrName: string | null | undefined,
  osuSkinsDir: string,
  fallbackSkinName: string
): Promise<PreparedSkinResult> {
  if (!skinPathOrName || skinPathOrName.trim().length === 0) {
    return {
      skinName: fallbackSkinName,
      skinDir: path.join(osuSkinsDir, fallbackSkinName),
      hash8: null,
      fromCache: true,
      flattenedSingleRoot: false
    };
  }

  const trimmed = skinPathOrName.trim();
  const lowerTrimmed = trimmed.toLowerCase();

  if (lowerTrimmed.endsWith(".osk") || lowerTrimmed.endsWith(".zip")) {
    return unpackOskSkin(trimmed, osuSkinsDir);
  }

  if (await isDirectory(trimmed)) {
    const parentDir = path.dirname(path.resolve(trimmed));
    const resolvedOsuskins = path.resolve(osuSkinsDir);
    if (parentDir === resolvedOsuskins) {
      return {
        skinName: path.basename(trimmed),
        skinDir: path.resolve(trimmed),
        hash8: null,
        fromCache: true,
        flattenedSingleRoot: false
      };
    }
    return {
      skinName: path.basename(trimmed),
      skinDir: path.resolve(trimmed),
      hash8: null,
      fromCache: true,
      flattenedSingleRoot: false
    };
  }

  const candidateDir = path.join(osuSkinsDir, trimmed);
  if (await isDirectory(candidateDir)) {
    return {
      skinName: trimmed,
      skinDir: candidateDir,
      hash8: null,
      fromCache: true,
      flattenedSingleRoot: false
    };
  }

  if (await isFile(trimmed) && (lowerTrimmed.endsWith(".osk") || lowerTrimmed.endsWith(".zip"))) {
    return unpackOskSkin(trimmed, osuSkinsDir);
  }

  return {
    skinName: trimmed,
    skinDir: candidateDir,
    hash8: null,
    fromCache: true,
    flattenedSingleRoot: false
  };
}
