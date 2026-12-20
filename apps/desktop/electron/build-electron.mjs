import path from "node:path";
import { fileURLToPath } from "node:url";
import { copyFile, mkdir } from "node:fs/promises";
import { build } from "esbuild";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(desktopRoot, "..", "..");
const outDir = path.join(desktopRoot, "dist-electron");
const wasmSource = path.join(
  repoRoot,
  "packages",
  "osu-data",
  "vendor",
  "rosu-pp-202607",
  "rosu_pp_202607.wasm"
);
const wasmDestDir = path.join(outDir, "vendor", "rosu-pp-202607");

await mkdir(outDir, { recursive: true });
await mkdir(wasmDestDir, { recursive: true });

// Bundle @osu-render/* TypeScript workspace packages into pure JS while keeping
// electron and third-party/native npm packages external for Node runtime resolution.
const externalizeThirdParty = {
  name: "externalize-third-party",
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^[^./\\]/ }, (args) => {
      if (args.path.startsWith("@osu-render/")) {
        return null;
      }
      if (path.isAbsolute(args.path)) {
        return null;
      }
      return { path: args.path, external: true };
    });
  }
};

await Promise.all([
  build({
    entryPoints: [path.join(__dirname, "main.ts")],
    outfile: path.join(outDir, "main.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    plugins: [externalizeThirdParty],
    sourcemap: true
  }),
  build({
    entryPoints: [path.join(__dirname, "preload.ts")],
    outfile: path.join(outDir, "preload.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron"],
    sourcemap: true
  })
]);

await copyFile(wasmSource, path.join(wasmDestDir, "rosu_pp_202607.wasm"));

console.log("[build-electron] Built dist-electron/main.mjs, dist-electron/preload.cjs, and copied rosu_pp_202607.wasm");
