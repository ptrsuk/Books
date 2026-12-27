import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../../store";
import { useDialogFocus } from "../../ui/dialog";
import { CloseIcon, MinusIcon, PauseIcon, PlayIcon, PlusIcon } from "../../ui/icons";
import { readingActivity } from "../../stats";
import { aids, clamp, SPEEDS } from "./prefs";
import { pivotOf, sentenceBack, sentenceOn, wordAt, wordsOf, type Word } from "./speed";

interface Props {
  /** The chapters, or a PDF's pages, in reading order. */
  hrefs: string[];
  text: (href: string) => string | Promise<string>;
  start: { href: string; offset: number };
  /** What this chapter or page is called. */
  label: (href: string, offset: number) => string;
  /** Put away: the place it had got to. */
  onClose: (place: { href: string; offset: number }) => void;
}

/** The book one word at a time, each in the same place. */
export function SpeedReader({ hrefs, text, start, label, onClose }: Props) {
  const { speed } = useStore(aids);
  const box = useDialogFocus<HTMLDivElement>();
  const [href, setHref] = useState(start.href);
  const [words, setWords] = useState<Word[] | null>(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [done, setDone] = useState(false);
  const alive = useRef(true);

  /** Opens a chapter at a place; one with no words in it is passed over. */
  const load = useCallback(
    async (from: string, at: number | "end") => {
      const way = at === "end" ? -1 : 1;
      for (let number = hrefs.indexOf(from); number >= 0 && number < hrefs.length; number += way) {
        const found = wordsOf(await text(hrefs[number]!));
        if (!alive.current) return false;
        const first = at === "end" ? found.length - 1 : number === hrefs.indexOf(from) ? wordAt(found, at) : 0;
        if (found.length === 0 || first >= found.length) continue;
        setHref(hrefs[number]!);
        setWords(found);
        setIndex(first);
        return true;
      }
      return false;
    },
    [hrefs, text],
  );
  const began = useRef(false);
  useEffect(() => {
    alive.current = true;
    // A chapter list made anew is no reason to begin again.
    if (began.current) return;
    began.current = true;
    void load(start.href, start.offset).then((found) => {
      if (!alive.current) return;
      if (!found) setDone(true);
      // A breath before the first word goes by.
      else window.setTimeout(() => alive.current && setPlaying(true), 700);
    });
    return () => {
      alive.current = false;
    };
    // Where it starts is only where it starts.
  }, [load]);

  const word = words?.[index];
  useEffect(() => {
    if (!playing || !word) return;
    const timer = window.setTimeout(
      () => {
        readingActivity();
        if (index + 1 < words!.length) return setIndex(index + 1);
        setPlaying(false);
        const next = hrefs[hrefs.indexOf(href) + 1];
        const on = next === undefined ? Promise.resolve(false) : load(next, 0);
        // A new chapter begins after a pause.
        void on.then((found) => alive.current && (found ? window.setTimeout(() => alive.current && setPlaying(true), 900) : setDone(true)));
      },
      (60_000 / speed) * word.weight,
    );
    return () => window.clearTimeout(timer);
  }, [playing, word, index, words, speed, href, hrefs, load]);

  const back = () => {
    setDone(false);
    if (!words) return;
    if (index > 0) return setIndex(sentenceBack(words, index));
    const before = hrefs[hrefs.indexOf(href) - 1];
    if (before !== undefined) void load(before, "end");
  };
  const on = () => {
    if (!words) return;
    const next = sentenceOn(words, index);
    if (next < words.length) return setIndex(next);
    const after = hrefs[hrefs.indexOf(href) + 1];
    if (after !== undefined) void load(after, 0);
  };
  const toggle = () => word && !done && setPlaying((now) => !now);
  const change = (way: 1 | -1) => aids.set((all) => ({ ...all, speed: clamp(all.speed + way * SPEEDS.step, SPEEDS) }));
  const close = () => onClose(word ? { href, offset: word.at } : start);

  const keys = useRef<(event: KeyboardEvent) => void>(() => {});
  keys.current = (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const does: Record<string, () => void> = {
      " ": toggle,
      ArrowLeft: back,
      ArrowRight: on,
      ArrowUp: () => change(1),
      ArrowDown: () => change(-1),
      Escape: close,
    };
    const act = does[event.key];
    if (!act || (event.key === " " && (event.target as HTMLElement | null)?.closest?.("button"))) return;
    event.preventDefault();
    event.stopPropagation();
    act();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keys.current(event);
    // Before the reader behind it hears of them.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  useEffect(() => {
    const hidden = () => document.visibilityState !== "visible" && setPlaying(false);
    document.addEventListener("visibilitychange", hidden);
    return () => document.removeEventListener("visibilitychange", hidden);
  }, []);

  /** Paused, the words around this one. */
  const around = useMemo(() => (words && !playing ? { before: words.slice(Math.max(0, index - 14), index), after: words.slice(index + 1, index + 15) } : null), [words, index, playing]);
  const pivot = word ? pivotOf(word.text) : 0;
  const share = words && words.length > 1 ? index / (words.length - 1) : 0;
  return (
    <div className="speed-reader" role="dialog" aria-modal="true" aria-label="Speed reading" ref={box} tabIndex={-1}>
      <header>
        <span>{label(href, word?.at ?? 0)}</span>
        <button className="icon-button" aria-label="Back to the page" onClick={close}>
          <CloseIcon />
        </button>
      </header>
      <button className="speed-word" aria-label={playing ? "Pause" : "Go on"} onClick={toggle}>
        {done ? (
          <span className="speed-end">The end</span>
        ) : word ? (
          <span className="speed-line" data-word={word.text}>
            <span>{word.text.slice(0, pivot)}</span>
            <b>{word.text[pivot]}</b>
            <span>{word.text.slice(pivot + 1)}</span>
          </span>
        ) : (
          <span className="spinner" />
        )}
      </button>
      <p className="speed-around" aria-hidden={playing}>
        {around && word && !done && (
          <>
            {around.before.map((each) => each.text).join(" ")} <b>{word.text}</b> {around.after.map((each) => each.text).join(" ")}
          </>
        )}
      </p>
      <div className="meter">
        <i style={{ width: `${share * 100}%` }} />
      </div>
      <footer>
        <button className="icon-button" aria-label="Sentence before" onClick={back}>
          <span className="chevron back" />
        </button>
        <button className="icon-button speed-play" aria-label={playing ? "Pause" : "Go on"} onClick={toggle}>
          {playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button className="icon-button" aria-label="Next sentence" onClick={on}>
          <span className="chevron" />
        </button>
        <span className="speed-set">
          <button className="icon-button" aria-label="Slower" disabled={speed <= SPEEDS.least} onClick={() => change(-1)}>
            <MinusIcon width={18} height={18} />
          </button>
          <span role="status">
            {speed} <small>words/min</small>
          </span>
          <button className="icon-button" aria-label="Faster" disabled={speed >= SPEEDS.most} onClick={() => change(1)}>
            <PlusIcon width={18} height={18} />
          </button>
        </span>
      </footer>
    </div>
  );
}
