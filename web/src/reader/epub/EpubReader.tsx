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
import type { Annotation, Edition, LocatorJson, ProgressRow, Work } from "../../api/types";
import { getSync, useAnnotations } from "../../sync";
import { OfferGate, offerDetail } from "../../sync/offers";
import { alignmentFor, toAudio, type Alignment } from "../../align";
import { listenFrom } from "../../player/player";
import { navigate } from "../../router";
import { BookmarkIcon, HeadphonesIcon } from "../../ui/icons";
import { showToast } from "../../ui/toasts";
import {
  changeAnnotation,
  createAnnotation,
  deleteAnnotation,
  quoteFromRange,
  quoteLocator,
  wash,
  type Color,
} from "../annotations";
import { Contents, MarkBar, NoteEditor, ReaderTop, themeProps } from "../Chrome";
import { installFontsInFrame, tidyHeadings } from "../fonts";
import { readingActivity } from "../../stats";
import { closeHelp, helpKey } from "../../ui/shortcuts";
import { resolveTheme, toReadium, useReaderPrefs } from "../prefs";
import { SettingsPanel } from "../SettingsPanel";
import { useDark } from "../useSystemDark";
import type { OpenBook } from "./book";
import { splitFragment } from "./paths";
import { SearchPanel, type Search, type SearchState } from "./SearchPanel";
import { directionOf, stripStep } from "./direction";
import { lastCaretOnScreen } from "./caret";
import { pageShown, steadyFrames } from "./frames";
import { fractionFor, progressionFor } from "./place";
import { pagesAway } from "./reveal";
import { fitTables } from "./repair";
import { searchBook, type Hit } from "./search";

interface Props {
  work: Work;
  edition: Edition;
  book: OpenBook;
  start: ProgressRow | undefined;
  /** A place given as a fraction of a chapter's text, to open at exactly (see place.ts). */
  startAt?: { href: string; progression: number };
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

export function EpubReader({ work, edition, book, start, startAt }: Props) {
  const prefs = useReaderPrefs();
  const theme = resolveTheme(prefs.theme, useDark());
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
  const [shownHit, setShownHit] = useState<Hit | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  /** The contents entry on screen, as Readium reports it. */
  const [section, setSection] = useState<string | null>(null);
  /** True while moving to a position that came from another device. */
  const adopting = useRef(false);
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
  /** The map to this book's audiobook, when one has been made. */
  const [alignment, setAlignment] = useState<Alignment | null>(null);
  useEffect(() => {
    let alive = true;
    setAlignment(null);
    void alignmentFor(edition.id).then((found) => alive && setAlignment(found));
    return () => {
      alive = false;
    };
  }, [edition.id]);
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
  const listenFromHere = () => {
    const here = navigator.current?.currentLocator;
    if (!alignment || !here) return;
    const shown = chapterOnScreen();
    const progression = here.locations.progression ?? 0;
    // The top of the page on screen, as a fraction of the chapter's text.
    const fraction = shown ? fractionFor(progression, shown.total, shown.view) : progression;
    const at = toAudio(alignment.map, splitFragment(here.href)[0], fraction);
    if (at === null) {
      showToast({ title: "No audio for this part", detail: "This part of the book is not in the audiobook." });
      return;
    }
    void listenFrom(alignment.audioEditionId, at);
    navigate({ name: "listen", editionId: alignment.audioEditionId });
  };
  /** What the B key does now; the keys are set up once, the bookmark changes with the page. */
  const bookmarkKey = useRef(() => {});
  /** The timer of a tap on the page that has not been acted on yet. */
  const pendingTap = useRef(0);

  const total = book.positions.length;
  const fixedLayout = book.publication.metadata.effectiveLayout === "fixed";
  const readium = useMemo(() => toReadium(prefs, theme), [prefs, theme]);
  const readiumRef = useRef(readium);
  readiumRef.current = readium;

  const waitingTurn = useRef<number | undefined>(undefined);
  const settling = useRef<number | undefined>(undefined);
  const shakingUntil = useRef(0);
  const turn = useCallback(
    (way: 1 | -1) => {
      const nav = navigator.current;
      if (!nav) return;
      readingActivity();
      setChrome(false);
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
      } else if (letter === "m") {
        event.preventDefault();
        barsKey();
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
      const across = width > 0 ? event.x / width : 0.5;
      window.clearTimeout(pendingTap.current);
      pendingTap.current = window.setTimeout(() => {
        if (!alive) return;
        setShownHit(null);
        if (marking.current) {
          // With a highlight's bar up, a tap on the page only puts it away.
          setActiveId(null);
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

    const listeners: Partial<EpubNavigatorListeners> = {
      frameLoaded: (frame) => {
        void installFontsInFrame(frame.document, readiumRef.current.fontFamily);
        tidyHeadings(frame.document);
        if (!fixedLayout) {
          // Now, and again once Readium has set its columns and the fonts have arrived.
          fitTables(frame);
          window.setTimeout(() => !frame.closed && fitTables(frame), 400);
          frame.addEventListener("resize", () => fitTables(frame));
        }
        frame.addEventListener("keydown", onKey);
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
        for (const other of frames.current) if (other.closed) frames.current.delete(other);
        frames.current.add(frame);
        frame.document.addEventListener("selectionchange", () => {
          if (alive && frame.getSelection()?.isCollapsed !== false) {
            setSelected((current) => (current?.frame === frame ? null : current));
          }
        });
      },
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
        // Arriving somewhere another device sent us is not news to send back.
        if (!opened || adopting.current) return;
        const percent = next.locations.totalProgression ?? 0;
        const atEnd = total > 0 && next.locations.position === total && !nav.canGoForward;
        const json = next.serialize();
        const key = JSON.stringify(json.locations);
        if (key === lastSaved) return;
        lastSaved = key;
        getSync().setProgress(edition.id, json, atEnd ? 1 : percent, atEnd);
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
      },
      handleLocator: (target) => {
        // Links that leave the book open in a new tab.
        if (/^(https?:|mailto:|tel:)/i.test(target.href)) window.open(target.href, "_blank", "noopener");
        return true;
      },
    };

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
    nav
      .load()
      // The book can be called loaded a moment before any page of it is
      // shown, and a move asked for in that moment is lost.
      .then(() => pageShown(element))
      .then(
      () => {
        if (!alive) return;
        if (startAt) {
          // Now the chapter is laid out, its pages can be counted.
          const shown = chapterOnScreen();
          const target = shown && book.publication.readingOrder.findWithHref(startAt.href);
          if (shown && target) {
            const progression = progressionFor(startAt.progression, shown.total, shown.view, shown.paged);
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
      if (!frame.closed) void installFontsInFrame(frame.document, readium.fontFamily);
    }
    void navigator.current?.submitPreferences(new EpubPreferences(readium)).catch(() => {});
  }, [readium, ready]);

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
              style: { type: DecorationStyleType.Outline, tint: theme.dark ? "#e9966a" : "#b4532a", enforceContrast: false },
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
  }, [book, currentHref, section]);
  const chapterTitle = book.toc[chapterIndex]?.title ?? locator?.title ?? "";
  chapterTitleRef.current = chapterTitle;

  // A bookmark belongs to the page it was made on: the same position in the same chapter.
  const bookmark = annotations.find((annotation) => {
    if (annotation.kind !== "bookmark") return false;
    const at = annotation.locator as { href?: string; locations?: { position?: number } };
    return at.href === currentHref && at.locations?.position === locator?.locations.position;
  });
  const toggleBookmark = () => {
    if (bookmark) return deleteAnnotation(bookmark, true);
    const here = navigator.current?.currentLocator ?? locator;
    if (!here) return;
    createAnnotation({
      edition_id: edition.id,
      kind: "bookmark",
      locator: { ...here.serialize(), ...(chapterTitle ? { title: chapterTitle } : {}) },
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
  const goTo = (target: Locator, waits = 20) => {
    const nav = navigator.current;
    if (!nav) return;
    // Readium keeps this to itself; if a later version drops it, the move is simply made at once.
    const busy = (nav as unknown as { _isNavigating?: boolean })._isNavigating === true;
    if (busy && waits > 0) {
      window.setTimeout(() => navigator.current === nav && goTo(target, waits - 1), 100);
      return;
    }
    nav.go(target, false, () => {});
  };
  /**
   * After a move to words found by searching: once the chapter is on show, looks for
   * the words themselves and turns to their page if the move stopped short of it.
   */
  const settleOn = (target: Locator, before: string, match: string) => {
    const nav = navigator.current;
    if (!nav || fixedLayout) return;
    window.clearTimeout(settling.current);
    const look = (tries: number, steady: number) => {
      if (navigator.current !== nav || tries <= 0) return;
      const busy = (nav as unknown as { _isNavigating?: boolean })._isNavigating === true;
      const there = !busy && splitFragment(nav.currentLocator?.href ?? "")[0] === splitFragment(target.href)[0];
      // Twice in a row: the chapter's frame is on show a moment before it has been scrolled to its place.
      if (!there || steady < 1) {
        settling.current = window.setTimeout(() => look(tries - 1, there ? steady + 1 : 0), 150);
        return;
      }
      const frame = frameOnScreen();
      const chapter = chapterOnScreen();
      if (!frame || !chapter?.paged || direction.vertical) return;
      const away = pagesAway(frame, before, match);
      const scrollable = chapter.total - chapter.view;
      if (!away || !(scrollable > 0)) return;
      const wanted = Math.min(scrollable, Math.max(0, Math.abs(frame.scrollX) + away * chapter.view));
      const corrected = Locator.deserialize({
        ...target.serialize(),
        locations: { ...target.serialize().locations, progression: Math.max(1e-6, wanted / scrollable) },
      });
      if (corrected) goTo(corrected);
    };
    settling.current = window.setTimeout(() => look(40, 0), 150);
  };
  const goToAnnotation = (annotation: Annotation) => {
    const target = Locator.deserialize(annotation.locator);
    if (target) goTo(target);
    setPanel(null);
    setChrome(false);
  };

  const goToPosition = (index: number) => {
    const target = book.positions[Math.min(total - 1, Math.max(0, index - 1))];
    if (target) goTo(target);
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
    <div className="reader" {...themeProps(theme)} data-chrome={chrome}>
      <ReaderTop
        title={work.title}
        visible={chrome}
        onContents={() => setPanel("contents")}
        onSettings={() => setPanel("settings")}
        onSearch={fixedLayout ? undefined : () => setPanel("search")}
      >
        {alignment && (
          <button className="icon-button" aria-label="Listen from here" title="Listen from here" onClick={listenFromHere}>
            <HeadphonesIcon />
          </button>
        )}
        <button
          className="icon-button"
          aria-label={bookmark ? "Remove bookmark" : "Bookmark this page"}
          aria-pressed={bookmark !== undefined}
          onClick={toggleBookmark}
        >
          <BookmarkIcon filled={bookmark !== undefined} />
        </button>
      </ReaderTop>

      <div
        className="reader-stage"
        ref={stage}
        data-scroll={prefs.scroll && !fixedLayout}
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
        <div className="reader-container" ref={container} role="group" aria-label={`${work.title}, book text`} />
        {!ready && (
          <div className="reader-loading">
            <div className="spinner" role="progressbar" aria-label="Opening the book" />
          </div>
        )}
      </div>

      <footer className="reader-foot" aria-hidden={chrome}>
        <span>{chapterTitle}</span>
        <span>{total > 0 ? `${percent}%` : ""}</span>
      </footer>

      <div
        className="reader-bar bottom glass"
        data-visible={chrome && !marking.current}
        inert={!chrome || marking.current}
        // In a right-to-left book the bar runs the same way as the pages: next is on the left.
        dir={direction.rightToLeft ? "rtl" : undefined}
      >
        <button className="button small" onClick={() => turn(-1)} aria-label="Previous page">
          {direction.rightToLeft ? "›" : "‹"}
        </button>
        <div className="reader-progress">
          <input
            type="range"
            aria-label="Position in the book"
            min={1}
            max={Math.max(1, total)}
            step={1}
            value={scrub ?? position}
            style={{ "--fill": `${(((scrub ?? position) - 1) / Math.max(1, total - 1)) * 100}%` } as React.CSSProperties}
            onChange={(event) => setScrub(Number(event.target.value))}
            onPointerUp={commitScrub}
            onKeyUp={commitScrub}
            onBlur={commitScrub}
          />
          <p>
            <span>{chapterTitle}</span>
            <span dir="ltr">
              {scrub ?? position} of {total} · {scrub ? Math.round(((scrub - 1) / Math.max(1, total)) * 100) : percent}%
            </span>
          </p>
        </div>
        <button className="button small" onClick={() => turn(1)} aria-label="Next page">
          {direction.rightToLeft ? "‹" : "›"}
        </button>
      </div>

      {panel === "contents" && (
        <Contents
          entries={book.toc.map((entry, index) => ({
            title: entry.title,
            level: entry.level,
            current: index === chapterIndex,
            key: `${index}-${entry.href}`,
          }))}
          onClose={() => setPanel(null)}
          marks={{ all: annotations, onPick: goToAnnotation }}
          onPick={(index) => {
            const entry = book.toc[index]!;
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
            goTo(target);
            setPanel(null);
            setChrome(false);
          }}
        />
      )}
      {panel === "settings" && <SettingsPanel kind={fixedLayout ? "fixed" : "epub"} sideways={direction.vertical !== null} onClose={() => setPanel(null)} />}
      {panel === "search" && (
        <SearchPanel
          search={searchIn}
          state={search}
          onState={setSearch}
          onClose={() => setPanel(null)}
          onPick={(hit) => {
            const target = Locator.deserialize(hit.locator);
            if (target) {
              goTo(target);
              settleOn(target, hit.before, hit.match);
            }
            setShownHit(hit);
            setPanel(null);
            setChrome(false);
          }}
        />
      )}
      {selected && !noted && panel === null && (
        <MarkBar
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
          onDelete={() => {
            deleteAnnotation(active);
            setActiveId(null);
          }}
        />
      )}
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
    goToPosition(scrub);
    setScrub(null);
  }
}
