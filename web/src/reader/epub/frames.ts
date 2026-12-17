// Readium watches each chapter's size, and measures it when told of a change. Firefox
// also tells of a change in a chapter whose frame has just been hidden or taken off the
// page, where every measurement throws. Such a chapter has no size worth hearing about.
const drawn = (target: Element): boolean => {
  const frame = target.ownerDocument.defaultView?.frameElement;
  if (frame === undefined) return false;
  return frame === null || (frame.isConnected && frame.getClientRects().length > 0);
};
if (typeof ResizeObserver !== "undefined" && !(window as Window & { booksSizes?: boolean }).booksSizes) {
  (window as Window & { booksSizes?: boolean }).booksSizes = true;
  const Watcher = window.ResizeObserver;
  window.ResizeObserver = class extends Watcher {
    constructor(heard: ResizeObserverCallback) {
      super((entries, watcher) => {
        const worth = entries.filter((entry) => drawn(entry.target));
        if (worth.length > 0) heard(worth, watcher);
      });
    }
  };
}

/**
 * Readium keeps each chapter in its own frame and keeps the frame hidden until
 * the chapter is in place. The chapter answers "I am in place" from an animation
 * frame, and Firefox runs animation frames in a hidden frame about once a
 * second, so every change of chapter took seconds there and a move asked for in
 * the meantime was lost. The page that holds the frames is always on show, so
 * its animation frames are used instead.
 *
 * Returns a function that stops watching.
 */
export function steadyFrames(container: HTMLElement): () => void {
  const steady = (frame: HTMLIFrameElement) => {
    try {
      const inside = frame.contentWindow;
      if (!inside || inside === window) return;
      inside.requestAnimationFrame = (callback) => window.requestAnimationFrame(callback);
      inside.cancelAnimationFrame = (handle) => window.cancelAnimationFrame(handle);
      // Firefox answers null when asked for the styles of a frame it is not drawing, and Readium,
      // measuring a chapter it has just hidden, then throws. An empty answer does no harm there.
      const marked = inside as Window & { booksSteady?: boolean };
      if (!marked.booksSteady) {
        marked.booksSteady = true;
        const styles = inside.getComputedStyle.bind(inside);
        const none = document.createElement("div").style;
        inside.getComputedStyle = (element, pseudo) => (styles(element, pseudo) as CSSStyleDeclaration | null) ?? none;
      }
    } catch {
      // A frame that is going away; there is nothing to keep steady.
    }
  };
  const watch = (frame: HTMLIFrameElement) => {
    steady(frame);
    // The chapter arrives in the frame after the frame is put on the page.
    frame.addEventListener("load", () => steady(frame));
  };
  container.querySelectorAll("iframe").forEach(watch);
  const observer = new MutationObserver((changes) => {
    for (const change of changes) {
      change.addedNodes.forEach((node) => {
        if (node instanceof HTMLIFrameElement) watch(node);
      });
    }
  });
  observer.observe(container, { childList: true });
  return () => observer.disconnect();
}

/** Resolves once one of the book's chapter frames is really being shown, or after ten seconds regardless. */
export function pageShown(container: HTMLElement): Promise<void> {
  const started = Date.now();
  return new Promise((resolve) => {
    const look = () => {
      const shown = [...container.querySelectorAll("iframe")].some(
        (frame) => frame.style.visibility !== "hidden" && frame.style.opacity !== "0" && frame.contentDocument?.readyState === "complete",
      );
      if (shown || Date.now() - started > 10_000) resolve();
      else window.setTimeout(look, 50);
    };
    look();
  });
}
