import { readFile } from "node:fs/promises";
import path from "node:path";
import { VERSUS_SHARED_SETTINGS } from "@osu-render/contracts";
import { expect, it } from "vitest";
import { pickSharedSettings } from "../src/versus-pipeline.js";

it("takes every timing setting that both 1v1 recordings must share, and nothing else", async () => {
  const file = path.resolve(import.meta.dirname, "../../../config/Render.json");
  const config = JSON.parse(await readFile(file, "utf-8")) as Record<string, Record<string, unknown>>;
  config.Playfield!.LeadInHold = 7;
  const shared = pickSharedSettings(config);
  expect(shared.Playfield).toMatchObject({ LeadInHold: 7 });
  const keys = Object.entries(shared).flatMap(([section, values]) => Object.keys(values).map((k) => [section, k]));
  expect(keys).toHaveLength(VERSUS_SHARED_SETTINGS.length);
  expect(keys).toEqual(expect.arrayContaining(VERSUS_SHARED_SETTINGS.map((s) => [...s])));
});
