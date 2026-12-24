import { readerPrefs } from "./prefs";

// How a page arrives when it is turned to, and swiping up to turn.

const calm = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
export const glides = () => readerPrefs.get().glide && !calm();

const EASE = "cubic-bezier(0.22, 0.7, 0.2, 1)";
const running = new WeakMap<Element, Animation>();

/** Where a new page starts from: the side it is on, in pixels across and down. */
export function startOf(way: 1 | -1, down: boolean, rightToLeft = false): [number, number] {
  const far = 64;
  return down ? [0, way * far] : [way * (rightToLeft ? -far : far), 0];
}

/** Brings a page just turned to softly into place. `translate` leaves the element's own transform alone. */
export function glideIn(element: HTMLElement | null, way: 1 | -1, down: boolean, rightToLeft = false) {
  if (!element?.animate || !glides()) return;
  running.get(element)?.cancel();
  const [x, y] = startOf(way, down, rightToLeft);
  running.set(
    element,
    element.animate([{ translate: `${x}px ${y}px`, opacity: 0.1 }, { opacity: 1, offset: 0.6 }, { translate: "0px 0px", opacity: 1 }], { duration: 420, easing: EASE }),
  );
}

/** Lets go of a page that was dragged but not turned. */
export function settleBack(element: HTMLElement) {
  const from = element.style.translate;
  element.style.translate = "";
  if (from && element.animate && glides()) element.animate([{ translate: from }, { translate: "0px 0px" }], { duration: 300, easing: EASE });
}

/** The way a finished drag turns the pages, or 0 if it was too short, too slow or too slanted. */
export function swipeWay(across: number, down: number, took: number, turnsDown: boolean): 1 | -1 | 0 {
  const along = turnsDown ? down : across;
  const aside = turnsDown ? across : down;
  if (Math.abs(along) < 45 || Math.abs(along) < Math.abs(aside) * 1.4 || took > 900) return 0;
  return along < 0 ? 1 : -1;
}

/**
 * Turns the pages of a chapter with swipes up and down, where that is chosen.
 * Readium follows every finger sideways, so it is not told of a finger that goes up or down.
 */
export function swipesDown(frame: Window, turn: (way: 1 | -1) => void) {
  let from: { x: number; y: number; at: number; mine: boolean | null } | null = null;
  const chosen = () => readerPrefs.get().turnsDown && !readerPrefs.get().scroll;
  const start = (event: TouchEvent) => {
    const finger = event.touches[0];
    from = chosen() && event.touches.length === 1 && finger ? { x: finger.clientX, y: finger.clientY, at: Date.now(), mine: null } : null;
  };
  const move = (event: TouchEvent) => {
    const finger = event.touches[0];
    if (!from || !finger) return;
    const across = Math.abs(finger.clientX - from.x);
    const down = Math.abs(finger.clientY - from.y);
    if (from.mine === null) {
      if (Math.max(across, down) >= 6) from.mine = down > across && frame.getSelection()?.isCollapsed !== false;
      // Not yet clear which way it goes, and Readium moves the page at the first touch of it.
      else return event.stopImmediatePropagation();
    }
    if (!from.mine) return;
    event.stopImmediatePropagation();
    if (event.cancelable) event.preventDefault();
  };
  const end = (event: TouchEvent) => {
    const was = from;
    const finger = event.changedTouches[0];
    from = null;
    if (!was?.mine || !finger) return;
    const way = swipeWay(finger.clientX - was.x, finger.clientY - was.y, Date.now() - was.at, true);
    if (way) turn(way);
  };
  frame.addEventListener("touchstart", start, { capture: true, passive: true });
  frame.addEventListener("touchmove", move, { capture: true, passive: false });
  frame.addEventListener("touchend", end, { capture: true, passive: true });
  frame.addEventListener("touchcancel", () => (from = null), { capture: true, passive: true });
}
