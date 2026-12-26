import { expect, it } from "vitest";
import { warmTint, warmthAt } from "./warmth";

it("warms the page slowly of an evening", () => {
  const at = (hour: number, minute = 0) => warmthAt("evenings", new Date(2026, 0, 5, hour, minute));
  expect([at(12), at(19, 59), at(20, 30), at(21), at(2), at(6, 30), at(7)]).toEqual([0, 0, 0.5, 1, 1, 0.5, 0]);
  expect(warmthAt("off", new Date())).toBe(0);
  expect(warmthAt("always", new Date())).toBe(1);
  expect(warmTint(1)).toBe("rgb(255 204 128)");
});
