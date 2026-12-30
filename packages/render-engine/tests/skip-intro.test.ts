import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { firstHitObjectMs, introSkipsForBothPlayers } from "../src/skip-intro.js";

const osu = (time: number) =>
  `osu file format v14\r\n\r\n[TimingPoints]\r\n0,500,4,2,0,50,1,0\r\n\r\n[HitObjects]\r\n100,192,${time},1,0,0:0:0:0:\r\n150,192,${time + 500},1,0,0:0:0:0:\r\n`;

describe("1v1 intro skip", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "skip-intro-"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("reads the first note, not a timing point", () => {
    expect(firstHitObjectMs(osu(20000))).toBe(20000);
    expect(firstHitObjectMs("[HitObjects]\n")).toBeNull();
  });

  it("is allowed only when every approach rate would skip", async () => {
    const file = path.join(dir, "map.osu");
    await writeFile(file, osu(20000));
    expect(await introSkipsForBothPlayers(file)).toBe(true);
    // danser skips this one with HR but not with EZ
    await writeFile(file, osu(1300));
    expect(await introSkipsForBothPlayers(file)).toBe(false);
    expect(await introSkipsForBothPlayers(path.join(dir, "missing.osu"))).toBe(false);
    expect(await introSkipsForBothPlayers(null)).toBe(false);
  });
});
