import { expect, it } from "vitest";
import { inkOf, samplePages, trimFor, usualOf, WHOLE, type Trim } from "./trim";

const odd: Trim = { left: 0.2, top: 0.1, right: 0.85, bottom: 0.9 };
const even: Trim = { left: 0.15, top: 0.1, right: 0.8, bottom: 0.9 };

function picture(box: Trim | null, paper = 250) {
  const dots = new Uint8ClampedArray(100 * 140 * 4).fill(paper);
  const dot = (x: number, y: number) => dots.fill(20, (y * 100 + x) * 4, (y * 100 + x) * 4 + 3);
  dot(5, 5);
  if (box) for (let y = box.top * 140; y < box.bottom * 140; y += 1) for (let x = box.left * 100; x < box.right * 100; x += 1) dot(Math.floor(x), Math.floor(y));
  return dots;
}

it("finds the printing on a page, and not a speck of dust", () => {
  const found = inkOf(picture({ left: 0.2, top: 0.1, right: 0.8, bottom: 0.9 }), 100, 140)!;
  expect(found.left).toBeCloseTo(0.2, 1);
  expect(found.right).toBeCloseTo(0.8, 1);
  expect(found.top).toBeCloseTo(0.1, 1);
  expect(found.bottom).toBeCloseTo(0.9, 1);
  expect(inkOf(picture(null, 230), 100, 140)).toBeNull();
});

it("trims pages alike and cuts nothing off", () => {
  const inks = new Map<number, Trim | null>(Array.from({ length: 40 }, (_, index) => [index + 1, index % 2 === 0 ? odd : even]));
  inks.set(1, WHOLE);
  inks.set(12, null);
  const usual = usualOf(inks);
  const [right, left] = [trimFor(3, usual, odd), trimFor(4, usual, even)];
  expect(right.left).toBeCloseTo(0.175);
  expect(right.right).toBeCloseTo(0.875);
  expect(right.right - right.left).toBeCloseTo(left.right - left.left);
  // Not measured yet: like the others. Measured and wider: all of it. Cover and empty pages: whole.
  expect(trimFor(5, usual, undefined)).toEqual(right);
  expect(trimFor(5, usual, { left: 0.05, top: 0.3, right: 0.95, bottom: 0.5 })).toMatchObject({ left: 0.025000000000000001, right: 0.975 });
  expect(trimFor(1, usual, WHOLE)).toEqual(WHOLE);
  expect(trimFor(12, usual, null)).toEqual(WHOLE);
});

it("leaves a PDF alone when little is known, or there is nothing to take off", () => {
  expect(usualOf(new Map([[1, odd], [2, even]]))).toBeNull();
  expect(trimFor(1, null, odd)).toEqual(WHOLE);
  const full = usualOf(new Map(Array.from({ length: 10 }, (_, index) => [index + 1, WHOLE])));
  expect(trimFor(3, full, WHOLE)).toEqual(WHOLE);
});

it("looks at pages all through a long book", () => {
  expect(samplePages(3)).toEqual([1, 2, 3]);
  const pages = samplePages(300);
  expect(pages).toHaveLength(20);
  expect(new Set(pages).size).toBe(20);
  expect(Math.max(...pages)).toBeLessThanOrEqual(300);
});
