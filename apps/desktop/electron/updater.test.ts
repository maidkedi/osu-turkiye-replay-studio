import { describe, expect, it } from "vitest";
import { compareSemver } from "./updater.js";

describe("compareSemver", () => {
  it("compares major, minor, and patch numbers cleanly with optional v prefix", () => {
    expect(compareSemver("v1.3.0", "1.2.0")).toBeGreaterThan(0);
    expect(compareSemver("1.2.10", "1.2.2")).toBeGreaterThan(0);
    expect(compareSemver("v1.2.0", "1.2.0")).toBe(0);
    expect(compareSemver("1.1.9", "1.2.0")).toBeLessThan(0);
    expect(compareSemver("2.0.0", "1.99.99")).toBeGreaterThan(0);
  });
});
