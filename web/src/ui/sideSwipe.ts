import { startOf, swipeWay } from "../reader/glide";

// Going from one of the app's screens to the next with a finger, as in the app.

/** Which ways are free at this spot: not where something still moves that way itself, or lies over the screen. */
function free(target: EventTarget | null): (1 | -1)[] {
  if (document.querySelector('[role="dialog"]')) return [];
  let ways: (1 | -1)[] = [1, -1];
  for (let each = target instanceof Element ? target : null; each && each !== document.body; each = each.parentElement) {
    if (each.matches("input, textarea, select, [contenteditable], [role=slider]")) return [];
    const { scrollLeft, scrollWidth, clientWidth } = each;
    if (scrollWidth <= clientWidth + 1 || !/auto|scroll/.test(getComputedStyle(each).overflowX)) continue;
    ways = ways.filter((way) => (way > 0 ? scrollLeft + clientWidth >= scrollWidth - 1 : scrollLeft <= 1));
  }
  return ways;
}

/** Calls `go` with 1 for a swipe to the left, which brings what is on the right, and -1 for one to the right. */
export function sideSwipe(go: (way: 1 | -1) => void): () => void {
  let from: { x: number; y: number; at: number; ways: (1 | -1)[] } | null = null;
  const start = (event: TouchEvent) => {
    const finger = event.touches[0];
    // At the very edge of the screen it is the browser's own way back.
    const inside = event.touches.length === 1 && finger && finger.clientX > 24 && finger.clientX < window.innerWidth - 24;
    from = inside ? { x: finger.clientX, y: finger.clientY, at: Date.now(), ways: free(event.target) } : null;
  };
  const end = (event: TouchEvent) => {
    const was = from;
    const finger = event.changedTouches[0];
    from = null;
    if (!was || !finger || window.getSelection()?.toString()) return;
    const way = swipeWay(finger.clientX - was.x, finger.clientY - was.y, Date.now() - was.at, false);
    if (way && was.ways.includes(way)) go(way);
  };
  const drop = () => (from = null);
  document.addEventListener("touchstart", start, { passive: true });
  document.addEventListener("touchend", end, { passive: true });
  document.addEventListener("touchcancel", drop, { passive: true });
  return () => {
    document.removeEventListener("touchstart", start);
    document.removeEventListener("touchend", end);
    document.removeEventListener("touchcancel", drop);
  };
}

/** Brings what the screen gone to holds in from its own side. Its name stays where the last one's was. */
export function comeIn(way: 1 | -1) {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const [x] = startOf(way, false);
  for (const part of document.querySelectorAll("main > :not(h1)")) {
    part.animate?.([{ translate: `${x}px 0`, opacity: 0.1 }, { translate: "0 0", opacity: 1 }], { duration: 320, easing: "cubic-bezier(0.22, 0.7, 0.2, 1)" });
  }
}
