import { expect, it } from "vitest";
import { findAll, pattern } from "../epub/search";
import { scannedPage } from "./scan";
import { matchRects } from "./search";

it("finds words read off a picture where they are on the page", () => {
  const page = scannedPage([
    ["The lighthouse keeper", 0.1, 0.2, 0.42, 0.03],
    ["climbed the stairs", 0.1, 0.24, 0.36, 0.03],
  ]);
  expect(page.text.text).toBe("The lighthouse keeper\nclimbed the stairs\n");
  const [match] = findAll(page.text.text, pattern("keeper climbed")!, 5);
  const boxes = matchRects(page.text, match!.index, match!.length, page.toPage);
  expect(boxes).toHaveLength(2);
  expect(boxes[0]![0]).toBeCloseTo(0.1 + (0.42 * 15) / 21, 3);
  expect(boxes[0]![1]).toBeCloseTo(0.2, 3);
  expect(boxes[0]![3]).toBeCloseTo(0.03, 3);
  expect(boxes[1]![0]).toBeCloseTo(0.1, 3);
});
