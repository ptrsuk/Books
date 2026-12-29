import { useCallback, useEffect, useRef, useState } from "react";
import { BackIcon, CloseIcon } from "../ui/icons";

/** How long the way back is offered after a jump. */
const OFFERED_MS = 25_000;

/**
 * The place a jump was made from. After several jumps it is still the first
 * one: where they were reading, not the last page they looked at on the way.
 */
export function useWayBack<T>(same: (place: T) => boolean) {
  const [place, setPlace] = useState<T | null>(null);
  const timer = useRef(0);
  const held = useRef<T | null>(null);
  const there = useRef(same);
  there.current = same;
  const forget = useCallback(() => {
    window.clearTimeout(timer.current);
    held.current = null;
    setPlace(null);
  }, []);
  /** Call with where the reader is, before taking them somewhere else. */
  const leaving = useCallback(
    (from: T | null) => {
      if (!from) return;
      if (!held.current || there.current(held.current)) {
        held.current = from;
        setPlace(from);
      }
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(forget, OFFERED_MS);
    },
    [forget],
  );
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return { back: place && !same(place) ? place : null, leaving, forget };
}

/** "Back to page 47", after a jump. */
export function WayBack({ page, raised, colours, onBack, onStay }: { page: number | null; raised: boolean; colours: object; onBack: () => void; onStay: () => void }) {
  return (
    <div className="way-back glass" {...colours} data-raised={raised} role="group" aria-label="After the jump">
      <button onClick={onBack}>
        <BackIcon width={18} height={18} />
        {page === null ? "Back to where you were" : `Back to page ${page}`}
      </button>
      <button className="stay" aria-label="Stay here" title="Stay here" onClick={onStay}>
        <CloseIcon width={16} height={16} />
      </button>
    </div>
  );
}
