import { expect, test } from "vitest";
import { coverFit } from "./coverfit";

test("covers near the frame's shape fill it", () => {
  expect(coverFit(600, 900)).toBe("fill");
  expect(coverFit(590, 1000)).toBe("fill");
  expect(coverFit(3, 4)).toBe("fill");
});

test("a very tall, square or wide cover is shown whole", () => {
  expect(coverFit(1736, 2992)).toBe("whole");
  expect(coverFit(500, 1000)).toBe("whole");
  expect(coverFit(1000, 1000)).toBe("whole");
  expect(coverFit(1600, 900)).toBe("whole");
});

test("a picture with no size is left to fill", () => {
  expect(coverFit(0, 0)).toBe("fill");
});
