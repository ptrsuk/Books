import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import type { Here } from "../../ai/Companion";
import { useCompanion } from "../../ai/useCompanion";
import type { Annotation, Edition, LocatorJson, ProgressRow, Work } from "../../api/types";
import { getApi } from "../../session";
import { getSync, useAnnotations, useInk } from "../../sync";
import { OfferGate, offerDetail } from "../../sync/offers";
import { GUTTER, rowsOf, scaleFor, twoAcross } from "./layout";
import { BookmarkIcon, CloseIcon, PlayIcon } from "../../ui/icons";
import { showToast } from "../../ui/toasts";
import { changeAnnotation, createAnnotation, deleteAnnotation, quoteOf, tint, type Color } from "../annotations";
import { boxesOf, heardBetween, type Box, type Handover, type Sentence } from "../../align";
import { audioPlace, switchToListening, usePair } from "../../align/switching";
import { listenFrom, pause, playingNow } from "../../player/playback";
import { navigate } from "../../router";
import { VoiceBar } from "../VoiceBar";
import { readingActivity } from "../../stats";
import { HandsFree } from "../aids/HandsFree";
import { aids } from "../aids/prefs";
import { Ruler, rulerKey } from "../aids/Ruler";
import { SpeedReader } from "../aids/SpeedReader";
import { AloudBar } from "../aloud/AloudBar";
import { canSpeak, Speaker } from "../aloud/speaker";
import { pdfSpeech } from "./aloud";
import { QuoteCard } from "../../notes/QuoteCard";
import type { Quote } from "../../notes/cardPicture";
import { keepAbout, keepBeside, useAboutBeside, useBeside } from "../beside";
import { useWayBack, WayBack } from "../WayBack";
import { type ContentsProps, Contents, ContentsBeside, Corner, MarkBar, NoteEditor, ReaderTop, themeProps, WarmPage } from "../Chrome";
import { ModeSwitch } from "../ModeSwitch";
import { readerPrefs, resolveTheme, useReaderPrefs } from "../prefs";
import { glideIn, glides, settleBack, swipeWay } from "../glide";
import { SettingsPanel } from "../SettingsPanel";
import { useDark } from "../useSystemDark";
import { useBookPart } from "../../look";
import { SearchPanel, type Search, type SearchState } from "../epub/SearchPanel";
import { findAll, pattern, type Hit } from "../epub/search";
import { mergeRects, pageFromLocator, pdfHighlightLocator, pdfLocator, rectsOf, type Rect } from "./locator";
import { findOutline } from "./headings";
import { loadScan, type Scan, type ScanLine } from "./scan";
import { searchPdf } from "./search";
import { inkOf, samplePages, trimFor, usualOf, WHOLE, type Trim, type Usual } from "./trim";
import { persistentStore } from "../../store";

/** PDF.js's worker, shared by every PDF opened in this page. */
let pdfWorker: Worker | undefined;

interface Props {
  work: Work;
  edition: Edition;
  start: ProgressRow | undefined;
  /** Set when `start` came from the audiobook. */
  startAt?: Handover;
  /** Where they had read to, when `start` is somewhere a search found. */
  cameFrom?: ProgressRow;
  /** The file itself, when it is kept on this device. */
  data?: ArrayBuffer;
}

interface Size {
  width: number;
  height: number;
}

/** What the pages of a PDF were found to fit in, so that next time it opens trimmed. */
const knownTrims = persistentStore<Record<string, Usual>>("books.trims", {});
function rememberTrim(editionId: string, usual: Usual) {
  knownTrims.set((all) => ({ ...Object.fromEntries(Object.entries(all).filter(([id]) => id !== editionId).slice(-60)), [editionId]: usual }));
}

/** Pages kept drawn at once; the rest are blank boxes of the right size. */
const MAX_DRAWN = 8;

const numberOf = (href?: string) => Number(/page=(\d+)/.exec(href ?? "")?.[1]) || null;

export function PdfReader({ work, edition, start, startAt, cameFrom, data }: Props) {
  const prefs = useReaderPrefs();
  const theme = resolveTheme(prefs, useDark());
  const inBookColours = useBookPart();
  const scroller = useRef<HTMLDivElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pdfjs, setPdfjs] = useState<typeof import("pdfjs-dist") | null>(null);
  const [sizes, setSizes] = useState<Size[]>([]);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const [page, setPage] = useState(1);
  const [failure, setFailure] = useState<string | null>(null);
  const [chrome, setChrome] = useState(true);
  const [panel, setPanel] = useState<"contents" | "settings" | "search" | null>(null);
  /** What the B key does now: the bookmark changes with the page. */
  const bookmarkKey = useRef(() => {});
  const listenKey = useRef(() => {});
  const voiceKey = useRef(() => {});
  const [search, setSearch] = useState<SearchState>({ query: "", hits: [] });
  /** The search result being shown on its page, until the next tap. */
  const [shownHit, setShownHit] = useState<Hit | null>(null);
  /** The words of a scanned book, once they have been fetched. */
  const [scan, setScan] = useState<Scan | null>(null);
  const fetched = useRef<Promise<Scan | null>>(Promise.resolve(null));
  useEffect(() => {
    if (!pdf) return;
    let alive = true;
    fetched.current = loadScan(pdf, edition.id).catch(() => null);
    void fetched.current.then((found) => alive && setScan(found));
    return () => {
      alive = false;
    };
  }, [pdf, edition.id]);
  const searchIn = useCallback<Search>(
    async (query, signal, onHits) => (pdf ? searchPdf(pdf, query, signal, onHits, await fetched.current) : []),
    [pdf],
  );
  const paged = prefs.pdfPaged !== false;
  /** The contents, open beside the page: null where there is no room for that. */
  const beside = useBeside();
  const aboutBeside = useAboutBeside();
  const pair = usePair(work, edition);
  /** The device's own voice, for a book with no audiobook to play. */
  const silent = pair ? pair.differs === true : !work.editions.some((each) => each.kind === "audio");
  const words = useMemo(() => pdf && pdfSpeech(pdf, () => fetched.current, work.language ?? navigator.language ?? "en"), [pdf, work.language]);
  const speech = useMemo(() => (words && silent && canSpeak() ? { source: words, speaker: new Speaker(words) } : null), [words, silent]);
  /** Pages that turn by themselves, or the words one at a time. */
  const [aid, setAid] = useState<"hands" | "speed" | null>(null);
  const aidKey = useRef((_aid: "hands" | "speed") => {});
  /** The sentence being read out, while the audiobook plays over the book, and whether the pages turn with it. */
  const [card, setCard] = useState<Quote | null>(null);
  const [voice, setVoice] = useState<Sentence | null>(null);
  const [following, setFollowing] = useState(true);
  const followed = useRef(0);
  /** "What did I miss?": the stretch of audio whose words are marked, until it is put away. */
  const [missed, setMissed] = useState(startAt?.missed ?? null);
  const [scrub, setScrub] = useState<number | null>(null);
  const [outline, setOutline] = useState<{ title: string; level: number; page: number }[]>([]);
  const pageRef = useRef(page);

  // ----------------------------------------------------------------- load
  const [leftwards, setLeftwards] = useState(false);
  const right: 1 | -1 = leftwards ? -1 : 1;
  const left: 1 | -1 = leftwards ? 1 : -1;
  useEffect(() => {
    let alive = true;
    let task: ReturnType<typeof import("pdfjs-dist").getDocument> | null = null;
    (async () => {
      try {
        // The "legacy" build carries its own stand-ins for the newest language features
        // (Promise.try, Map.getOrInsert, Math.sumPrecise), which the plain build expects the
        // browser to have: without them a PDF would not open in a Safari or Firefox a year or two old.
        await import("./older");
        const lib = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as typeof import("pdfjs-dist");
        // One worker for the page's life, started from our own file so the stand-ins load there too.
        pdfWorker ??= new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
        lib.GlobalWorkerOptions.workerPort = pdfWorker;
        const api = getApi();
        // The server answers range requests, so pages show before the whole
        // file has arrived.
        task = lib.getDocument(
          data
            ? // Kept on this device: no server needed.
              // PDF.js takes the buffer for itself, so it gets its own copy.
              { data: data.slice(0) }
            : {
                url: api.url(`/editions/${edition.id}/file`),
                httpHeaders: api.authHeaders,
                rangeChunkSize: 262_144,
              },
        );
        if (!alive) return void task.destroy().catch(() => {});
        const document = await task.promise;
        if (!alive) return;
        // Manga is read from right to left, and its pages lie the other way round.
        const told = await document.getViewerPreferences().catch(() => null);
        if (alive) setLeftwards(told?.get("Direction") === "R2L");
        const first = await document.getPage(1);
        const view = first.getViewport({ scale: 1 });
        if (!alive) return;
        // Assume every page is the size of the first until each is measured.
        setSizes(Array.from({ length: document.numPages }, () => ({ width: view.width, height: view.height })));
        const saved = pageFromLocator(start, document.numPages) ?? 1;
        pageRef.current = Math.min(saved, document.numPages);
        setPage(pageRef.current);
        setPdfjs(lib);
        setPdf(document);
      } catch (error) {
        console.error(error);
        if (alive) setFailure("This PDF could not be opened.");
      }
    })();
    return () => {
      alive = false;
      void task?.destroy().catch(() => {});
    };
    // `start` is only where to open; a later change must not reload the file.
  }, [edition.id]);

  // Where the printing is on the pages looked at so far, and what is usual in this book.
  const [inks, setInks] = useState<ReadonlyMap<number, Trim | null>>(new Map());
  const [usual, setUsual] = useState<Usual | null>(() => knownTrims.get()[edition.id] ?? null);
  const trimming = prefs.pdfTrim !== false;
  const inked = useCallback((number: number, ink: Trim | null) => setInks((all) => (all.has(number) ? all : new Map(all).set(number, ink))), []);
  useEffect(() => {
    if (!pdf || !trimming || usual) return;
    let alive = true;
    void (async () => {
      const found = new Map<number, Trim | null>();
      for (const number of samplePages(pdf.numPages)) {
        if (!alive) return;
        try {
          const page = await pdf.getPage(number);
          const viewport = page.getViewport({ scale: LOOK / page.getViewport({ scale: 1 }).width });
          const canvas = document.createElement("canvas");
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          await page.render({ canvas, viewport }).promise;
          found.set(number, lookAt(canvas));
        } catch {
          // A page that cannot be drawn has no say.
        }
      }
      const learnt = usualOf(found);
      if (!alive || !learnt) return;
      rememberTrim(edition.id, learnt);
      setInks((all) => new Map([...found, ...all]));
      setUsual(learnt);
    })();
    return () => {
      alive = false;
    };
  }, [pdf, trimming, usual, edition.id]);
  const drawnOn = useInk(edition.id);
  /** The part of a page that is shown. A drawing covers its page from corner to corner, so that page is left whole. */
  const trimOf = useCallback(
    (number: number): Trim => (trimming && !drawnOn.has(number - 1) ? trimFor(number, usual, inks.get(number)) : WHOLE),
    [trimming, drawnOn, usual, inks],
  );

  // The server's outline is the same one every app shows.
  useEffect(() => {
    const entries = (edition.chapters ?? [])
      .map((chapter) => ({
        title: chapter.title ?? "Untitled",
        level: chapter.level,
        page: Number(/page=(\d+)/.exec(chapter.href ?? "")?.[1] ?? 0),
      }))
      .filter((entry) => entry.page > 0);
    setOutline(entries);
    if (entries.length > 0 || !pdf) return;
    // The PDF brought none: make one from its headings.
    const abort = new AbortController();
    void findOutline(pdf, abort.signal).then(
      (found) => !abort.signal.aborted && found.length > 0 && setOutline(found),
      () => {},
    );
    return () => abort.abort();
  }, [edition, pdf]);

  // ------------------------------------------------------------- geometry
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => {
      setWidth(element.clientWidth);
      // What can be seen of a page: the scroller, less the room kept for the bars.
      const style = getComputedStyle(element);
      setHeight(element.clientHeight - parseFloat(style.paddingTop) - Math.min(parseFloat(style.paddingBottom), paged ? 200 : 24));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [pdf, paged]);

  const total = pdf?.numPages ?? 0;
  const shownSize = (number: number): Size | undefined => {
    const size = sizes[number - 1];
    const trim = trimOf(number);
    return size && { width: size.width * (trim.right - trim.left), height: size.height * (trim.bottom - trim.top) };
  };
  const two = twoAcross(prefs.pdfSpread, total, sizes[0], width, height);
  const zoom = paged ? (prefs.pdfPageZoom ?? "page") : prefs.pdfZoom;
  // Turning pages, each is fitted on its own; in the long scroll all share the first one's scale.
  // (Trimmed, the cover is not like the rest, so the page after it is asked.)
  const measuredBy = shownSize(paged ? page : usual && trimming ? Math.min(2, total) : 1);
  const scale = scaleFor(zoom, measuredBy, width, height, two);
  const rows = useMemo(() => rowsOf(sizes.length, two), [sizes.length, two]);

  const save = useRef<number | undefined>(undefined);
  const moved = useRef(false);
  /** Says which page is being read now, and keeps it as the place if the reader moved there. */
  const arrive = useCallback(
    (current: number) => {
      if (current === pageRef.current) return;
      pageRef.current = current;
      setPage(current);
      if (!moved.current) return;
      window.clearTimeout(save.current);
      save.current = window.setTimeout(() => {
        const finished = current === total;
        getSync().setProgress(edition.id, pdfLocator(current, total), finished ? 1 : (current - 1) / total, finished);
      }, 700);
    },
    [edition.id, total],
  );

  // In the long scroll, pages further up turn out to be another size once they are drawn and
  // trimmed. What is being read stays where it is on the screen all the same.
  /** The page last asked for by name, while its row is still the one on screen. */
  const wanted = useRef(0);
  const held = useRef<{ page: number; top: number; scrolled: number } | null>(null);
  const topOf = (number: number) =>
    scroller.current?.querySelector(`[data-page="${number}"]`)?.closest(".pdf-row")?.getBoundingClientRect().top;
  const hold = useCallback((number: number) => {
    const top = topOf(number);
    held.current = top === undefined ? null : { page: number, top, scrolled: scroller.current!.scrollTop };
  }, []);
  useLayoutEffect(() => {
    const box = scroller.current;
    const before = held.current;
    // Scrolled since: the browser is about to say so, and a new place is held then.
    if (paged || !box || !before || Math.abs(box.scrollTop - before.scrolled) > 1) return;
    const top = topOf(before.page);
    if (top === undefined || Math.abs(top - before.top) < 1) return;
    box.scrollTop += top - before.top;
    hold(before.page);
  });

  const scrollToPage = useCallback(
    (target: number) => {
      const box = scroller.current;
      if (paged) {
        // A new page starts at its top, even if the last one was zoomed and read to its foot.
        if (target !== pageRef.current) box?.scrollTo({ top: 0, left: 0, behavior: "instant" });
        return arrive(target);
      }
      box?.querySelector<HTMLElement>(`[data-page="${target}"]`)?.closest(".pdf-trim")?.scrollIntoView({ block: "start" });
      wanted.current = target;
      hold(target);
    },
    [arrive, hold, paged],
  );

  // Open at the saved page, and stay on the same page when the zoom changes.
  useEffect(() => {
    if (pdf && width) scrollToPage(pageRef.current);
  }, [pdf, paged ? 0 : scale, two, width > 0, scrollToPage]);

  // ---------------------------------------------------------- which page
  const onScroll = useCallback(() => {
    const element = scroller.current;
    if (!element || !total || paged) return;
    // Moved here by a jump and not touched since: it is the page that was asked for.
    const asked = held.current?.page === wanted.current && Math.abs(element.scrollTop - held.current.scrolled) <= 1;
    const top = element.getBoundingClientRect().top;
    let row: number[] = [];
    for (const each of element.querySelectorAll<HTMLElement>(".pdf-row")) {
      const from = each.getBoundingClientRect().top;
      if (from > top + element.clientHeight * 0.35 && row.length > 0) break;
      row = [...each.querySelectorAll<HTMLElement>("[data-page]")].map((page) => Number(page.dataset.page));
      // Short pages: the first that is there from its top, not the one after it.
      if (from >= top - 4) break;
    }
    // At the very end the last page is the one being read, however short it is.
    if (element.scrollTop > 0 && element.scrollTop + element.clientHeight >= element.scrollHeight - 2) row = rows.at(-1) ?? row;
    // Side by side, the page being read is the left one of the pair, unless
    // the reader asked for the right one by number, bookmark or thumbnail.
    let current = row[0] ?? 1;
    if (asked || row.includes(wanted.current)) current = wanted.current;
    else wanted.current = 0;
    hold(current);
    arrive(current);
  }, [arrive, hold, paged, rows, total]);

  // Only scrolling the user did counts as moving; opening at a page does not.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const mark = () => {
      moved.current = true;
    };
    const wander = () => {
      if (!paged) setFollowing(false);
    };
    for (const type of ["wheel", "touchmove"]) element.addEventListener(type, wander, { passive: true });
    for (const type of ["wheel", "touchmove", "keydown", "pointerdown"]) {
      element.addEventListener(type, mark, { passive: true });
    }
    return () => {
      for (const type of ["wheel", "touchmove", "keydown", "pointerdown"]) element.removeEventListener(type, mark);
      for (const type of ["wheel", "touchmove"]) element.removeEventListener(type, wander);
      window.clearTimeout(save.current);
      void getSync().push();
    };
  }, [pdf, paged]);

  const jump = useCallback(
    (target: number) => {
      setFollowing(false);
      const clamped = Math.min(Math.max(1, Math.round(target)), Math.max(1, total));
      moved.current = true;
      wanted.current = clamped;
      scrollToPage(clamped);
      // Already on screen beside its neighbour: nothing scrolls, so say which page it is now.
      onScroll();
    },
    [scrollToPage, total, onScroll],
  );

  /** Where the reader was before a jump they asked for. */
  const { back, leaving, forget } = useWayBack<number>((from) => from === page);
  // Opened at something a search of the library found: it is marked, and the way back is to where they had read to.
  useEffect(() => {
    if (!words || !startAt?.found || !startAt.href) return;
    const number = numberOf(startAt.href);
    const { match } = startAt.found;
    const from = cameFrom && pageFromLocator(cameFrom, total);
    if (from && from !== number) leaving(from);
    let alive = true;
    void Promise.resolve(words.text(startAt.href)).then((text) => {
      const expression = pattern(match);
      const places = expression ? findAll(text, expression, 200) : [];
      // The server's letters are not counted quite as they are here: the nearest is the one.
      const place = places.sort((a, b) => Math.abs(a.index - startAt.offset!) - Math.abs(b.index - startAt.offset!))[0];
      if (!alive || !place || number === null) return;
      const rects = words.boxes(startAt.href!, place.index, place.index + place.length) as Rect[];
      setShownHit({ ...startAt.found!, chapter: `Page ${number}`, locator: pdfHighlightLocator(number, total, match, rects, sizes[number - 1] ?? { width: 1, height: 1 }) });
    });
    return () => {
      alive = false;
    };
    // Once, when the book has opened.
  }, [words]);
  const visit = (target: number) => {
    leaving(pageRef.current);
    jump(target);
  };

  /** Turns to the next or previous page, or pair of pages, or a screenful along the long scroll. */
  const turn = useCallback(
    (way: 1 | -1) => {
      const at = rows.findIndex((row) => row.includes(pageRef.current));
      const next = rows[at + way];
      if (!next) return;
      if (paged) turned.current = way;
      jump(next[0]!);
    },
    [jump, paged, rows],
  );
  /** The way the page now being shown was turned to, until it has been brought in. */
  const turned = useRef<1 | -1 | 0>(0);
  const rowOnShow = () => scroller.current?.querySelector<HTMLElement>('.pdf-row:not([data-away="true"])') ?? null;
  useLayoutEffect(() => {
    const down = readerPrefs.get().turnsDown;
    if (turned.current) glideIn(rowOnShow(), leftwards && !down ? (turned.current === 1 ? -1 : 1) : turned.current, down);
    turned.current = 0;
  }, [page, leftwards]);
  // A swipe turns the page, unless the page is zoomed in and is being moved about instead.
  const touch = useRef<{ x: number; y: number; at: number } | null>(null);
  const swiped = useRef(0);
  const wheeled = useRef(0);
  const roomy = () => {
    // A page still gliding into place reaches past the edge, but there is nothing there to scroll to.
    if (zoom === "page") return true;
    const box = scroller.current;
    return !box || (box.scrollWidth <= box.clientWidth + 2 && box.scrollHeight <= box.clientHeight + 2);
  };

  // Bring the picked search result to the middle of the screen.
  useEffect(() => {
    if (!shownHit) return;
    const timer = window.setTimeout(() => {
      scroller.current?.querySelector(".pdf-found")?.scrollIntoView({ block: "center" });
    }, 50);
    return () => window.clearTimeout(timer);
  }, [shownHit]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setPanel("search");
        return;
      }
      if (event.key === "Escape") {
        setPanel(null);
        setShownHit(null);
        setActiveId(null);
        setNoteId(null);
        return;
      }
      if ((event.target as HTMLElement).closest("input, select, textarea, [role=dialog]")) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const letter = event.key.toLowerCase();
      if (letter === "c" || letter === "d" || letter === "/") {
        event.preventDefault();
        setPanel(letter === "c" ? "contents" : letter === "d" ? "settings" : "search");
      } else if (letter === "b") {
        event.preventDefault();
        bookmarkKey.current();
      } else if (letter === "m") {
        event.preventDefault();
        const bar = document.querySelector<HTMLElement>(".reader-bar.top");
        if (bar?.contains(document.activeElement)) {
          setChrome(false);
          (document.activeElement as HTMLElement).blur();
        } else {
          setChrome(true);
          window.setTimeout(() => bar?.querySelector<HTMLElement>("button")?.focus(), 60);
        }
      } else if (letter === "r") {
        aids.set((all) => ({ ...all, ruler: !all.ruler }));
      } else if (letter === "h" || letter === "s") {
        event.preventDefault();
        aidKey.current(letter === "h" ? "hands" : "speed");
      } else if (rulerKey(event)) {
        // The ruler has moved.
      } else if (letter === "l") {
        listenKey.current();
      } else if (letter === "p") {
        voiceKey.current();
      } else if (event.key === "ArrowRight") {
        if (paged) turn(right);
        else jump(pageRef.current + right);
      } else if (event.key === "ArrowLeft") {
        if (paged) turn(left);
        else jump(pageRef.current + left);
      } else if (paged && ["PageDown", "PageUp", " "].includes(event.key)) {
        // On a button, Space presses that button.
        if (event.key === " " && (event.target as HTMLElement).closest("button, a, summary")) return;
        event.preventDefault();
        turn(event.key === "PageUp" || (event.key === " " && event.shiftKey) ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [jump, paged, turn, left, right]);

  // ------------------------------------------------- another device moved
  useEffect(() => {
    const gate = new OfferGate(`remote-${edition.id}`);
    const stop = getSync().onRemote(edition.id, (row) => {
      const target = pageFromLocator(row, total);
      if (!target || row.finished || target === pageRef.current) return;
      gate.offer(row.device_id, {
        title: `Jump to page ${target}?`,
        detail: offerDetail(target > pageRef.current, "read"),
        jump: () => scrollToPage(target),
      });
    });
    return () => {
      stop();
      gate.close();
    };
  }, [edition.id, total, scrollToPage]);

  // -------------------------------------------------------------- drawing
  const measured = useCallback((index: number, size: Size) => {
    setSizes((all) => {
      const known = all[index];
      if (!known || (Math.abs(known.width - size.width) < 0.5 && Math.abs(known.height - size.height) < 0.5)) return all;
      const next = [...all];
      next[index] = size;
      return next;
    });
  }, []);

  const outlineIndex = useMemo(() => {
    let best = -1;
    outline.forEach((entry, index) => {
      if (entry.page <= page) best = index;
    });
    return best;
  }, [outline, page]);

  const annotations = useAnnotations(edition.id);
  const bookmark = annotations.find(
    (annotation) => annotation.kind === "bookmark" && pageFromLocator(asRow(annotation.locator), total) === page,
  );
  const highlights = useMemo(() => annotations.filter((annotation) => annotation.kind !== "bookmark"), [annotations]);
  /** Text selected on a page and not yet highlighted. */
  const [selected, setSelected] = useState<{ page: number; text: string; rects: Rect[] } | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [noteId, setNoteId] = useState<string | null>(null);
  const active = highlights.find((annotation) => annotation.id === activeId);
  const noted = highlights.find((annotation) => annotation.id === noteId);

  // Selected text becomes a page number, the words, and boxes on that page.
  useEffect(() => {
    let timer = 0;
    const read = () => {
      const selection = window.getSelection();
      const range = selection && !selection.isCollapsed && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
      const from = range?.startContainer;
      const box = (from instanceof Element ? from : from?.parentElement)?.closest<HTMLElement>(".pdf-page");
      const text = selection?.toString().replace(/\s+/g, " ").trim() ?? "";
      if (!range || !box || !text || !scroller.current?.contains(box)) return setSelected(null);
      const frame = box.getBoundingClientRect();
      const rects = mergeRects(
        [...range.getClientRects()]
          // A selection can run on to the next page; the highlight stays on the page it starts on.
          .filter((rect) => rect.bottom > frame.top && rect.top < frame.bottom && rect.width > 0.5)
          .map((rect): Rect => [
            (rect.left - frame.left) / frame.width,
            (rect.top - frame.top) / frame.height,
            rect.width / frame.width,
            rect.height / frame.height,
          ]),
      );
      if (rects.length === 0) return setSelected(null);
      setActiveId(null);
      setSelected({ page: Number(box.dataset.page), text, rects });
    };
    const onChange = () => {
      window.clearTimeout(timer);
      // Wait for the selection to settle while it is being dragged out.
      timer = window.setTimeout(read, 250);
    };
    document.addEventListener("selectionchange", onChange);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("selectionchange", onChange);
    };
  }, []);

  const highlight = (color: Color): string | null => {
    if (!selected) return null;
    const id = createAnnotation({
      edition_id: edition.id,
      kind: "highlight",
      color,
      locator: pdfHighlightLocator(
        selected.page,
        total,
        selected.text,
        selected.rects,
        sizes[selected.page - 1] ?? sizes[0] ?? { width: 612, height: 792 },
      ),
    });
    window.getSelection()?.removeAllRanges();
    setSelected(null);
    return id;
  };

  /** The highlight under a point on the screen, if any. */
  const highlightAt = (x: number, y: number): Annotation | undefined => {
    for (const box of scroller.current?.querySelectorAll<HTMLElement>(".pdf-page") ?? []) {
      const frame = box.getBoundingClientRect();
      if (y < frame.top || y > frame.bottom || x < frame.left || x > frame.right) continue;
      const px = (x - frame.left) / frame.width;
      const py = (y - frame.top) / frame.height;
      const number = Number(box.dataset.page);
      return highlights.find(
        (annotation) =>
          pageFromLocator(asRow(annotation.locator), total) === number &&
          rectsOf(annotation.locator, sizes[number - 1]).some(
            ([rx, ry, rw, rh]) => px >= rx && px <= rx + rw && py >= ry && py <= ry + rh,
          ),
      );
    }
    return undefined;
  };

  const toggleBookmark = () => {
    if (bookmark) return deleteAnnotation(bookmark, true);
    createAnnotation({
      edition_id: edition.id,
      kind: "bookmark",
      locator: { ...pdfLocator(page, total), title: `Page ${page}` },
    });
  };
  bookmarkKey.current = toggleBookmark;
  /** The page on screen, as a place in the text: a PDF's map counts in pages. */
  const readingPlace = () => ({ href: `page=${page}`, progression: 0, until: 1, percent: total > 0 ? (page - 1) / total : 0 });
  const listenInstead = () => {
    if (pair) switchToListening(pair, readingPlace());
  };
  listenKey.current = listenInstead;
  /** Plays the audiobook from the top of this page, staying in the book. */
  const readAloud = () => {
    setAid(null);
    if (speech) {
      if (speech.speaker.state.get().status !== "off") return speech.speaker.toggle();
      pause();
      setFollowing(true);
      followed.current = performance.now();
      void speech.speaker.start(`page=${page}`, 0);
      return setChrome(false);
    }
    if (!pair) return;
    if (playingNow(pair.audioId)) return pause();
    const ms = audioPlace(pair, readingPlace());
    if (ms === null) return void showToast({ title: "No audio for this part", detail: "This part of the book is not in the audiobook." });
    setFollowing(true);
    // Its first moments belong to this page; do not hunt for the sentence before it.
    followed.current = performance.now();
    void listenFrom(pair.audioId, ms);
    setMissed(null);
    setChrome(false);
  };
  voiceKey.current = readAloud;
  const shownPages = () => (two ? (rows.find((row) => row.includes(pageRef.current)) ?? [pageRef.current]) : [pageRef.current]);
  const startAid = (wanted: "hands" | "speed") => {
    if (aid === wanted) return setAid(null);
    // One voice, or one pace, at a time.
    if (playingNow(pair?.audioId ?? "")) pause();
    speech?.speaker.stop();
    setPanel(null);
    setChrome(false);
    setAid(wanted);
  };
  aidKey.current = startAid;
  /** How much there is to read on the page or pair of pages on show. */
  const [pageChars, setPageChars] = useState<number | null>(null);
  const onShow = shownPages().join(" ");
  useEffect(() => {
    if (aid !== "hands" || !words) return;
    let alive = true;
    setPageChars(null);
    void Promise.all(onShow.split(" ").map((number) => words.text(`page=${number}`))).then(
      // A page that is a picture is looked at for a while.
      (texts) => alive && setPageChars(texts.reduce((sum, text) => sum + text.length, 0) || 600),
      () => alive && setPageChars(600),
    );
    return () => {
      alive = false;
    };
  }, [aid, words, onShow]);
  /** Scrolls the long strip; false when it is at its foot. */
  const scrollOn = (pixels: number): boolean => {
    const box = scroller.current;
    if (!box) return true;
    const before = box.scrollTop;
    moved.current = true;
    box.scrollBy({ top: pixels, behavior: "instant" });
    readingActivity();
    return Math.abs(box.scrollTop - before) >= 0.5;
  };
  const viewHeight = () => scroller.current?.clientHeight ?? 0;
  const goWithVoice = (sentence: Sentence) => {
    const target = Number(sentence.href.replace("page=", ""));
    if (!target || shownPages().includes(target)) return;
    followed.current = performance.now();
    // Listening along is reading: the place is kept.
    moved.current = true;
    scrollToPage(target);
  };
  const onVoice = (sentence: Sentence | null) => {
    setVoice((before) => (before?.href === sentence?.href && before?.from === sentence?.from && before?.to === sentence?.to ? before : sentence));
    if (!sentence || performance.now() - followed.current < 1200) return;
    if (following) goWithVoice(sentence);
    // Back on the voice's own page: go along with it again.
    else if (shownPages().includes(Number(sentence.href.replace("page=", "")))) setFollowing(true);
  };
  const returnToVoice = () => {
    setFollowing(true);
    if (voice) goWithVoice(voice);
  };
  const commitScrub = () => {
    if (scrub === null) return;
    visit(scrub);
    setScrub(null);
  };

  /** What is washed with colour on each page: what was missed, and over it what is being said. */
  const washes = useMemo(() => {
    const map = pair?.exact?.map;
    const marks: PageWash[] = [];
    if (speech && voice) return [{ kind: "voice" as const, href: voice.href, boxes: speech.source.boxes(voice.href, voice.from, voice.to) }];
    if (!map) return marks;
    if (missed) for (const passage of heardBetween(map, missed.startMs, missed.endMs)) marks.push({ kind: "missed", href: passage.href, boxes: boxesOf(map, passage) });
    if (voice) marks.push({ kind: "voice", href: voice.href, boxes: boxesOf(map, voice) });
    return marks;
  }, [pair, missed, voice, speech]);

  /** Where this is in the book, for who is who and what happened: a page counts as read when it is on show. */
  const chapterPage = outline[outlineIndex]?.page;
  const here = useMemo(
    (): Here | null =>
      total === 0
        ? null
        : {
            page: { href: `page=${page}`, progression: 0 },
            end: { href: `page=${page}`, progression: 1 },
            chapter: chapterPage ? { href: `page=${chapterPage}`, progression: 0 } : undefined,
          },
    [page, total, chapterPage],
  );
  const companion = useCompanion({
    beside: aboutBeside,
    onBeside: keepAbout,
    work,
    editionId: edition.id,
    here,
    label: (spot) => (numberOf(spot.href) ? `Page ${numberOf(spot.href)}` : null),
    onGo: (spot) => {
      visit(numberOf(spot.href) ?? page);
      setPanel(null);
      setChrome(false);
    },
  });
  const whoIsSelected = selected ? companion.whoIs(selected.text) : undefined;

  if (failure) {
    return (
      <div className="centered">
        <div className="stack">
          <h2>{failure}</h2>
        </div>
      </div>
    );
  }

  const contents: ContentsProps = {
    entries: outline.map((entry, index) => ({
            title: entry.title,
            level: entry.level,
            current: index === outlineIndex,
            key: `${index}-${entry.page}`,
            page: entry.page,
          })),
    onClose: () => setPanel(null),
    marks: {
            all: annotations,
            order: (annotation) => pageFromLocator(asRow(annotation.locator), total) ?? 0,
            onPick: (annotation) => {
              visit(pageFromLocator(asRow(annotation.locator), total) ?? page);
              setPanel(null);
            },
          },
    pages:
            pdf && (
              <Thumbnails
                pdf={pdf}
                sizes={sizes}
                current={page}
                marked={new Set(annotations.map((annotation) => pageFromLocator(asRow(annotation.locator), total) ?? 0))}
                onPick={(number) => {
                  visit(number);
                  setPanel(null);
                }}
              />
            ),
    onPick: (index: number) => {
            visit(outline[index]!.page);
            setPanel(null);
          },
  };

  const darkPages = prefs.pdfDarkPages && theme.dark;

  return (
    <div className="reader" {...themeProps(theme)} data-dark-pages={darkPages} data-chrome={chrome} data-beside={beside === true} data-about={companion.docked}>
      <WarmPage />
      {beside && <ContentsBeside {...contents} />}
      {companion.side}
      <ReaderTop
        title={work.title}
        visible={chrome}
        onContents={() => (beside ? keepBeside(false) : setPanel("contents"))}
        onSettings={() => setPanel("settings")}
        onSearch={total > 0 ? () => setPanel("search") : undefined}
        mode={pair && <ModeSwitch mode="read" onSwitch={listenInstead} />}
      >
        {companion.button}
        {total > 0 && (
          <label className="page-jump">
            <span className="visually-hidden">Page</span>
            <input
              key={page}
              inputMode="numeric"
              defaultValue={page}
              aria-label="Go to page"
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  visit(Number(event.currentTarget.value) || page);
                  event.currentTarget.blur();
                }
              }}
              onBlur={(event) => {
                event.currentTarget.value = String(pageRef.current);
              }}
            />
            <span className="of">of {total}</span>
          </label>
        )}
        {total > 0 && (
          <button
            className="icon-button"
            aria-label={bookmark ? "Remove bookmark" : "Bookmark this page"}
            aria-pressed={bookmark !== undefined}
            onClick={toggleBookmark}
          >
            <BookmarkIcon filled={bookmark !== undefined} />
          </button>
        )}
      </ReaderTop>

      <div className="reader-stage" style={{ padding: 0 }}>
        <div
          className="pdf-scroll"
          data-paged={paged}
          data-leftwards={leftwards || undefined}
          data-whole={paged && zoom === "page"}
          ref={scroller}
          onScroll={onScroll}
          onTouchStart={(event) => {
            const finger = event.touches[0];
            touch.current = paged && event.touches.length === 1 && finger && roomy() ? { x: finger.clientX, y: finger.clientY, at: Date.now() } : null;
          }}
          onTouchMove={(event) => {
            const from = touch.current;
            const finger = event.touches[0];
            const row = rowOnShow();
            if (!from || !finger || !row || !glides()) return;
            if (event.touches.length > 1 || window.getSelection()?.toString()) {
              touch.current = null;
              return settleBack(row);
            }
            // The page goes with the finger, the way pages are turned.
            row.style.translate = prefs.turnsDown ? `0px ${finger.clientY - from.y}px` : `${finger.clientX - from.x}px 0px`;
          }}
          onTouchCancel={() => {
            touch.current = null;
            const row = rowOnShow();
            if (row) settleBack(row);
          }}
          onTouchEnd={(event) => {
            const from = touch.current;
            const finger = event.changedTouches[0];
            touch.current = null;
            const row = rowOnShow();
            const at = rows.findIndex((each) => each.includes(pageRef.current));
            const swipe = from && finger ? swipeWay(finger.clientX - from.x, finger.clientY - from.y, Date.now() - from.at, prefs.turnsDown) : 0;
            const way = swipe === 0 || prefs.turnsDown ? swipe : swipe === 1 ? right : left;
            if (row && way && rows[at + way]) row.style.translate = "";
            else if (row) settleBack(row);
            if (!from || !finger || window.getSelection()?.toString()) return;
            if (!way) return;
            swiped.current = Date.now();
            moved.current = true;
            setChrome(false);
            turn(way);
          }}
          onWheel={(event) => {
            if (!paged || event.ctrlKey || !roomy()) return;
            const way = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX * right : event.deltaY;
            // One flick of a wheel or trackpad is many events; it turns one page.
            const quiet = Date.now() - wheeled.current;
            if (Math.abs(way) < 8 || quiet < 350) return;
            wheeled.current = Date.now();
            turn(way > 0 ? 1 : -1);
          }}
          onClick={(event) => {
            if (window.getSelection()?.toString() || Date.now() - swiped.current < 500) return;
            if ((event.target as HTMLElement).closest("a")) return;
            if (shownHit) setShownHit(null);
            const tapped = highlightAt(event.clientX, event.clientY);
            if (tapped) return setActiveId(tapped.id);
            // With a highlight's bar up, a tap on the page only puts it away.
            if (active) return setActiveId(null);
            const box = event.currentTarget.getBoundingClientRect();
            const across = (event.clientX - box.left) / box.width;
            if (paged && (across < 0.2 || across > 0.8)) {
              setChrome(false);
              return turn(across < 0.5 ? left : right);
            }
            setChrome((shown) => !shown);
          }}
          tabIndex={0}
          aria-label={`${work.title}, pages`}
        >
          {!pdf || !pdfjs ? (
            <div className="reader-loading">
              <div className="spinner" role="progressbar" aria-label="Opening the PDF" />
            </div>
          ) : (
            <Pages
              rows={rows}
              only={paged ? page : null}
              pdf={pdf}
              pdfjs={pdfjs}
              sizes={sizes}
              scale={scale}
              root={scroller}
              scan={scan}
              onMeasured={measured}
              onInk={inked}
              trimOf={trimOf}
              highlights={highlights}
              total={total}
              found={shownHit}
              washes={washes}
              editionId={edition.id}
            />
          )}
        </div>
        {total > 0 && (
          <Ruler page={paged ? String(page) : "scroll"} onPast={(way) => (paged ? turn(way) : void scrollOn(way * Math.max(80, viewHeight() - 1.5 * aids.get().rulerHeight)))} />
        )}
        {total > 0 && <Corner folded={bookmark !== undefined} onToggle={toggleBookmark} />}
      </div>
      <footer className="reader-foot over" aria-hidden={chrome}>
        <span>{outline[outlineIndex]?.title ?? ""}</span>
        <span>{total > 0 ? `Page ${page} of ${total}` : ""}</span>
      </footer>
      {back !== null && panel === null && !selected && !active && !noted && (
        <WayBack
          page={back}
          raised={chrome}
          colours={inBookColours}
          onBack={() => {
            forget();
            jump(back);
          }}
          onStay={forget}
        />
      )}

      {missed && pair && (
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
      {speech && <AloudBar speaker={speech.speaker} language={speech.source.language} following={following} onVoice={onVoice} onReturn={returnToVoice} />}
      {aid === "hands" && (
        <HandsFree
          page={paged ? String(page) : "scroll"}
          // In the long scroll, what counts is what one screenful holds.
          chars={pageChars === null || paged ? pageChars : pageChars * (viewHeight() / Math.max(1, (shownSize(page)?.height ?? 1) * scale))}
          scroll={paged ? null : scrollOn}
          view={viewHeight}
          onNext={() => {
            if (!paged || rows.at(-1)?.includes(pageRef.current)) return false;
            turn(1);
            return true;
          }}
          waiting={panel !== null || companion.isOpen || selected !== null || active !== undefined || noted !== undefined || card !== null}
          onClose={() => setAid(null)}
        />
      )}
      {aid === "speed" && words && (
        <SpeedReader
          hrefs={words.hrefs}
          text={words.text}
          start={{ href: `page=${page}`, offset: 0 }}
          label={(href) => `Page ${numberOf(href)} of ${total}`}
          onClose={(place) => {
            setAid(null);
            jump(numberOf(place.href) ?? page);
          }}
        />
      )}
      {pair && !speech && (
        <VoiceBar pair={pair} following={following} onVoice={onVoice} onReturn={returnToVoice} />
      )}

      {total > 0 && (
        <div className="reader-bar bottom glass" {...inBookColours} data-visible={chrome && !selected && !active} inert={!chrome || Boolean(selected || active)}>
          {(speech || (pair && !pair.differs)) && (
            <button className="aloud" aria-label="Listen from this page" title="Listen from this page (P)" onClick={readAloud}>
              <i>
                <PlayIcon />
              </i>
              <span>Listen from this page</span>
            </button>
          )}
          <button className="button small" onClick={() => turn(-1)} aria-label="Previous page">
            ‹
          </button>
          <div className="reader-progress">
            <input
              type="range"
              aria-label="Position in the book"
              aria-valuetext={`Page ${scrub ?? page} of ${total}`}
              min={1}
              max={total}
              step={1}
              value={scrub ?? page}
              style={{ "--fill": `${(((scrub ?? page) - 1) / Math.max(1, total - 1)) * 100}%` } as React.CSSProperties}
              onChange={(event) => setScrub(Number(event.target.value))}
              onPointerUp={commitScrub}
              onKeyUp={commitScrub}
              onBlur={commitScrub}
            />
            <p>
              <span>
                Page {scrub ?? page} of {total}
              </span>
              <span>{outline[outlineIndex]?.title ?? `${Math.round(((page - 1) / total) * 100)}%`}</span>
            </p>
          </div>
          <button className="button small" onClick={() => turn(1)} aria-label="Next page">
            ›
          </button>
        </div>
      )}

      {panel === "contents" && !beside && <Contents {...contents} />}
      {panel === "settings" && <SettingsPanel kind="pdf" onClose={() => setPanel(null)} onHandsFree={() => startAid("hands")} onSpeedRead={() => startAid("speed")} />}
      {panel === "search" && (
        <SearchPanel
          search={searchIn}
          state={search}
          onState={setSearch}
          onClose={() => setPanel(null)}
          onPick={(hit) => {
            visit(pageFromLocator(asRow(hit.locator), total) ?? page);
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
              window.getSelection()?.removeAllRanges();
              setSelected(null);
            })
          }
          onColor={highlight}
          onNote={() => setNoteId(highlight("yellow"))}
          onCopy={() => {
            document.execCommand("copy");
            window.getSelection()?.removeAllRanges();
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
}

/** A locator dressed as a saved position, to read its page. */
function asRow(locator: LocatorJson): ProgressRow {
  return { edition_id: "", locator, percent: 0, finished: false, updated_at: 0 };
}

interface PageWash {
  kind: "voice" | "missed";
  /** The page, as the map calls it. */
  href: string;
  boxes: Box[];
}

interface PagesProps {
  /** The pages of each row: one, or two side by side. */
  rows: number[][];
  /** Turning pages: the page to show, with its row and the ones either side ready and out of sight. */
  only: number | null;
  pdf: PDFDocumentProxy;
  pdfjs: typeof import("pdfjs-dist");
  sizes: Size[];
  scale: number;
  root: React.RefObject<HTMLDivElement | null>;
  scan: Scan | null;
  onMeasured: (index: number, size: Size) => void;
  /** Told where the printing is on a page that has been drawn. */
  onInk: (page: number, ink: Trim | null) => void;
  /** The part of a page to show. */
  trimOf: (page: number) => Trim;
  highlights: Annotation[];
  total: number;
  /** A search result to outline on its page. */
  found: Hit | null;
  washes: PageWash[];
  editionId: string;
}

/** Every page as a box of the right size; the ones near the screen are drawn. */
function Pages({ rows, only, pdf, pdfjs, sizes, scale, root, scan, onMeasured, onInk, trimOf, highlights, total, found, washes, editionId }: PagesProps) {
  const ink = useInk(editionId);
  const foundPage = found ? pageFromLocator(asRow(found.locator), total) : null;
  const byPage = useMemo(() => {
    const pages = new Map<number, Annotation[]>();
    for (const annotation of highlights) {
      const number = pageFromLocator(asRow(annotation.locator), total);
      if (number === null) continue;
      pages.set(number, [...(pages.get(number) ?? []), annotation]);
    }
    return pages;
  }, [highlights, total]);
  const [near, setNear] = useState<number[]>([]);
  const boxes = useRef(new Map<number, HTMLDivElement>());

  useEffect(() => {
    if (only !== null) return;
    const visible = new Set<number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const number = Number((entry.target as HTMLElement).dataset.page);
          if (entry.isIntersecting) visible.add(number);
          else visible.delete(number);
        }
        setNear([...visible].sort((a, b) => a - b).slice(0, MAX_DRAWN));
      },
      { root: root.current, rootMargin: "120% 0px" },
    );
    for (const box of boxes.current.values()) observer.observe(box);
    return () => observer.disconnect();
  }, [root, sizes.length, only === null]);

  const at = only === null ? -1 : rows.findIndex((row) => row.includes(only));
  const kept = only === null ? rows : rows.slice(Math.max(0, at - 1), at + 2);

  return (
    <>
      {kept.map((row) => (
        <div className="pdf-row" key={row[0]} style={{ gap: GUTTER }} data-away={only !== null && !row.includes(only)}>
          {row.map((number) => {
        const index = number - 1;
        const size = sizes[index]!;
        const trim = trimOf(number);
        const [across, down] = [Math.floor(size.width * scale), Math.floor(size.height * scale)];
        return (
          <div
            key={number}
            className="pdf-trim"
            data-trimmed={trim !== WHOLE}
            style={{ width: Math.floor(across * (trim.right - trim.left)), height: Math.floor(down * (trim.bottom - trim.top)) }}
          >
          <div
            className="pdf-page"
            data-page={number}
            ref={(element) => {
              if (element) boxes.current.set(number, element);
              else boxes.current.delete(number);
            }}
            style={{ width: across, height: down, marginLeft: -Math.round(across * trim.left), marginTop: -Math.round(down * trim.top) }}
          >
            {(only !== null || near.includes(number)) && (
              <>
                <PageCanvas pdf={pdf} pdfjs={pdfjs} number={number} scale={scale} onMeasured={onMeasured} onInk={onInk} />
                {scan?.has(number) && <ScanLayer lines={scan.get(number)!} scale={scale} height={size.height} width={size.width} />}
              </>
            )}
            {ink.has(index) && (
              // Handwriting made with a Pencil on another device, as the picture that device sent.
              <img
                className="pdf-ink"
                alt="Handwritten notes on this page"
                loading="lazy"
                src={getApi().mediaUrl(`/editions/${editionId}/ink/${index}/preview?v=${ink.get(index)!.updated_at}`)}
                onError={(event) => {
                  // No connection, or the drawing has just gone: the page is shown without it.
                  event.currentTarget.hidden = true;
                }}
              />
            )}
            {byPage.get(number)?.map((annotation) =>
              rectsOf(annotation.locator, size).map(([x, y, width, height], index) => (
                <i
                  key={`${annotation.id}-${index}`}
                  className="pdf-mark"
                  data-noted={Boolean(annotation.text)}
                  style={{
                    left: `${x * 100}%`,
                    top: `${y * 100}%`,
                    width: `${width * 100}%`,
                    height: `${height * 100}%`,
                    background: tint(annotation.color),
                  }}
                />
              )),
            )}
            {washes
              .filter((wash) => wash.href === `page=${number}`)
              .flatMap((wash) =>
                wash.boxes.map(([x, y, width, height], index) => (
                  <i
                    key={`${wash.kind}-${index}`}
                    className="pdf-wash"
                    data-kind={wash.kind}
                    style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` }}
                  />
                )),
              )}
            {found &&
              foundPage === number &&
              rectsOf(found.locator, size).map(([x, y, width, height], index) => (
                <i
                  key={`found-${index}`}
                  className="pdf-found"
                  style={{
                    left: `${x * 100}%`,
                    top: `${y * 100}%`,
                    width: `${width * 100}%`,
                    height: `${height * 100}%`,
                  }}
                />
              ))}
          </div>
          </div>
        );
          })}
        </div>
      ))}
    </>
  );
}

interface ThumbnailsProps {
  pdf: PDFDocumentProxy;
  sizes: Size[];
  current: number;
  /** Pages with a bookmark, highlight or note. */
  marked: Set<number>;
  onPick: (page: number) => void;
}

const THUMB_WIDTH = 96;

/** A small picture of every page, to find a place by its look. Each is drawn when it comes into view. */
function Thumbnails({ pdf, sizes, current, marked, onPick }: ThumbnailsProps) {
  const list = useRef<HTMLOListElement>(null);
  const [seen, setSeen] = useState<Set<number>>(new Set());

  useEffect(() => {
    const element = list.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const shown = entries.filter((entry) => entry.isIntersecting).map((entry) => Number((entry.target as HTMLElement).dataset.thumb));
        if (shown.length > 0) setSeen((before) => new Set([...before, ...shown]));
      },
      { root: element.closest(".drawer"), rootMargin: "60% 0px" },
    );
    for (const item of element.children) observer.observe(item);
    element.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "center" });
    return () => observer.disconnect();
    // Where the reader was when the drawer opened is where the list opens; it does not chase the page after that.
  }, [sizes.length]);

  return (
    <ol className="pdf-thumbs" ref={list} aria-label="Pages">
      {sizes.map((size, index) => {
        const number = index + 1;
        return (
          <li key={number} data-thumb={number}>
            <button aria-label={`Page ${number}`} aria-current={number === current} onClick={() => onPick(number)}>
              <span className="pdf-thumb" style={{ aspectRatio: `${size.width} / ${size.height}` }}>
                {seen.has(number) && <Thumb pdf={pdf} number={number} />}
                {marked.has(number) && <i aria-hidden="true" />}
              </span>
              <small aria-hidden="true">{number}</small>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function Thumb({ pdf, number }: { pdf: PDFDocumentProxy; number: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let alive = true;
    let task: RenderTask | null = null;
    (async () => {
      try {
        const page = await pdf.getPage(number);
        const target = canvas.current;
        if (!alive || !target) return;
        const density = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: (THUMB_WIDTH * density) / page.getViewport({ scale: 1 }).width });
        target.width = Math.floor(viewport.width);
        target.height = Math.floor(viewport.height);
        task = page.render({ canvas: target, viewport });
        await task.promise;
      } catch (error) {
        if ((error as Error)?.name !== "RenderingCancelledException" && alive) console.warn(error);
      }
    })();
    return () => {
      alive = false;
      task?.cancel();
    };
  }, [pdf, number]);
  return <canvas ref={canvas} aria-hidden="true" />;
}

interface CanvasProps {
  pdf: PDFDocumentProxy;
  pdfjs: typeof import("pdfjs-dist");
  number: number;
  scale: number;
  onMeasured: (index: number, size: Size) => void;
  onInk: (page: number, ink: Trim | null) => void;
}

/** How wide a picture is big enough to see where the printing is. */
const LOOK = 160;
function lookAt(page: HTMLCanvasElement): Trim | null {
  let small = page;
  if (page.width > LOOK * 1.5) {
    small = document.createElement("canvas");
    small.width = LOOK;
    small.height = Math.max(16, Math.round((LOOK * page.height) / page.width));
    small.getContext("2d")!.drawImage(page, 0, 0, small.width, small.height);
  }
  return inkOf(small.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, small.width, small.height).data, small.width, small.height);
}

let ruler: CanvasRenderingContext2D | null = null;

/** The words read off a scanned page, unseen over their picture, to be selected like any others. */
function ScanLayer({ lines, scale, width, height }: { lines: ScanLine[]; scale: number; width: number; height: number }) {
  const fits = useMemo(() => {
    ruler ??= document.createElement("canvas").getContext("2d");
    return lines.map(([text, , , across, down]) => {
      if (!ruler) return 1;
      ruler.font = `${down * height}px serif`;
      return (across * width) / (ruler.measureText(text).width || 1);
    });
  }, [lines, width, height]);
  return (
    <div className="textLayer scanned" style={{ "--total-scale-factor": scale } as React.CSSProperties}>
      {lines.map(([text, x, y, , down], index) => (
        <Fragment key={index}>
          <span
            style={
              { left: `${x * 100}%`, top: `${y * 100}%`, fontFamily: "serif", "--font-height": `${down * height}px`, "--scale-x": fits[index] } as React.CSSProperties
            }
          >
            {text}
          </span>
          <br />
        </Fragment>
      ))}
    </div>
  );
}

function PageCanvas({ pdf, pdfjs, number, scale, onMeasured, onInk }: CanvasProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    let task: RenderTask | null = null;
    let layer: InstanceType<typeof pdfjs.TextLayer> | null = null;
    (async () => {
      try {
        const page = await pdf.getPage(number);
        if (!alive || !canvas.current || !text.current) return;
        const base = page.getViewport({ scale: 1 });
        onMeasured(number - 1, { width: base.width, height: base.height });
        const viewport = page.getViewport({ scale });
        // Sharp on high-density screens, without asking for absurd canvases.
        const density = Math.min(window.devicePixelRatio || 1, 3, Math.sqrt(16_000_000 / (viewport.width * viewport.height)));
        const target = canvas.current;
        target.width = Math.floor(viewport.width * density);
        target.height = Math.floor(viewport.height * density);
        task = page.render({
          canvas: target,
          viewport,
          transform: density === 1 ? undefined : [density, 0, 0, density, 0, 0],
        });
        await task.promise;
        if (!alive || !text.current) return;
        onInk(number, lookAt(target));
        text.current.replaceChildren();
        text.current.style.setProperty("--total-scale-factor", String(scale));
        layer = new pdfjs.TextLayer({
          textContentSource: page.streamTextContent(),
          container: text.current,
          viewport,
        });
        await layer.render();
      } catch (error) {
        if ((error as Error)?.name !== "RenderingCancelledException" && alive) console.warn(error);
      }
    })();
    return () => {
      alive = false;
      task?.cancel();
      layer?.cancel();
    };
  }, [pdf, pdfjs, number, scale, onMeasured, onInk]);

  return (
    <>
      <canvas ref={canvas} role="img" aria-label={`Page ${number}`} />
      <div className="textLayer" ref={text} />
    </>
  );
}
