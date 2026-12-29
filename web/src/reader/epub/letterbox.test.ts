import { afterEach, expect, test, vi } from "vitest";
import { letterBox, screensAway } from "./sentence";

const box = (left: number, width: number) => ({ left, right: left + width, width, top: 0, bottom: 20, height: 20 }) as DOMRect;

afterEach(() => {
  document.body.innerHTML = "";
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});

test("a letter after a word broken over two pages stands on the second", () => {
  document.body.innerHTML = "<p>nightingale</p>";
  Range.prototype.getClientRects = vi.fn(() => [box(-60, 8), box(40, 10)] as unknown as DOMRectList);
  Range.prototype.getBoundingClientRect = vi.fn(() => box(-60, 110));
  expect(letterBox(document, 5)).toMatchObject({ left: 40, width: 10 });
  expect(screensAway(letterBox(document, 5)!, 800)).toBe(0);
});

test("a letter that hangs a little over the edge of its page is still on it", () => {
  expect(screensAway(box(-3, 12), 800)).toBe(0);
  expect(screensAway(box(-9, 12), 800)).toBe(-1);
  expect(screensAway(box(805, 12), 800)).toBe(1);
});
