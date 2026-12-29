import {
  DecorationStyleType,
  EpubNavigator,
  EpubPreferences,
  type Decoration,
  type DecorationObserver,
  type EpubNavigatorListeners,
} from "@readium/navigator";
import { Locator } from "@readium/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Here } from "../../ai/Companion";
import { useCompanion } from "../../ai/useCompanion";
import type { Annotation, Edition, LocatorJson, ProgressRow, Work } from "../../api/types";
import { getSync, useAnnotations } from "../../sync";
import { OfferGate, offerDetail } from "../../sync/offers";
import { heardBetween, type Handover, type Sentence } from "../../align";
import { audioPlace, bookPlace, switchToListening, usePair, type ReadingPlace } from "../../align/switching";
import { listenFrom, pause, playingNow } from "../../player/playback";
import { formatClock } from "../../library/data";
import { navigate } from "../../router";
import { BookmarkIcon, CloseIcon, PlayIcon } from "../../ui/icons";
import { showToast } from "../../ui/toasts";
import {
  changeAnnotation,
  createAnnotation,
  deleteAnnotation,
  quoteOf,
  quoteFromRange,
  quoteLocator,
  wash,
  type Color,
} from "../annotations";
import { keepAbout, keepBeside, useAboutBeside, useBeside } from "../beside";
import { type ContentsProps, Contents, ContentsBeside, Corner, Footnote, MarkBar, NoteEditor, ReaderTop, themeProps, WarmPage } from "../Chrome";
import { Line, PageTexture, type LineTexts } from "../PageLook";
import { useWayBack, WayBack } from "../WayBack";
import { isNoteMark } from "../footnote";
import { ModeSwitch } from "../ModeSwitch";
import { VoiceBar } from "../VoiceBar";
import { AloudBar } from "../aloud/AloudBar";
import { canSpeak, Speaker } from "../aloud/speaker";
import { QuoteCard } from "../../notes/QuoteCard";
import type { Quote } from "../../notes/cardPicture";
import { loadPace, readPage, savePace, timeFor, timeLeft } from "../pace";
import { keepLeft } from "../left";
import { markPassage } from "../wash";
import { fontsComing, fontStyle, installFontsInFrame } from "../fonts";
import { markHeadings } from "../headings";
import { tidyHeadings } from "../pagebreaks";
import { pageRead, readingActivity } from "../../stats";
import { closeHelp, helpKey } from "../../ui/shortcuts";
import { HandsFree } from "../aids/HandsFree";
import { aids } from "../aids/prefs";
import { Ruler, rulerKey } from "../aids/Ruler";
import { SpeedReader } from "../aids/SpeedReader";
import { useBookColours } from "../../library/bookColours";
import { useBookPart } from "../../look";
import { styleTitles, titleStyle, TITLE_FONT, type TitleLook } from "../titles";
import { readerPrefs, resolveTheme, toReadium, useReaderPrefs } from "../prefs";
import { glideIn, swipesDown } from "../glide";
import { useStore } from "../../store";
import { markNames, nameAt, type NameMark } from "../names";
import { SettingsPanel } from "../SettingsPanel";
import { useDark } from "../useSystemDark";
import type { OpenBook } from "./book";
import { splitFragment } from "./paths";
import { SearchPanel, type Search, type SearchState } from "./SearchPanel";
import { directionOf, stripStep } from "./direction";
import { lastCaretOnScreen } from "./caret";
import { pageShown, steadyFrames } from "./frames";
import { pageAt, pageMap, placeOfPage, screenOf, type PageMap } from "./pages";
import { fractionFor, progressionFor } from "./place";
import { pagesAway } from "./reveal";
import { closeEmptyEnds, cutTallBoxes, fitWide } from "../pagefit";
import { searchBook, type Hit } from "./search";
import { letterBox, offsetRange, screensAway, screenSpan, screenStart, wordRange, wordsAt, type Flow } from "./sentence";

interface Props {
  work: Work;
  edition: Edition;
  book: OpenBook;
  start: ProgressRow | undefined;
  /** A place carried over from the audiobook, to open at exactly (see place.ts). */
  startAt?: Handover;
  /** Where they had read to, when `start` is somewhere a search found. */
  cameFrom?: ProgressRow;
}

/** What the screen is showing: a stretch of one chapter's text. */
interface Shown {
  href: string;
  from: number;
  to: number;
  /** Which screenful of the chapter this is, from 0, and how many there are. */
  screen: { index: number; count: number };
}

/** Where to open: the saved locator if this book has that chapter, else the saved percentage. */
function startLocator(book: OpenBook, row: ProgressRow | undefined): Locator | undefined {
  if (!row || row.finished) return undefined;
  const saved = Locator.deserialize(row.locator);
  if (saved && book.publication.readingOrder.findWithHref(splitFragment(saved.href)[0])) return saved;
  if (row.percent > 0 && book.positions.length > 0) {
    return book.positions[Math.min(book.positions.length - 1, Math.floor(row.percent * book.positions.length))];
  }
  return undefined;
}

interface Placed {
  json: { href?: string; locations?: Record<string, unknown> };
  percent: number;
  atEnd: boolean;
  /** When the move was made (`performance.now()`), and the first words saved with it. */
  when: number;
  offset?: number;
}
/** How long after a move its page can take to be laid out and measured. */
const SETTLES_MS = 2500;

/** Characters: a small page, for a place whose page is not on the screen yet. */
const ABOUT_A_PAGE = 800;

/** The words the book opens at, when they are known to the letter. */
function firstWords(start: Props["start"], startAt: Props["startAt"]): { href: string; offset: number } | null {
  if (startAt) return startAt.href && startAt.offset !== undefined ? { href: startAt.href, offset: startAt.offset } : null;
  if (!start || start.finished) return null;
  // Left on another device, or at another size of text: the page with the same first words.
  const left = start.locator as { href?: string; locations?: { textOffset?: number } };
  return left.href && typeof left.locations?.textOffset === "number" ? { href: left.href, offset: left.locations.textOffset } : null;
}

export function EpubReader({ work, edition, book, start, startAt, cameFrom }: Props) {
  const prefs = useReaderPrefs();
  const theme = resolveTheme(prefs, useDark());
  const stage = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const navigator = useRef<EpubNavigator | null>(null);
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [locator, setLocator] = useState<Locator | undefined>(() => startLocator(book, start));
  const [chrome, setChrome] = useState(true);
  const [panel, setPanel] = useState<"contents" | "settings" | "search" | null>(null);
  const [search, setSearch] = useState<SearchState>({ query: "", hits: [] });
  const searchIn = useCallback<Search>((query, signal, onHits) => searchBook(book, query, signal, onHits), [book]);
  /** The search result being shown on the page. */
  const [shownHit, setShownHit] = useState<Hit | null>(() => {
    if (!startAt?.found || !startAt.href) return null;
    const { before, match, after } = startAt.found;
    const locator = { href: startAt.href, type: "application/xhtml+xml", locations: { progression: startAt.progression ?? 0 }, text: { before: before.slice(-48), highlight: match, after: after.slice(0, 48) } };
    return { locator, chapter: "", before, match, after };
  });
  /** The footnote being shown over the page, and the way to where it is printed. */
  const [card, setCard] = useState<Quote | null>(null);
  const [footnote, setFootnote] = useState<{ text: string; go: () => void } | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  /** The contents entry on screen, as Readium reports it. */
  const [section, setSection] = useState<string | null>(null);
  /** True while moving to a position that came from another device. */
  const adopting = useRef(false);
  const placed = useRef<Placed | null>(null);
  const annotations = useAnnotations(edition.id);
  /** The windows of the chapters on screen, to read what is selected in them. */
  const frames = useRef(new Set<Window>());
  const direction = useMemo(
    () => directionOf(book.publication.metadata.languages, book.publication.metadata.readingProgression),
    [book],
  );
  /** Text selected in the book and not yet highlighted. */
  const [selected, setSelected] = useState<{ locator: LocatorJson; frame: Window } | null>(null);
  /** The highlight that was tapped. */
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeNow = useRef(activeId);
  activeNow.current = activeId;
  const [noteId, setNoteId] = useState<string | null>(null);
  const active = annotations.find((annotation) => annotation.id === activeId);
  const noted = annotations.find((annotation) => annotation.id === noteId);
  /** Reads the selection in a frame again, after it has been stretched (set where the navigator is made). */
  const retake = useRef<(frame: Window, href: string) => void>(() => {});
  /** True while the bar for a selection or a highlight is up. */
  const marking = useRef(false);
  marking.current = selected !== null || active !== undefined;
  const chapterTitleRef = useRef("");
  const total = book.positions.length;
  const fixedLayout = book.publication.metadata.effectiveLayout === "fixed";
  /** This book's audiobook, when the library has it. */
  const pair = usePair(work, edition);
  const [shown, setShown] = useState<Shown | null>(null);
  /** The device's own voice, for a book with no audiobook to play. */
  const language = book.publication.metadata.languages?.[0] ?? "en";
  const silent = pair ? pair.differs === true : !work.editions.some((each) => each.kind === "audio");
  const speaker = useMemo(
    () =>
      silent && !fixedLayout && canSpeak()
        ? new Speaker({ hrefs: book.publication.readingOrder.items.map((link) => link.href.split("#")[0]!), text: book.spoken, language })
        : null,
    [silent, fixedLayout, book, language],
  );
  /** Whether the pages turn with the voice, while the audiobook plays over the book. */
  const [following, setFollowing] = useState(true);
  const followingNow = useRef(following);
  followingNow.current = following;
  const voiceAt = useRef<Sentence | null>(null);
  const lastFollow = useRef(0);
  /** "What did I miss?": the stretch of audio whose words are marked, until it is put away. */
  const [missed, setMissed] = useState(startAt?.missed ?? null);
  const missedText = useMemo(() => (missed && pair?.exact ? heardBetween(pair.exact.map, missed.startMs, missed.endMs) : []), [missed, pair]);
  /** The laid-out length of the chapter on screen and of one page of it (see place.ts). */
  /** The chapter frame that is on show: Readium keeps the neighbouring chapters loaded and hidden in the same place. */
  const frameOnScreen = useCallback((): Window | undefined => {
    const stage = container.current?.getBoundingClientRect();
    return [...frames.current].find((each) => {
      try {
        const box = each.frameElement?.getBoundingClientRect();
        if (each.closed || (each.frameElement as HTMLElement | null)?.style.visibility === "hidden") return false;
        return box && stage && box.width > 0 && box.left < stage.right && box.right > stage.left;
      } catch {
        return false;
      }
    });
  }, []);
  const chapterOnScreen = (): { total: number; view: number; paged: boolean } | null => {
    const frame = frameOnScreen();
    const page = frame?.document.scrollingElement ?? frame?.document.documentElement;
    if (!frame || !page) return null;
    // Vertical lines: one strip that scrolls sideways, never cut into pages.
    if (direction.vertical) return { total: page.scrollWidth, view: frame.innerWidth, paged: false };
    return readiumRef.current.scroll
      ? { total: page.scrollHeight, view: frame.innerHeight, paged: false }
      : { total: page.scrollWidth, view: frame.innerWidth, paged: true };
  };
  const flow: Flow = direction.vertical ? (direction.vertical === "rl" ? "left" : "right") : prefs.scroll && !fixedLayout ? "down" : direction.rightToLeft ? "left" : "right";
  /** The names to underline in this chapter, and what a tap on one does. */
  const namesNow = useRef<NameMark[]>([]);
  const tellNow = useRef((_id: number, _text: string) => {});
  /** Works out which stretch of text is on the screen. */
  const look = useRef(() => {});
  /** Gets to know a chapter that is on show and was never announced (set where the navigator is made). */
  const meetShown = useRef(() => {});
  look.current = () => {
    meetShown.current();
    const nav = navigator.current;
    const frame = frameOnScreen();
    const chapter = chapterOnScreen();
    const at = nav?.currentLocator;
    if (!at || !frame || !chapter || fixedLayout) return;
    const here = missedText.find((passage) => passage.href === splitFragment(at.href)[0]);
    markNames(frame, namesNow.current);
    markPassage(frame, "missed", here ? offsetRange(frame.document, here.from, here.to) : null);
    const span = screenSpan(frame, flow);
    const next: Shown = {
      href: splitFragment(at.href)[0],
      // A page with no text of its own (a picture, say) is where the text would go on.
      from: span?.from ?? screenStart(frame, flow),
      to: span?.to ?? 0,
      screen: screenOf(at.locations.progression ?? 0, chapter.total, chapter.view),
    };
    setShown((before) => (JSON.stringify(before) === JSON.stringify(next) ? before : next));
  };
  const looking = useRef<number[]>([]);
  /** Soon, and once more when a chapter that has only just arrived has settled. */
  const lookSoon = useCallback(() => {
    looking.current.forEach((timer) => window.clearTimeout(timer));
    looking.current = [30, 350].map((wait) => window.setTimeout(() => look.current(), wait));
  }, []);
  useEffect(() => () => looking.current.forEach((timer) => window.clearTimeout(timer)), []);
  useEffect(() => {
    if (missedText.length === 0) for (const each of frames.current) markPassage(each, "missed", null);
    look.current();
  }, [missedText]);
  // The place just saved, saved again with the first words on the page once
  // that has settled: they are the same words on every screen, where a
  // fraction of the chapter's pages is not.
  useEffect(() => {
    const at = placed.current;
    if (!at || !shown || shown.to <= 0 || splitFragment(at.json.href ?? "")[0] !== shown.href) return;
    // Only as part of the move itself. A page measured again later (a window
    // resized, a font arrived) is no move, and saving it as one would beat a
    // real move made on another device since.
    if (at.offset === shown.from || performance.now() - at.when > SETTLES_MS) return;
    at.offset = shown.from;
    getSync().setProgress(edition.id, { ...at.json, locations: { ...at.json.locations, textOffset: shown.from } }, at.percent, at.atEnd);
  }, [shown, edition.id]);

  // How fast this person reads, from the pages they turn one after another.
  const [pace, setPace] = useState(loadPace);
  const pageBefore = useRef<{ shown: Shown; since: number } | null>(null);
  /** The pages turn by themselves: at a pace that was set, not by how fast somebody reads. */
  const byItself = useRef(false);
  const chapterHrefs = useMemo(() => book.publication.readingOrder.items.map((link) => splitFragment(link.href)[0]), [book]);
  useEffect(() => {
    const before = pageBefore.current;
    pageBefore.current = shown && { shown, since: performance.now() };
    if (!shown || !before || voiceAt.current || byItself.current || document.visibilityState !== "visible") return;
    const next =
      shown.href === before.shown.href
        ? Math.abs(shown.from - before.shown.to) <= 40
        : shown.screen.index === 0 && before.shown.screen.index >= before.shown.screen.count - 1;
    if (!next) {
      // The same page measured again as it settled: it has been on show since it came.
      if (shown.href === before.shown.href && Math.abs(shown.from - before.shown.from) <= 40) pageBefore.current!.since = before.since;
      return;
    }
    const chars = before.shown.to - before.shown.from;
    const ms = performance.now() - before.since;
    const now = loadPace();
    const learnt = readPage(now, chars, ms);
    if (learnt === now) return;
    savePace(learnt);
    setPace(learnt);
    pageRead(chars, ms);
  }, [shown]);
  useEffect(() => {
    // Time with the page out of sight is not reading.
    const hidden = () => (pageBefore.current = null);
    document.addEventListener("visibilitychange", hidden);
    return () => document.removeEventListener("visibilitychange", hidden);
  }, []);

  /**
   * The words a move is on its way to. For a moment a chapter shows an earlier
   * page than the one asked for; that is not the place being read. Known from
   * the start, as the buttons can be pressed before the book is laid out.
   */
  const bound = useRef(fixedLayout ? null : firstWords(start, startAt));

  /** The top of the page on screen, as a place in the text. */
  const readingPlace = (): ReadingPlace | null => {
    look.current();
    const here = navigator.current?.currentLocator;
    const going = bound.current;
    const length = going ? book.size(going.href) : 0;
    if (going && length > 0) {
      return { href: going.href, progression: going.offset / length, until: Math.min(1, (going.offset + ABOUT_A_PAGE) / length), percent: here?.locations.totalProgression ?? 0 };
    }
    if (!here) return null;
    const href = splitFragment(here.href)[0];
    const percent = here.locations.totalProgression ?? 0;
    const frame = frameOnScreen();
    const span = frame && screenSpan(frame, flow);
    const size = book.size(href);
    if (span && size > 0) return { href, progression: span.from / size, until: span.to / size, percent };
    const chapter = chapterOnScreen();
    const progression = here.locations.progression ?? 0;
    return { href, progression: chapter ? fractionFor(progression, chapter.total, chapter.view) : progression, percent };
  };
  const listenInstead = () => {
    const place = readingPlace();
    if (!pair || !place) return;
    switchToListening(pair, place);
  };
  /** Plays the audiobook from the top of this page, staying in the book. */
  const readAloud = () => {
    setAid(null);
    if (speaker) {
      if (speaker.state.get().status !== "off") return speaker.toggle();
      const place = readingPlace();
      if (!place) return;
      pause();
      setFollowing(true);
      lastFollow.current = performance.now();
      void speaker.start(place.href, Math.floor(place.progression * book.size(place.href)));
      return setChrome(false);
    }
    if (!pair) return;
    if (playingNow(pair.audioId)) return pause();
    const place = readingPlace();
    const ms = place && audioPlace(pair, place);
    if (typeof ms !== "number") {
      showToast({ title: "No audio for this part", detail: "This part of the book is not in the audiobook." });
      return;
    }
    setFollowing(true);
    // Its first moments belong to this page; do not hunt for the sentence before it.
    lastFollow.current = performance.now();
    void listenFrom(pair.audioId, ms);
    setMissed(null);
    setChrome(false);
  };
  const voiceKey = useRef(() => {});
  voiceKey.current = readAloud;
  const listenKey = useRef(() => {});
  listenKey.current = listenInstead;
  /** Pages that turn by themselves, or the words one at a time. */
  const [aid, setAid] = useState<"hands" | "speed" | null>(null);
  byItself.current = aid === "hands";
  const aidKey = useRef((_aid: "hands" | "speed") => {});
  /** What the B key does now; the keys are set up once, the bookmark changes with the page. */
  const bookmarkKey = useRef((_waits?: number) => {});
  /** The timer of a tap on the page that has not been acted on yet. */
  const pendingTap = useRef(0);

  const readium = useMemo(() => toReadium(prefs, theme), [prefs, theme]);
  const cover = useBookColours(work);
  const inBookColours = useBookPart();
  const titles = useMemo<TitleLook | null>(
    () => (prefs.titles === "earmark" && cover && !fixedLayout && !direction.vertical ? { light: cover.heading, dark: cover.accent } : null),
    [prefs.titles, cover, fixedLayout, direction.vertical],
  );
  const titlesRef = useRef(titles);
  titlesRef.current = titles;
  const readiumRef = useRef(readium);
  readiumRef.current = readium;

  const waitingTurn = useRef<number | undefined>(undefined);
  const settling = useRef<number | undefined>(undefined);
  const shakingUntil = useRef(0);
  /** Counts the reader's own moves. */
  const turnsMade = useRef(0);
  /** Counts every move to a place, so that one still waiting gives way to the next. */
  const moves = useRef(0);
  /** The reader goes somewhere: whatever was still on its way to another place is off. */
  const moved = useRef(() => {
    turnsMade.current += 1;
    moves.current += 1;
    window.clearTimeout(settling.current);
  }).current;
  const turn = useCallback(
    (way: 1 | -1) => {
      moved();
      bound.current = null;
      const nav = navigator.current;
      if (!nav) return;
      readingActivity();
      setChrome(false);
      setFollowing(false);
      if (direction.vertical) {
        // Readium leaves a vertical chapter as one sideways strip and only moves
        // between chapters; a page turn here is a screenful along the strip.
        const frame = frameOnScreen();
        const strip = frame?.document.scrollingElement;
        if (frame && strip) {
          const next = stripStep(Math.abs(strip.scrollLeft), strip.scrollWidth, frame.innerWidth, way > 0);
          if (next !== null) {
            // The strip runs leftwards from zero, so its offsets are negative.
            strip.scrollTo({ left: direction.vertical === "rl" ? -next : next, behavior: "auto" });
            return;
          }
        }
      }
      // Readium drops a turn asked for before the last one has been answered, which a
      // quick second press in a long chapter (or on a slow phone) can be. It waits its turn instead.
      // Only one turn waits at a time, so a key held down does not run on after it is let go.
      const go = (waits: number) => {
        if (navigator.current !== nav) return;
        const busy = (nav as unknown as { _isNavigating?: boolean })._isNavigating === true || performance.now() < shakingUntil.current;
        if (busy && waits > 0) {
          window.clearTimeout(waitingTurn.current);
          waitingTurn.current = window.setTimeout(() => go(waits - 1), 25);
          return;
        }
        // At either end of the book Readium shakes the page for 150 ms and then puts it back
        // where it was, which would undo a turn made meanwhile.
        const answered = (moved: boolean) => {
          if (!moved) shakingUntil.current = performance.now() + 200;
          else if (!direction.vertical && !readiumRef.current.scroll) glideIn(container.current, way, readerPrefs.get().turnsDown, direction.rightToLeft);
        };
        if (way > 0) nav.goForward(false, answered);
        else nav.goBackward(false, answered);
      };
      window.clearTimeout(waitingTurn.current);
      go(40);
    },
    [direction, frameOnScreen],
  );
  /** A turn asked for by side: the left arrow, or a tap on the left edge. */
  const turnToward = useCallback((side: "left" | "right") => turn((side === "left") === direction.rightToLeft ? 1 : -1), [direction, turn]);

  // ------------------------------------------------------------ navigator
  useEffect(() => {
    const element = container.current!;
    let alive = true;
    // Positions reported while the book is still opening are not the user
    // moving, so they are not saved.
    let opened = false;
    let lastSaved = "";

    // M brings the bars up with the keyboard on them, or puts them away.
    const barsKey = () => {
      const bar = document.querySelector<HTMLElement>(".reader-bar.top");
      if (bar?.contains(document.activeElement)) {
        setChrome(false);
        element.querySelector("iframe")?.focus();
        return;
      }
      setChrome(true);
      window.setTimeout(() => document.querySelector<HTMLElement>(".reader-bar.top button")?.focus(), 60);
    };

    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "f" && !fixedLayout) {
        event.preventDefault();
        setPanel("search");
        return;
      }
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape") {
        closeHelp();
        setPanel(null);
        setActiveId(null);
        setNoteId(null);
        return;
      }
      if ((event.target as HTMLElement | null)?.closest?.("input, select, textarea, [role=dialog]")) return;
      // Pressed inside the book's own frame, the key does not reach the window.
      if (event.view !== window && helpKey(event)) return;
      const letter = event.key.toLowerCase();
      if (letter === "c" || letter === "d" || (letter === "/" && !fixedLayout)) {
        event.preventDefault();
        setPanel(letter === "c" ? "contents" : letter === "d" ? "settings" : "search");
      } else if (letter === "b") {
        event.preventDefault();
        bookmarkKey.current();
      } else if (letter === "p") {
        event.preventDefault();
        voiceKey.current();
      } else if (letter === "l") {
        event.preventDefault();
        listenKey.current();
      } else if (letter === "m") {
        event.preventDefault();
        barsKey();
      } else if (letter === "r") {
        event.preventDefault();
        aids.set((all) => ({ ...all, ruler: !all.ruler }));
      } else if (letter === "h" || letter === "s") {
        event.preventDefault();
        aidKey.current(letter === "h" ? "hands" : "speed");
      } else if (rulerKey(event)) {
        // The ruler has moved.
      } else if (event.key === " " && (event.target as HTMLElement | null)?.closest?.("button, a, summary")) {
        // On a button, Space presses that button.
      } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        // Arrows follow the page: in a right-to-left book the next page is on the left.
        event.preventDefault();
        turnToward(event.key === "ArrowLeft" ? "left" : "right");
      } else if (["PageDown", " "].includes(event.key)) {
        event.preventDefault();
        turn(event.key === " " && event.shiftKey ? -1 : 1);
      } else if (event.key === "PageUp") {
        event.preventDefault();
        turn(-1);
      }
    };

    /** The underlined name the finger came down on. */
    let nameMark: { id: number; text: string } | null = null;

    // A tap on a highlight is reported twice: as a plain tap, and a moment
    // later as the highlight being chosen. The plain tap waits that moment,
    // so choosing a highlight near the edge does not also turn the page.
    const pageTap = (event: { x: number; targetFrameSrc: string }): boolean => {
      if (fixedLayout) return false;
      const frame = [...frames.current].find((each) => {
        try {
          return !each.closed && each.location.href === event.targetFrameSrc;
        } catch {
          return false;
        }
      });
      const width = (frame?.innerWidth ?? window.innerWidth) * (frame?.devicePixelRatio ?? window.devicePixelRatio);
      const name = nameMark;
      nameMark = null;
      const across = width > 0 ? event.x / width : 0.5;
      window.clearTimeout(pendingTap.current);
      pendingTap.current = window.setTimeout(() => {
        if (!alive) return;
        setShownHit(null);
        if (marking.current) {
          // With a highlight's bar up, a tap on the page only puts it away.
          setActiveId(null);
        } else if (name) {
          tellNow.current(name.id, name.text);
        } else if (across < 0.25) {
          turnToward("left");
        } else if (across > 0.75) {
          turnToward("right");
        } else {
          setChrome((shown) => !shown);
        }
      }, 60);
      return true;
    };

    /** Makes what is selected in a chapter frame the text the highlight bar acts on. */
    const takeSelection = (frame: Window, href: string) => {
      const range = frame.getSelection()?.rangeCount ? frame.getSelection()!.getRangeAt(0) : null;
      const quote = range && quoteFromRange(range);
      if (!quote) return;
      const link = book.publication.readingOrder.findWithHref(splitFragment(href)[0]);
      setActiveId(null);
      setSelected({
        frame,
        locator: quoteLocator(
          quote,
          {
            href: splitFragment(href)[0],
            type: link?.type ?? "application/xhtml+xml",
            title: chapterTitleRef.current || undefined,
          },
          book.positions.map((position) => ({ href: position.href, locations: position.locations })),
        ),
      });
    };
    retake.current = takeSelection;

    let noteMark = 0;
    let linkMark = 0;
    const met = new WeakSet<Document>();
    const meet = (frame: Window) => {
      for (const other of frames.current) if (other.closed) frames.current.delete(other);
      frames.current.add(frame);
      // The same page can be announced twice; it is to answer a key or a swipe once.
      if (met.has(frame.document)) return;
      met.add(frame.document);
      void installFontsInFrame(frame.document, readiumRef.current.fontFamily, fixedLayout || direction.vertical ? null : TITLE_FONT);
      tidyHeadings(frame.document);
      if (!fixedLayout) {
        markHeadings(frame);
        styleTitles(frame.document, titlesRef.current, readiumRef.current.backgroundColor);
        // Now, and again once Readium has set its columns and the fonts have arrived.
        closeEmptyEnds(frame);
        const fit = () => {
          if (frame.closed) return;
          fitWide(frame);
          cutTallBoxes(frame);
        };
        fit();
        window.setTimeout(fit, 400);
        frame.addEventListener("resize", fit);
      }
      frame.addEventListener("keydown", onKey);
      // Which link a tap is on, and whether it is a footnote's: Readium says only where it leads.
      frame.addEventListener(
        "pointerdown",
        (event) => {
          const link = (event.target as Element | null)?.closest?.("a[href]");
          noteMark = link && isNoteMark(link) ? Date.now() : 0;
          linkMark = link ? Date.now() : 0;
          nameMark = link ? null : nameAt(frame.document, event.clientX, event.clientY);
        },
        true,
      );
      // Followed from the keyboard, a link is clicked without being pointed at.
      frame.addEventListener("click", (event) => event.detail === 0 && (event.target as Element | null)?.closest?.("a[href]") && (linkMark = Date.now()), true);
      if (!direction.vertical && !fixedLayout) swipesDown(frame, turn);
      if (direction.vertical) {
        // A mouse wheel turns up and down; a vertical book runs sideways.
        const towards = direction.vertical === "rl" ? -1 : 1;
        frame.addEventListener(
          "wheel",
          (event) => {
            if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
            event.preventDefault();
            frame.document.scrollingElement?.scrollBy({ left: towards * event.deltaY, behavior: "auto" });
          },
          { passive: false },
        );
      }
      frame.document.addEventListener("selectionchange", () => {
        if (alive && frame.getSelection()?.isCollapsed !== false) {
          setSelected((current) => (current?.frame === frame ? null : current));
        }
      });
    };
    // Readium announces a chapter when its frame first answers. When the look of the text changes
    // while a chapter waits unseen, that answer is lost, and the chapter comes on show unannounced.
    meetShown.current = () => {
      if (!alive || fixedLayout) return;
      for (const each of element.querySelectorAll("iframe")) {
        const inside = each.contentDocument;
        if (each.style.visibility === "hidden" || !each.contentWindow || inside?.readyState !== "complete" || inside.URL === "about:blank") continue;
        if (!met.has(inside)) meet(each.contentWindow);
      }
    };
    const listeners: Partial<EpubNavigatorListeners> = {
      frameLoaded: meet,
      textSelected: (selection) => {
        if (!alive) return;
        const frame = [...frames.current].find((each) => {
          try {
            return !each.closed && each.location.href === selection.targetFrameSrc;
          } catch {
            return false;
          }
        });
        if (frame) takeSelection(frame, selection.locator?.href ?? nav.currentLocator.href);
      },
      positionChanged: (next) => {
        if (!alive) return;
        readingActivity();
        setLocator(next);
        meetShown.current();
        lookSoon();
        // Arriving somewhere another device sent us is not news to send back.
        if (!opened || adopting.current) {
          placed.current = null;
          return;
        }
        const percent = next.locations.totalProgression ?? 0;
        const atEnd = total > 0 && next.locations.position === total && !nav.canGoForward;
        const json = next.serialize();
        const key = JSON.stringify(json.locations);
        if (key === lastSaved) return;
        lastSaved = key;
        getSync().setProgress(edition.id, json, atEnd ? 1 : percent, atEnd);
        placed.current = { json: json as Placed["json"], percent: atEnd ? 1 : percent, atEnd, when: performance.now() };
      },
      // A tap in the middle of the page shows or hides the bars.
      // Readium watches which heading is on screen, which is what tells
      // sections apart when a whole book is a single file.
      timelineItemChanged: (item) => alive && setSection(item?.references[0] ?? null),
      tap: (event) => (readingActivity(), pageTap(event)),
      click: (event) => (readingActivity(), pageTap(event)),
      miscPointer: () => setChrome((shown) => !shown),
      scroll: () => {
        readingActivity();
        setChrome(false);
        if (readiumRef.current.scroll) lookSoon();
      },
      handleLocator: (target) => {
        // Links that leave the book open in a new tab.
        if (/^(https?:|mailto:|tel:)/i.test(target.href)) window.open(target.href, "_blank", "noopener");
        return true;
      },
    };

    if (!fixedLayout && !direction.vertical) {
      book.dress(async () => {
        const titled = titlesRef.current;
        return (await fontStyle(readiumRef.current.fontFamily, titled && TITLE_FONT)) + (titled ? titleStyle() : "");
      });
    }
    const stopSteadying = steadyFrames(element);
    const nav = new EpubNavigator(
      element,
      book.publication,
      listeners as EpubNavigatorListeners,
      book.positions,
      startLocator(book, start),
      { preferences: readiumRef.current, defaults: {} },
    );
    navigator.current = nav;
    const go = nav.go.bind(nav);
    nav.go = (target, animated, done) => {
      const [file, hash] = splitFragment(target.href);
      const id = hash || target.locations?.fragments?.[0];
      const text = id && Date.now() - noteMark < 1500 ? book.note(file, decodeURIComponent(id)) : "";
      noteMark = 0;
      const jump = () => {
        leavingNow.current();
        go(target, animated, done);
      };
      const linked = Date.now() - linkMark < 1500;
      linkMark = 0;
      if (!text) return linked ? jump() : go(target, animated, done);
      setFootnote({ text, go: jump });
    };
    nav
      .load()
      // The book can be called loaded a moment before any page of it is
      // shown, and a move asked for in that moment is lost.
      .then(() => pageShown(element))
      .then(
      () => {
        if (!alive) return;
        lookSoon();
        const words = fixedLayout ? null : firstWords(start, startAt);
        if (words) landOn(words.href, words.offset);
        else if (startAt?.href) {
          // Now the chapter is laid out, its pages can be counted.
          const chapter = chapterOnScreen();
          const target = chapter && book.publication.readingOrder.findWithHref(startAt.href);
          if (chapter && target) {
            const progression = progressionFor(startAt.progression ?? 0, chapter.total, chapter.view, chapter.paged);
            const place = Locator.deserialize({
              href: startAt.href,
              type: target.type ?? "application/xhtml+xml",
              locations: { progression },
            });
            if (place && progression > 0) nav.go(place, false, () => {});
          }
        }
        opened = true;
        setReady(true);
      },
      (error) => {
        console.error(error);
        if (alive) setFailure("This book could not be displayed.");
      },
    );
    window.addEventListener("keydown", onKey);

    return () => {
      alive = false;
      stopSteadying();
      window.removeEventListener("keydown", onKey);
      navigator.current = null;
      window.clearTimeout(pendingTap.current);
      frames.current.clear();
      void Promise.resolve(nav.destroy()).catch(() => {});
      void getSync().push();
    };
  }, [book, direction, edition.id, fixedLayout, start, total, turn, turnToward]);

  // ---------------------------------------------------------- preferences
  useEffect(() => {
    if (!ready) return;
    for (const frame of frames.current) {
      if (frame.closed) continue;
      void installFontsInFrame(frame.document, readium.fontFamily);
      if (!fixedLayout) styleTitles(frame.document, titles, readium.backgroundColor);
    }
    void navigator.current?.submitPreferences(new EpubPreferences(readium)).catch(() => {});
    lookSoon();
  }, [readium, titles, fixedLayout, ready, lookSoon]);

  // Page numbers, counted from the length of every chapter once the book is open.
  const [pages, setPages] = useState<PageMap | null>(null);
  useEffect(() => {
    if (!ready || fixedLayout) return;
    const links = book.publication.readingOrder.items;
    let next = 0;
    let timer = 0;
    // A few milliseconds at a time, so that turning pages stays smooth meanwhile.
    const step = () => {
      const until = performance.now() + 12;
      while (next < links.length && performance.now() < until) book.size(splitFragment(links[next++]!.href)[0]);
      if (next < links.length) timer = window.setTimeout(step, 8);
      else {
        setPages(
          pageMap(
            links.map((link) => {
              const href = splitFragment(link.href)[0];
              return { href, chars: book.size(href) };
            }),
          ),
        );
      }
    };
    timer = window.setTimeout(step, 50);
    return () => window.clearTimeout(timer);
  }, [book, fixedLayout, ready]);

  // ----------------------------------------------------------- highlights
  useEffect(() => {
    const nav = navigator.current;
    if (!ready || !nav) return;
    const decorations: Decoration[] = [];
    for (const annotation of annotations) {
      if (annotation.kind === "bookmark") continue;
      const at = Locator.deserialize(annotation.locator);
      if (!at?.text?.highlight) continue;
      decorations.push({
        id: annotation.id,
        locator: at,
        style: {
          // A highlight with a note is underlined as well.
          type: annotation.text ? DecorationStyleType.HighlightUnderline : DecorationStyleType.Highlight,
          tint: wash(annotation.color, theme.background, theme.dark),
          enforceContrast: false,
        },
      });
    }
    nav.applyDecorations(decorations, "annotations");
  }, [annotations, ready, theme.background, theme.dark]);

  // The search result that was picked, marked on the page until the next tap.
  useEffect(() => {
    const nav = navigator.current;
    if (!ready || !nav) return;
    const at = shownHit && Locator.deserialize(shownHit.locator);
    nav.applyDecorations(
      at
        ? [
            {
              id: "search-hit",
              locator: at,
              // Painted on the words themselves. A box laid over them is put too far along by
              // Firefox and Safari when the text is larger, and adds empty pages to the chapter.
              style: { type: DecorationStyleType.HighlightUnderline, tint: theme.dark ? "#5fd0c0" : "#0f766e", enforceContrast: false },
            },
          ]
        : [],
      "search",
    );
  }, [shownHit, ready, theme.dark]);

  useEffect(() => {
    const nav = navigator.current;
    if (!ready || !nav) return;
    const observer: DecorationObserver = {
      onDecorationActivated: (event) => {
        window.clearTimeout(pendingTap.current);
        setSelected(null);
        if (activeNow.current === event.decoration.id) {
          // A second tap on the highlight whose bar is up puts the bar away and
          // shows the reader's own: on a page that is all one highlight there
          // is nowhere else to tap for them.
          setActiveId(null);
          setChrome(true);
          return false;
        }
        setActiveId(event.decoration.id);
        // Not reported as handled: Readium would then swallow the next tap
        // on the page, since the tap that chose this highlight came first.
        return false;
      },
    };
    nav.registerDecorationObserver("annotations", observer);
    return () => nav.unregisterDecorationObserver(observer);
  }, [ready]);

  // ------------------------------------------------- another device moved
  useEffect(() => {
    const gate = new OfferGate(`remote-${edition.id}`);
    const stop = getSync().onRemote(edition.id, (row) => {
      const target = Locator.deserialize(row.locator);
      const here = navigator.current?.currentLocator.locations;
      if (!target || row.finished || !here) return;
      // The same spot lands a page apart on screens of different sizes, so
      // only a real difference is worth interrupting for.
      const apart =
        target.locations.position !== undefined && here.position !== undefined
          ? Math.abs(target.locations.position - here.position) > 1
          : Math.abs(row.percent - (here.totalProgression ?? 0)) > 0.005;
      if (!apart) return;
      gate.offer(row.device_id, {
        title: `Jump to ${Math.round(row.percent * 100)}%?`,
        detail: offerDetail(row.percent >= (here.totalProgression ?? 0), "read"),
        jump: () => {
          adopting.current = true;
          const settle = () => window.setTimeout(() => (adopting.current = false), 400);
          if (navigator.current) navigator.current.go(target, false, settle);
          else settle();
        },
      });
    });
    return () => {
      stop();
      gate.close();
    };
  }, [edition.id]);

  // --------------------------------------------------------------- render
  const position = locator?.locations.position ?? 1;
  const percent = Math.round((locator?.locations.totalProgression ?? 0) * 100);
  const currentHref = locator ? splitFragment(locator.href)[0] : "";
  const chapterIndex = useMemo(() => {
    // The last contents entry at or before the current chapter in reading order.
    const order = book.publication.readingOrder.items.map((link) => link.href);
    const here = order.indexOf(currentHref);
    if (book.toc.some((entry) => entry.offset !== undefined)) {
      // Worked out from the headings: the last one at or before the foot of this page's first line.
      const reached = shown?.href === currentHref ? shown.from : 0;
      return book.toc.reduce((best, entry, index) => {
        const at = order.indexOf(splitFragment(entry.href)[0]);
        return at < here || (at === here && (entry.offset ?? 0) <= reached + 1) ? index : best;
      }, -1);
    }
    const reported = section ? book.toc.findIndex((entry) => entry.href === section) : -1;
    if (reported >= 0 && splitFragment(section!)[0] === currentHref) return reported;
    let best = -1;
    let inThisFile = false;
    book.toc.forEach((entry, index) => {
      const at = order.indexOf(splitFragment(entry.href)[0]);
      if (at < 0 || at > here) return;
      // Within the current file, without better knowledge, name its first entry.
      if (at === here && inThisFile) return;
      inThisFile = at === here;
      best = index;
    });
    return best;
  }, [book, currentHref, section, shown]);
  const chapterTitle = book.toc[chapterIndex]?.title ?? locator?.title ?? "";
  chapterTitleRef.current = chapterTitle;

  /** The page number of a place in the text, once the pages are counted. */
  const pageOf = (href: string, offset: number) => {
    const size = book.size(href);
    return pages && pageAt(pages, href, size > 0 ? offset / size : 0);
  };
  const page = shown && pageOf(shown.href, shown.from);

  /** Where the reader was before a jump they asked for. */
  const { back, leaving, forget } = useWayBack<{ href: string; from: number; page: number | null; at?: Locator }>((place) =>
    place.at
      ? place.at.locations.position === locator?.locations.position
      : place.page !== null && page
        ? place.page === page
        : place.href === shown?.href && place.from >= shown.from && place.from < shown.to,
  );
  const leavingNow = useRef(() => {});
  leavingNow.current = () => {
    moved();
    if (!ready) return;
    if (fixedLayout) leaving(locator ? { href: "", from: 0, page: position, at: locator } : null);
    else leaving(shown && { href: shown.href, from: shown.from, page });
  };
  // Opened at something a search of the library found: the way back is to where they had read to.
  useEffect(() => {
    const words = ready && cameFrom && firstWords(cameFrom, undefined);
    if (words) leaving({ href: words.href, from: words.offset, page: null });
  }, [ready, cameFrom, leaving]);
  const goBackThere = () => {
    if (!back) return;
    forget();
    setFollowing(false);
    if (back.at) goTo(back.at);
    else landOn(back.href, back.from);
  };

  /** The contents, open beside the page: null where there is no room for that. */
  const beside = useBeside();
  const aboutBeside = useAboutBeside();
  /** Which panels take room from the page. */
  const [aside, setAside] = useState(false);
  const panels = `${beside === true} ${aside}`;
  const wasBeside = useRef(panels);
  /** The first words when the page's width last changed, and how many turns and jumps there had been. */
  const kept = useRef<{ href: string; from: number; turns: number } | null>(null);
  useEffect(() => {
    if (wasBeside.current === panels) return;
    wasBeside.current = panels;
    if (!ready || !shown || fixedLayout) return;
    // Just come to another chapter, whose words have not been looked at yet: it is not to go back to the last one.
    if (splitFragment(navigator.current?.currentLocator?.href ?? "")[0] !== shown.href) return;
    // The page is another width now. The same words stay on it.
    // A narrower page often begins with earlier words. Made wide again with no page turned
    // meanwhile, it goes back to the words it had, and does not creep towards the front.
    const before = kept.current;
    const { href } = shown;
    const from = before && before.href === href && before.turns === turnsMade.current ? before.from : shown.from;
    kept.current = { href, from, turns: turnsMade.current };
    const { turns } = kept.current;
    // Unless the reader has gone elsewhere meanwhile.
    const timer = window.setTimeout(() => turns === turnsMade.current && landOn(href, from), 450);
    return () => window.clearTimeout(timer);
  }, [panels]);

  // A bookmark belongs to the page that has its words on it, whatever the size of the text.
  const bookmark = annotations.find((annotation) => {
    if (annotation.kind !== "bookmark") return false;
    const at = annotation.locator as { href?: string; locations?: { position?: number; progression?: number; textOffset?: number } };
    if (at.href !== currentHref) return false;
    const offset = at.locations?.textOffset;
    if (shown?.href === currentHref) {
      if (typeof offset === "number" && shown.to > 0) return offset >= shown.from && offset < shown.to;
      if (typeof at.locations?.progression === "number") {
        return Math.round(at.locations.progression * (shown.screen.count - 1)) === shown.screen.index;
      }
    }
    return at.locations?.position === locator?.locations.position;
  });
  const toggleBookmark = (waits = 60) => {
    // On the way to a page: the bookmark is for that page, not for the one passing by.
    if (bound.current && waits > 0) {
      window.setTimeout(() => {
        look.current();
        window.setTimeout(() => navigator.current && bookmarkKey.current(waits - 1), 30);
      }, 100);
      return;
    }
    if (bookmark) return deleteAnnotation(bookmark, true);
    const here = navigator.current?.currentLocator ?? locator;
    if (!here) return;
    const frame = frameOnScreen();
    const span = frame && !fixedLayout ? screenSpan(frame, flow) : null;
    const words = frame && span ? wordsAt(frame.document, span.from) : "";
    const json = here.serialize() as { locations?: Record<string, unknown> };
    createAnnotation({
      edition_id: edition.id,
      kind: "bookmark",
      locator: {
        ...json,
        locations: { ...json.locations, ...(span ? { textOffset: span.from } : {}) },
        ...(chapterTitle ? { title: chapterTitle } : {}),
        // The page's first words: they name the bookmark in lists, and find the place in the other apps.
        ...(words ? { text: { highlight: words } } : {}),
      },
    });
  };
  bookmarkKey.current = toggleBookmark;
  const highlight = (color: Color): string | null => {
    if (!selected) return null;
    const id = createAnnotation({ edition_id: edition.id, kind: "highlight", color, locator: selected.locator });
    selected.frame.getSelection()?.removeAllRanges();
    setSelected(null);
    return id;
  };
  /**
   * Goes to a place in the book. Readium drops a move asked for while another
   * is still under way, so this waits for the one under way to finish first.
   */
  const goTo = (target: Locator, waits = 20, move = ++moves.current) => {
    const nav = navigator.current;
    // One asked for later has taken its place.
    if (!nav || move !== moves.current) return;
    if (waits === 20) {
      bound.current = null;
      window.clearTimeout(settling.current);
    }
    // Readium keeps this to itself; if a later version drops it, the move is simply made at once.
    const busy = (nav as unknown as { _isNavigating?: boolean })._isNavigating === true;
    if (busy && waits > 0) {
      window.setTimeout(() => navigator.current === nav && goTo(target, waits - 1, move), 100);
      return;
    }
    nav.go(target, false, () => {});
  };
  /**
   * After a move: once the chapter is on show, asks how far off (in pixels, along
   * the way the text runs) the wanted words are, and moves there if the move stopped short.
   */
  const settleOn = (target: Locator, distance: (frame: Window, chapter: { view: number; paged: boolean }) => number | null, already = false, words: { href: string; offset: number } | null = null) => {
    const nav = navigator.current;
    if (!nav || fixedLayout) return;
    bound.current = words;
    window.clearTimeout(settling.current);
    const look = (tries: number, steady: number) => {
      if (navigator.current !== nav) return;
      if (tries <= 0) return void (bound.current = null);
      const busy = (nav as unknown as { _isNavigating?: boolean })._isNavigating === true;
      const there = !busy && splitFragment(nav.currentLocator?.href ?? "")[0] === splitFragment(target.href)[0];
      // Twice in a row: the chapter's frame is on show a moment before it has been scrolled to its place.
      // And not before its fonts are in, for a while at most: the words move when they come.
      const shifting = there && tries > 20 && fontsComing(frameOnScreen()?.document ?? document);
      if (!there || shifting || steady < 1) {
        settling.current = window.setTimeout(() => look(tries - 1, there && !shifting ? steady + 1 : 0), 150);
        return;
      }
      const frame = frameOnScreen();
      const chapter = chapterOnScreen();
      if (!frame || !chapter || direction.vertical) return void (bound.current = null);
      const away = distance(frame, chapter);
      const scrollable = chapter.total - chapter.view;
      if (!away || !(scrollable > 0)) return void (bound.current = null);
      const now = chapter.paged ? Math.abs(frame.scrollX) : frame.scrollY;
      const wanted = Math.min(scrollable, Math.max(0, now + away));
      const corrected = Locator.deserialize({
        ...target.serialize(),
        locations: { progression: Math.max(1e-6, wanted / scrollable) },
        text: undefined,
      });
      if (corrected) goTo(corrected);
      bound.current = words;
      settling.current = window.setTimeout(() => (bound.current = null), 500);
    };
    if (already) look(40, 1);
    else settling.current = window.setTimeout(() => look(40, 0), 150);
  };
  /** How far a character of the chapter on show is from the page on screen. */
  const distanceTo = (offset: number) => (frame: Window, chapter: { view: number; paged: boolean }) => {
    const box = letterBox(frame.document, offset);
    if (!box) return null;
    if (!chapter.paged) return box.top >= 0 && box.bottom <= chapter.view ? 0 : box.top - 40;
    const across = screensAway(box, chapter.view) * chapter.view;
    return direction.rightToLeft ? -across : across;
  };
  /** Shows the page that has this character of a chapter's text on it. */
  const landOn = (href: string, offset: number) => {
    bound.current = null;
    const link = book.publication.readingOrder.findWithHref(href);
    if (!link) return;
    const size = book.size(href);
    const target = Locator.deserialize({
      href,
      type: link.type ?? "application/xhtml+xml",
      // Not exactly 0: Readium takes that as "no place given".
      locations: { progression: Math.max(1e-6, size > 0 ? Math.min(1, offset / size) : 0) },
    });
    if (!target) return;
    const already = splitFragment(navigator.current?.currentLocator?.href ?? "")[0] === href;
    if (!already) goTo(target);
    settleOn(target, distanceTo(offset), already, { href, offset });
  };

  /** Marks the sentence being spoken, and turns to its page when the voice gets there. */
  const onVoice = (sentence: Sentence | null, through: number) => {
    const before = voiceAt.current;
    voiceAt.current = sentence;
    const frame = frameOnScreen();
    if (before && !sentence) for (const each of frames.current) markPassage(each, "voice", null);
    if (!sentence || !frame || fixedLayout) return;
    const here = splitFragment(navigator.current?.currentLocator?.href ?? "")[0];
    const onChapter = here === sentence.href;
    markPassage(frame, "voice", onChapter ? offsetRange(frame.document, sentence.from, sentence.to) : null);
    if (direction.vertical) return;
    // The word being spoken, so that a sentence running over the page turns it part way through.
    const word = Math.floor(sentence.from + (sentence.to - sentence.from) * Math.min(0.98, through));
    const chapter = chapterOnScreen();
    const away = onChapter && chapter ? distanceTo(word)(frame, chapter) : null;
    if (!followingNow.current) {
      // Back on the voice's own page, by turning or by its catching up: go along with it again.
      if (away === 0 && performance.now() - lastFollow.current > 1500) setFollowing(true);
      return;
    }
    if ((onChapter && !away) || performance.now() - lastFollow.current < 1200) return;
    lastFollow.current = performance.now();
    landOn(sentence.href, word);
  };
  const returnToVoice = () => {
    setFollowing(true);
    lastFollow.current = 0;
    if (voiceAt.current) landOn(voiceAt.current.href, voiceAt.current.from);
  };
  const onWord = (word: { href: string; at: number } | null) => {
    const frame = frameOnScreen();
    if (!word) for (const each of frames.current) markPassage(each, "word", null);
    else if (frame) markPassage(frame, "word", splitFragment(navigator.current?.currentLocator?.href ?? "")[0] === word.href ? wordRange(frame.document, word.at) : null);
  };
  const startAid = (wanted: "hands" | "speed") => {
    if (aid === wanted) return setAid(null);
    if (wanted === "speed" && fixedLayout) return;
    // One voice, or one pace, at a time.
    if (playingNow(pair?.audioId ?? "")) pause();
    speaker?.stop();
    setPanel(null);
    setChrome(false);
    setAid(wanted);
  };
  aidKey.current = startAid;
  /** Scrolls the chapter on show; false when it is at its foot. */
  const scrollOn = (pixels: number): boolean => {
    const frame = frameOnScreen();
    if (!frame) return true;
    const before = frame.scrollY;
    frame.scrollBy({ top: pixels, behavior: "instant" });
    readingActivity();
    return Math.abs(frame.scrollY - before) >= 0.5;
  };
  const scrolls = prefs.scroll && !fixedLayout && !direction.vertical;
  const goToAnnotation = (annotation: Annotation) => {
    const at = annotation.locator as { href?: string; locations?: { textOffset?: number } };
    const target = Locator.deserialize(annotation.locator);
    setFollowing(false);
    leavingNow.current();
    if (at.href && typeof at.locations?.textOffset === "number") landOn(at.href, at.locations.textOffset);
    else if (target) goTo(target);
    setPanel(null);
    setChrome(false);
  };

  // The slider runs over the book's pages, or over Readium's positions until those are counted.
  const last = Math.max(1, pages?.total ?? total);
  const current = Math.min(last, pages ? (page ?? 1) : position);
  const goToNumber = (number: number) => {
    setFollowing(false);
    leavingNow.current();
    if (pages) {
      const place = placeOfPage(pages, number);
      // Just inside the page, so that rounding does not show the one before.
      if (place) landOn(place.href, Math.ceil(place.fraction * book.size(place.href)));
      return;
    }
    const target = book.positions[Math.min(total - 1, Math.max(0, number - 1))];
    if (target) goTo(target);
  };
  const left = shown ? shown.screen.count - 1 - shown.screen.index : null;
  const pageLabel = pages || fixedLayout ? `Page ${scrub ?? current} of ${last}` : "";
  // Where chapters share a file, how far the file's end is says nothing about the chapter.
  const sharing = book.toc.filter((entry) => entry.level === 0 && splitFragment(entry.href)[0] === currentHref).length > 1;
  const leftLabel = prefs.scroll || left === null || fixedLayout || sharing ? "" : left === 0 ? "Last page of the chapter" : `${left} ${left === 1 ? "page" : "pages"} left in chapter`;

  const ahead = useMemo(() => {
    if (!pages) return null;
    let rest = 0;
    return new Map(
      book.publication.readingOrder.items
        .map((link) => splitFragment(link.href)[0]!)
        .reverse()
        .map((href) => {
          const after = rest;
          rest += book.size(href);
          return [href, after] as const;
        }),
    );
  }, [pages, book]);
  const toChapterEnd = shown && !fixedLayout ? Math.max(0, book.size(shown.href) - shown.from) : null;
  const chapterTime = toChapterEnd === null || sharing ? "" : timeLeft(timeFor(pace, toChapterEnd), "chapter");
  const bookLeft = toChapterEnd === null || !ahead ? null : timeFor(pace, toChapterEnd + (ahead.get(shown!.href) ?? 0));
  const bookTime = bookLeft === null ? "" : timeLeft(bookLeft, "book");
  useEffect(() => {
    if (bookLeft !== null) keepLeft(edition.id, bookLeft);
  }, [edition.id, bookLeft]);

  /** The small print around the page. */
  const lines: LineTexts = {
    title: work.title,
    chapter: chapterTitle,
    page: pageLabel || (total > 0 ? `${percent}%` : ""),
    percent: `${percent}%`,
    pagesLeft: leftLabel,
    chapterTime,
    bookTime,
  };

  /** The page each entry of the contents starts on. */
  const entryPages = useMemo(() => {
    if (!pages) return [];
    return book.toc.map((entry) => {
      const [href, id] = splitFragment(entry.href);
      const offset = entry.offset ?? (id ? book.offsetOfId(href, id) : 0);
      const size = book.size(href);
      return pageAt(pages, href, size > 0 ? offset / size : 0);
    });
  }, [book, pages]);

  /** Where this is in the book, for who is who and what happened: only what lies before the end of this page counts. */
  const here = useMemo((): Here | null => {
    if (!shown || fixedLayout) return null;
    const entry = book.toc[chapterIndex];
    const [href, id] = splitFragment(entry?.href ?? shown.href);
    return {
      page: { href: shown.href, offset: shown.from },
      end: { href: shown.href, offset: shown.to },
      chapter: { href, offset: entry?.offset ?? (id ? book.offsetOfId(href, id) : 0) },
    };
  }, [shown, chapterIndex, book, fixedLayout]);
  const companion = useCompanion({
    beside: fixedLayout ? null : aboutBeside,
    onBeside: keepAbout,
    work,
    editionId: edition.id,
    here,
    label: (spot) => {
      const number = spot.href ? pageOf(spot.href, spot.offset ?? 0) : null;
      return number === null ? null : `Page ${number}`;
    },
    onGo: (spot) => {
      if (!spot.href) return;
      setFollowing(false);
      leavingNow.current();
      landOn(spot.href, spot.offset ?? 0);
      setPanel(null);
      setChrome(false);
    },
  });
  useEffect(() => setAside(companion.docked), [companion.docked]);
  const { names: underline } = useStore(aids);
  namesNow.current = underline ? companion.names : [];
  tellNow.current = companion.tell;
  useEffect(() => {
    const frame = frameOnScreen();
    if (ready && frame && !fixedLayout) markNames(frame, underline ? companion.names : []);
  }, [companion.names, underline, ready, fixedLayout, frameOnScreen]);
  const whoIsSelected = selected ? companion.whoIs((selected.locator as { text?: { highlight?: string } }).text?.highlight ?? "") : undefined;

  /** The moments bookmarked in the audiobook, listed with the book's own. */
  const audioMarks = useAnnotations(pair?.exact ? pair.audioId : "");
  const heard = useMemo(
    () =>
      pair?.exact
        ? audioMarks.flatMap((mark) => {
            const ms = (mark.locator as { position_ms?: unknown }).position_ms;
            const place = mark.kind === "bookmark" && typeof ms === "number" ? bookPlace(pair, ms) : null;
            return place?.href ? [{ mark, ms: ms as number, href: place.href, offset: place.offset ?? 0 }] : [];
          })
        : [],
    [audioMarks, pair],
  );
  const orderOf = (href: string, inside: number) => {
    const at = book.publication.readingOrder.items.findIndex((link) => splitFragment(link.href)[0] === href);
    return (at < 0 ? 1e6 : at) + Math.min(0.999, Math.max(0, inside));
  };

  const contents: ContentsProps = {
    entries: book.toc.map((entry, index) => ({
            title: entry.title,
            level: entry.level,
            current: index === chapterIndex,
            key: `${index}-${entry.href}`,
            page: entryPages[index],
          })),
    onClose: () => setPanel(null),
    marks: {
            all: annotations,
            onPick: goToAnnotation,
            order: (annotation) => {
              const at = annotation.locator as { href?: string; locations?: { progression?: number; textOffset?: number } };
              const offset = at.locations?.textOffset;
              const size = typeof offset === "number" ? book.size(at.href ?? "") : 0;
              return orderOf(at.href ?? "", size > 0 ? offset! / size : (at.locations?.progression ?? 0));
            },
            page: (annotation) => {
              const at = annotation.locator as { href?: string; locations?: { progression?: number; textOffset?: number } };
              if (!pages || !at.href) return null;
              const offset = at.locations?.textOffset;
              const number = typeof offset === "number" ? pageOf(at.href, offset) : pageAt(pages, at.href, at.locations?.progression ?? 0);
              return number === null ? null : `Page ${number}`;
            },
            extra: heard.map(({ mark, ms, href, offset }) => ({
              id: mark.id,
              order: orderOf(href, offset / Math.max(1, book.size(href))),
              title: mark.text || (mark.locator as { title?: string }).title || "Bookmark",
              detail: `From the audiobook · ${formatClock(ms)}`,
              onPick: () => {
                setFollowing(false);
                leavingNow.current();
                landOn(href, offset);
                setPanel(null);
                setChrome(false);
              },
            })),
          },
    onPick: (index: number) => {
            const entry = book.toc[index]!;
            leavingNow.current();
            if (entry.offset !== undefined) {
              setFollowing(false);
              landOn(entry.href, entry.offset);
              setPanel(null);
              setChrome(false);
              return;
            }
            const link = book.publication.linkWithHref(splitFragment(entry.href)[0]);
            const [path, fragment] = splitFragment(entry.href);
            const target = new Locator({
              href: path,
              type: link?.type ?? "application/xhtml+xml",
              title: entry.title,
              locations: Locator.deserialize({
                href: path,
                type: "text/html",
                // Not exactly 0: Readium takes that as "no place given" and, in
                // the chapter already open, stays where it is.
                locations: fragment ? { fragments: [fragment] } : { progression: 1e-6 },
              })!.locations,
            });
            setFollowing(false);
            goTo(target);
            setPanel(null);
            setChrome(false);
          },
  };

  if (failure) {
    return (
      <div className="centered">
        <div className="stack">
          <h2>{failure}</h2>
        </div>
      </div>
    );
  }

  return (
    <div className="reader" {...themeProps(theme)} data-chrome={chrome} data-beside={beside === true} data-about={companion.docked}>
      <WarmPage />
      <PageTexture texture={fixedLayout ? "none" : prefs.texture} dark={theme.dark} />
      {beside && <ContentsBeside {...contents} />}
      {companion.side}
      <ReaderTop
        title={work.title}
        visible={chrome}
        onContents={() => (beside ? keepBeside(false) : setPanel("contents"))}
        onSettings={() => setPanel("settings")}
        onSearch={fixedLayout ? undefined : () => setPanel("search")}
        mode={pair && <ModeSwitch mode="read" onSwitch={listenInstead} />}
      >
        {companion.button}
        <button
          className="icon-button"
          aria-label={bookmark ? "Remove bookmark" : "Bookmark this page"}
          aria-pressed={bookmark !== undefined}
          onClick={() => toggleBookmark()}
        >
          <BookmarkIcon filled={bookmark !== undefined} />
        </button>
      </ReaderTop>

      <div
        className="reader-stage"
        ref={stage}
        data-scroll={prefs.scroll && !fixedLayout}
        data-strip={direction.vertical !== null}
        onClick={(event) => {
          // Clicks beside the page, outside the book's own frame.
          if (event.target !== event.currentTarget) return;
          const box = event.currentTarget.getBoundingClientRect();
          const x = (event.clientX - box.left) / box.width;
          // By side, as on the page itself: in a right-to-left book the left margin goes on.
          if (x < 0.25) turnToward("left");
          else if (x > 0.75) turnToward("right");
          else setChrome((shown) => !shown);
        }}
      >
        <p className="page-line" aria-hidden={chrome}>
          <Line line={prefs.topLine} texts={lines} />
        </p>
        <div className="reader-container" ref={container} role="group" aria-label={`${work.title}, book text`} />
        {ready && <Corner folded={bookmark !== undefined} onToggle={() => toggleBookmark()} />}
        {ready && (
          <Ruler
            page={fixedLayout ? String(position) : scrolls ? (shown?.href ?? null) : shown}
            onPast={(way) => (scrolls ? scrollOn(way * Math.max(80, (frameOnScreen()?.innerHeight ?? 0) - 1.5 * aids.get().rulerHeight)) || turn(way) : turn(way))}
          />
        )}
        {!ready && (
          <div className="reader-loading">
            <div className="spinner" role="progressbar" aria-label="Opening the book" />
          </div>
        )}
      </div>

      <footer className="reader-foot" aria-hidden={chrome}>
        <Line line={prefs.leftLine} texts={lines} />
        <Line line={prefs.rightLine} texts={lines} />
      </footer>
      {back && panel === null && !marking.current && !footnote && !noted && <WayBack page={back.page} raised={chrome} colours={inBookColours} onBack={goBackThere} onStay={forget} />}
      {missed && missedText.length > 0 && pair && (
        <div className="voice-bar missed-bar glass" role="region" aria-label="What you missed">
          <span>The last {Math.max(1, Math.round((missed.endMs - missed.startMs) / 60_000))} min of listening</span>
          <button
            className="button small primary"
            onClick={() => {
              void listenFrom(pair.audioId, missed.endMs);
              navigate({ name: "listen", editionId: pair.audioId }, { replace: true });
            }}
          >
            Keep listening
          </button>
          <button className="icon-button" aria-label="Put the marking away" onClick={() => setMissed(null)}>
            <CloseIcon width={18} height={18} />
          </button>
        </div>
      )}
      {speaker && (
        <AloudBar
          speaker={speaker}
          language={language}
          following={following}
          onVoice={onVoice}
          onWord={prefs.markWords ? onWord : undefined}
          onReturn={returnToVoice}
        />
      )}
      {aid === "hands" && (
        <HandsFree
          page={shown && !scrolls ? `${shown.href}:${shown.from}` : (shown?.href ?? String(position))}
          chars={fixedLayout ? ABOUT_A_PAGE : shown && shown.to - shown.from}
          scroll={scrolls ? scrollOn : null}
          view={() => frameOnScreen()?.innerHeight ?? 0}
          onNext={() => {
            if (!navigator.current?.canGoForward) return false;
            turn(1);
            return true;
          }}
          waiting={panel !== null || companion.isOpen || marking.current || noted !== undefined || footnote !== null || card !== null}
          onClose={() => setAid(null)}
        />
      )}
      {aid === "speed" && (
        <SpeedReader
          hrefs={chapterHrefs}
          text={book.spoken}
          start={shown ? { href: shown.href, offset: shown.from } : { href: currentHref, offset: 0 }}
          label={(href, offset) => {
            const number = pageOf(href, offset);
            return number === null ? work.title : `Page ${number} of ${last}`;
          }}
          onClose={(place) => {
            setAid(null);
            setFollowing(false);
            if (!shown || place.href !== shown.href || place.offset < shown.from || place.offset >= shown.to) landOn(place.href, place.offset);
          }}
        />
      )}
      {pair && !speaker && (
        <VoiceBar
          pair={pair}
          following={following}
          onVoice={onVoice}
          onWord={prefs.markWords && !fixedLayout ? onWord : undefined}
          onReturn={returnToVoice}
        />
      )}

      <div
        className="reader-bar bottom glass"
        {...inBookColours}
        data-visible={chrome && !marking.current}
        inert={!chrome || marking.current}
        // In a right-to-left book the bar runs the same way as the pages: next is on the left.
        dir={direction.rightToLeft ? "rtl" : undefined}
      >
        {(speaker || (pair && !pair.differs)) && (
          <button className="aloud" aria-label="Listen from this page" title="Listen from this page (P)" onClick={readAloud}>
            <i>
              <PlayIcon />
            </i>
            <span>Listen from this page</span>
          </button>
        )}
        <button className="button small" onClick={() => turn(-1)} aria-label="Previous page">
          {direction.rightToLeft ? "›" : "‹"}
        </button>
        <div className="reader-progress">
          <input
            type="range"
            aria-label="Position in the book"
            aria-valuetext={pageLabel || undefined}
            min={1}
            max={last}
            step={1}
            value={scrub ?? current}
            style={{ "--fill": `${(((scrub ?? current) - 1) / Math.max(1, last - 1)) * 100}%` } as React.CSSProperties}
            onChange={(event) => setScrub(Number(event.target.value))}
            onPointerUp={commitScrub}
            onKeyUp={commitScrub}
            onBlur={commitScrub}
          />
          <p>
            <span dir="ltr">{pageLabel || `${percent}%`}</span>
            {/* One thing and no more: how long is left. */}
            <span dir="ltr" className="time-left">
              {scrub ? `${Math.round(((scrub - 1) / last) * 100)}%` : chapterTime || leftLabel || bookTime || (pageLabel ? `${percent}%` : "")}
            </span>
          </p>
        </div>
        <button className="button small" onClick={() => turn(1)} aria-label="Next page">
          {direction.rightToLeft ? "‹" : "›"}
        </button>
      </div>

      {panel === "contents" && !beside && <Contents {...contents} />}
      {panel === "settings" && (
        <SettingsPanel
          kind={fixedLayout ? "fixed" : "epub"}
          sideways={direction.vertical !== null}
          onClose={() => setPanel(null)}
          onHandsFree={() => startAid("hands")}
          onSpeedRead={fixedLayout ? undefined : () => startAid("speed")}
          hasNames={!fixedLayout && companion.knows}
        />
      )}
      {panel === "search" && (
        <SearchPanel
          search={searchIn}
          state={search}
          onState={setSearch}
          onClose={() => setPanel(null)}
          onPick={(hit) => {
            const target = Locator.deserialize(hit.locator);
            if (target) {
              setFollowing(false);
              leavingNow.current();
              goTo(target);
              settleOn(target, (frame, chapter) => (chapter.paged ? (pagesAway(frame, hit.before, hit.match) ?? 0) * chapter.view : null));
            }
            setShownHit(hit);
            setPanel(null);
            setChrome(false);
          }}
        />
      )}
      {companion.layer}
      {selected && !noted && panel === null && !companion.isOpen && (
        <MarkBar
          onWho={
            whoIsSelected &&
            (() => {
              whoIsSelected();
              selected.frame.getSelection()?.removeAllRanges();
              setSelected(null);
            })
          }
          onColor={highlight}
          onNote={() => setNoteId(highlight("yellow"))}
          onExtend={prefs.scroll || direction.vertical ? undefined : extendSelection}
          onCopy={() => {
            selected.frame.document.execCommand("copy");
            selected.frame.getSelection()?.removeAllRanges();
            setSelected(null);
            showToast({ title: "Copied" });
          }}
        />
      )}
      {active && !selected && !noted && panel === null && (
        <MarkBar
          color={active.color ?? "yellow"}
          hasNote={Boolean(active.text)}
          onColor={(color) => changeAnnotation(active, { color })}
          onNote={() => setNoteId(active.id)}
          onCard={() => setCard({ text: quoteOf(active), title: work.title, author: work.authors.join(", ") })}
          onDelete={() => {
            deleteAnnotation(active);
            setActiveId(null);
          }}
        />
      )}
      {footnote && (
        <Footnote
          text={footnote.text}
          onClose={() => setFootnote(null)}
          onGo={() => {
            setFootnote(null);
            footnote.go();
          }}
        />
      )}
      {card && <QuoteCard quote={card} onClose={() => setCard(null)} />}
      {noted && (
        <NoteEditor
          annotation={noted}
          onClose={() => {
            setNoteId(null);
            setActiveId(null);
          }}
        />
      )}
    </div>
  );

  /**
   * A drag cannot leave the page it started on, so a passage that runs over
   * the page is taken in two steps: select its beginning, then this turns the
   * page and stretches the selection to the foot of the new one, where its end
   * can be pulled back to the right word.
   */
  function extendSelection() {
    const nav = navigator.current;
    const frame = selected?.frame;
    const strip = frame?.document.scrollingElement;
    const selection = frame?.getSelection();
    if (!nav || !frame || !strip || !selection || selection.rangeCount === 0 || !selected) return;
    const range = selection.getRangeAt(0);
    const from = { node: range.startContainer, offset: range.startOffset };
    const href = (selected.locator as { href: string }).href;
    const before = strip.scrollLeft;
    if (Math.abs(before) + frame.innerWidth >= strip.scrollWidth - 2) {
      showToast({ title: "This is the chapter's last page", detail: "A highlight cannot run from one chapter into the next." });
      return;
    }
    nav.goForward(false, () => {});
    const started = Date.now();
    const settle = () => {
      if (frame.closed) return;
      if (strip.scrollLeft === before && Date.now() - started < 1500) return void window.setTimeout(settle, 30);
      const end = lastCaretOnScreen(frame);
      if (!end) return;
      frame.getSelection()?.setBaseAndExtent(from.node, from.offset, end.node, end.offset);
      retake.current(frame, href);
    };
    window.setTimeout(settle, 30);
  }

  function commitScrub() {
    if (scrub === null) return;
    goToNumber(scrub);
    setScrub(null);
  }
}
