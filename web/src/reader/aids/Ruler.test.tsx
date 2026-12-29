import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { aids } from "./prefs";
import { Ruler, rulerKey, samePage, type RulerPage } from "./Ruler";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let place: HTMLElement;
const show = (page: RulerPage | null) => act(() => root.render(<Ruler page={page} />));

beforeEach(() => {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(800);
  aids.set((now) => ({ ...now, ruler: true, rulerHeight: 100 }));
  place = document.body.appendChild(document.createElement("div"));
  root = createRoot(place);
});
afterEach(() => {
  act(() => root.unmount());
  place.remove();
  vi.restoreAllMocks();
  aids.set((now) => ({ ...now, ruler: false }));
});

const down = () => act(() => void rulerKey(new KeyboardEvent("keydown", { key: "ArrowDown" })));
const top = () => parseFloat(place.querySelector<HTMLElement>("[role=slider]")!.style.top) - 50;

test("the ruler stays where it was put while the book settles, and starts again on the next page", () => {
  show(null);
  down();
  expect(top()).toBe(80);
  show({ href: "a", from: 1000, to: 2000 });
  expect(top()).toBe(80);
  show({ href: "a", from: 1090, to: 2080 });
  expect(top()).toBe(80);
  show({ href: "a", from: 2080, to: 3000 });
  expect(top()).toBe(0);
});

test("pages are told apart by number, chapter and words", () => {
  expect(samePage("3", "3")).toBe(true);
  expect(samePage("3", "4")).toBe(false);
  expect(samePage({ href: "a", from: 0, to: 9 }, { href: "b", from: 0, to: 9 })).toBe(false);
});
