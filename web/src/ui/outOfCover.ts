import { flushSync } from "react-dom";

// A book's page grows out of the cover that was tapped, and shrinks back into it.

const NAME = "book-cover";
let tapped: HTMLElement | null = null;
if (typeof document !== "undefined") {
  // The same book may be on the screen twice.
  document.addEventListener("click", (event) => (tapped = event.target instanceof Element ? event.target.closest("button")?.querySelector<HTMLElement>("[data-cover]") ?? null : null), true);
}

const inSight = (cover: HTMLElement) => {
  const box = cover.getBoundingClientRect();
  return box.width > 0 && box.bottom > 0 && box.top < window.innerHeight && box.right > 0 && box.left < window.innerWidth;
};

function coverOf(workId: string, onPage: boolean, last: HTMLElement | null): HTMLElement | null {
  const all = [...document.querySelectorAll<HTMLElement>("[data-cover]")].filter((each) => each.dataset.cover === workId && Boolean(each.closest(".sheet")) === onPage);
  return (last && all.includes(last) && inSight(last) ? last : all.find(inSight)) ?? null;
}

let openedFrom: HTMLElement | null = null;

/** Runs `change`, which opens a book's page or puts it away, as one movement of its cover. */
export function outOfCover(workId: string, opening: boolean, change: () => void) {
  if (opening) openedFrom = tapped?.dataset.cover === workId ? tapped : null;
  const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const before = coverOf(workId, !opening, openedFrom);
  if (calm || !before || document.hidden || !document.startViewTransition) return change();
  before.style.viewTransitionName = NAME;
  let after: HTMLElement | null = null;
  const moving = document.startViewTransition(() => {
    before.style.viewTransitionName = "";
    flushSync(change);
    after = coverOf(workId, opening, openedFrom);
    if (!after) return;
    after.style.viewTransitionName = NAME;
    // The cover brings the page in: it does not rise as well.
    for (const each of document.querySelectorAll<HTMLElement>(".scrim, .sheet")) each.style.animation = "none";
  });
  // One that is overtaken by the next is no trouble: the page has changed all the same.
  moving.ready.catch(() => {});
  void moving.finished.catch(() => {}).then(() => {
    if (after) after.style.viewTransitionName = "";
  });
}
