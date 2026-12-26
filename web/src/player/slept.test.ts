import { expect, it } from "vitest";
import { waysBack, worthOffering } from "./slept";

it("offers a way back the morning after a sleep timer", () => {
  const now = 1_800_000_000_000;
  const mark = { editionId: "a", from: 1_000_000, to: 2_800_000, at: now - 8 * 3_600_000 };
  expect(worthOffering(mark, "a", 2_800_000, now)).toBe(true);
  expect(waysBack(mark).map((way) => way.positionMs)).toEqual([2_500_000, 2_200_000, 1_600_000, 1_000_000]);
  expect(worthOffering(mark, "b", 2_800_000, now)).toBe(false);
  expect(worthOffering(mark, "a", 3_500_000, now)).toBe(false);
  expect(worthOffering(mark, "a", 2_800_000, mark.at + 60_000)).toBe(false);
  expect(worthOffering(mark, "a", 2_800_000, mark.at + 5 * 86_400_000)).toBe(false);
  expect(worthOffering(null, "a", 0, now)).toBe(false);
});
