import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "../../store";
import { aids } from "./prefs";

interface Props {
  /** Changes with the page: the band goes back to the top. */
  page: string;
  /** Moved on past the foot of the page, or back past its top. */
  onPast?: (way: 1 | -1) => void;
}

/**
 * A clear band over the page with the rest dimmed. It is moved by its handle
 * or with the up and down keys, and lets every other touch through.
 */
export function Ruler({ page, onPast }: Props) {
  const { ruler, rulerHeight, rulerDim } = useStore(aids);
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const drag = useRef<{ y: number; top: number } | null>(null);
  /** Turned back a page with the keys: the band is wanted at the foot. */
  const fromBelow = useRef(false);

  const room = useCallback(() => Math.max(0, (box.current?.clientHeight ?? 0) - rulerHeight), [rulerHeight]);
  useEffect(() => {
    setTop(fromBelow.current ? room() : 0);
    fromBelow.current = false;
    // Only a new page moves it.
  }, [page, ruler]);

  const step = useCallback(
    (way: 1 | -1) => {
      const now = top + way * rulerHeight * 0.8;
      if (now > room() + rulerHeight * 0.3 || now < -rulerHeight * 0.3) {
        fromBelow.current = way < 0;
        return onPast?.(way);
      }
      setTop(Math.min(room(), Math.max(0, now)));
    },
    [top, rulerHeight, room, onPast],
  );
  const latest = useRef(step);
  latest.current = step;
  useEffect(() => {
    if (ruler) return listenForRuler((way) => latest.current(way));
  }, [ruler]);

  if (!ruler) return null;
  const shade = { background: `rgb(0 0 0 / ${rulerDim})` };
  return (
    <div className="ruler" ref={box}>
      <div className="ruler-shade" style={{ ...shade, top: 0, height: top }} />
      <div className="ruler-shade" style={{ ...shade, top: top + rulerHeight, bottom: 0 }} />
      <button
        className="ruler-grip"
        role="slider"
        aria-label="Reading ruler"
        aria-orientation="vertical"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={room() > 0 ? Math.round((top / room()) * 100) : 0}
        style={{ top: top + rulerHeight / 2 }}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { y: event.clientY, top };
        }}
        onPointerMove={(event) => {
          if (drag.current) setTop(Math.min(room(), Math.max(0, drag.current.top + event.clientY - drag.current.y)));
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        <i />
      </button>
    </div>
  );
}

// The keys arrive in the book's own frame as well as in the page, so the
// readers hand them on from both.
let listener: ((way: 1 | -1) => void) | null = null;
function listenForRuler(tell: (way: 1 | -1) => void) {
  listener = tell;
  return () => {
    if (listener === tell) listener = null;
  };
}

/** Up and down move the ruler while it is there. Returns whether the key was for it. */
export function rulerKey(event: KeyboardEvent): boolean {
  if (!listener || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return false;
  event.preventDefault();
  listener(event.key === "ArrowDown" ? 1 : -1);
  return true;
}
