import { expect, test, vi } from "vitest";

vi.mock("../session", () => ({ getApi: () => ({}), getSession: () => null }));

test("playing again goes back further the longer the pause was", async () => {
  const { rewindFor } = await import("./playback");
  expect(rewindFor(0)).toBe(0);
  expect(rewindFor(59_000)).toBe(0);
  expect(rewindFor(60_000)).toBe(5_000);
  expect(rewindFor(9 * 60_000)).toBe(5_000);
  expect(rewindFor(10 * 60_000)).toBe(15_000);
  expect(rewindFor(3 * 3_600_000)).toBe(30_000);
  // Another device's clock ahead of this one's: no pause to speak of.
  expect(rewindFor(-5_000)).toBe(0);
});
