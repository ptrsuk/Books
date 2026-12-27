import { useEffect, useRef, useState } from "react";
import { useStore } from "../../store";
import { CloseIcon, MinusIcon, PauseIcon, PlayIcon, PlusIcon } from "../../ui/icons";
import { aids, clamp, PACES, timeAt } from "./prefs";

interface Props {
  /** Changes when another page is on show. */
  page: string;
  /** Characters on it; null while that is not known. */
  chars: number | null;
  /** A long scroll instead of pages: scrolls it by so much, and says whether there was more. */
  scroll: ((pixels: number) => boolean) | null;
  /** How much of the scroll is on the screen at once, in pixels. */
  view: () => number;
  /** Goes on to the next page or chapter; false at the end of the book. */
  onNext: () => boolean;
  /** Something is open over the page: wait. */
  waiting: boolean;
  onClose: () => void;
}

/** Turns the pages by itself, or scrolls slowly, at a pace the reader sets. */
export function HandsFree({ page, chars, scroll, view, onNext, waiting, onClose }: Props) {
  const { pace } = useStore(aids);
  const [playing, setPlaying] = useState(true);
  const [through, setThrough] = useState(0);
  const now = useRef({ pace, chars, scroll, view, onNext, waiting });
  now.current = { pace, chars, scroll, view, onNext, waiting };
  const part = useRef(0);
  useEffect(() => {
    part.current = 0;
    setThrough(0);
  }, [page]);

  // The screen must not go dark meanwhile, where the browser lets a page ask for that.
  useEffect(() => {
    if (!playing) return;
    let lock: { release: () => Promise<void> } | null = null;
    let over = false;
    const ask = () => {
      if (document.visibilityState !== "visible") return;
      const wake = (navigator as { wakeLock?: { request: (kind: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock;
      wake?.request("screen").then(
        (got) => (over ? void got.release() : (lock = got)),
        () => {},
      );
    };
    ask();
    document.addEventListener("visibilitychange", ask);
    return () => {
      over = true;
      document.removeEventListener("visibilitychange", ask);
      void lock?.release().catch(() => {});
    };
  }, [playing]);

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let owed = 0;
    let rested = 0;
    let frame = 0;
    const step = (at: number) => {
      frame = requestAnimationFrame(step);
      // Out of sight, or held up: that time does not count.
      const passed = Math.min(100, Math.max(0, at - last));
      last = at;
      const { pace, chars, scroll, view, onNext, waiting } = now.current;
      if (waiting || chars === null) return;
      const whole = timeAt(chars, pace);
      if (scroll) {
        if (rested > 0) {
          rested -= passed;
          if (rested <= 0 && !onNext()) setPlaying(false);
          return;
        }
        owed += (view() * passed) / whole;
        const pixels = Math.floor(owed);
        if (pixels < 1) return;
        owed -= pixels;
        // At the foot of a chapter there is still a screenful to read.
        if (!scroll(pixels)) rested = whole * 0.8;
        return;
      }
      part.current += passed / whole;
      if (part.current >= 1) {
        part.current = 0;
        if (!onNext()) setPlaying(false);
      }
      // Drawn a few times a second, not with every frame.
      setThrough(Math.round(part.current * 200) / 200);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const change = (way: 1 | -1) => aids.set((all) => ({ ...all, pace: clamp(all.pace + way * PACES.step, PACES) }));
  return (
    <div className="voice-bar hands-free glass" role="region" aria-label="Hands-free reading">
      <button className="icon-button voice-play" aria-label={playing ? "Pause" : "Go on"} onClick={() => setPlaying((on) => !on)}>
        {playing ? <PauseIcon /> : <PlayIcon />}
      </button>
      <button className="icon-button" aria-label="Slower" disabled={pace <= PACES.least} onClick={() => change(-1)}>
        <MinusIcon width={18} height={18} />
      </button>
      <span className="voice-time" role="status">
        {pace} <small>words/min</small>
      </span>
      <button className="icon-button" aria-label="Faster" disabled={pace >= PACES.most} onClick={() => change(1)}>
        <PlusIcon width={18} height={18} />
      </button>
      <button className="icon-button" aria-label="Stop hands-free reading" onClick={onClose}>
        <CloseIcon width={18} height={18} />
      </button>
      {!scroll && <i className="hands-free-through" style={{ width: `${through * 100}%` }} />}
    </div>
  );
}
