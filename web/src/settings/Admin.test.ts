import { describe, expect, it } from "vitest";
import { summary } from "./Admin";

describe("what a scan did", () => {
  it("names what happened and leaves out zeroes and timings", () => {
    expect(summary({ found: 4, added: 1, unchanged: 3, removed: 0, duration_ms: 812 })).toBe("4 found, 1 added, 3 unchanged");
    expect(summary(null)).toBe("");
  });
});
