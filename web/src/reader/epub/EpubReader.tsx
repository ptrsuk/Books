import { EpubNavigator, EpubPreferences, type EpubNavigatorListeners } from "@readium/navigator";
import { Locator } from "@readium/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Edition, ProgressRow, Work } from "../../api/types";
import { getSync } from "../../sync";
import { dismissToastsWithKey, showToast } from "../../ui/toasts";
import { Contents, ReaderTop, themeProps } from "../Chrome";
import { resolveTheme, toReadium, useReaderPrefs } from "../prefs";
import { SettingsPanel } from "../SettingsPanel";
import { useDark } from "../useSystemDark";
import type { OpenBook } from "./book";
import { splitFragment } from "./paths";

interface Props {
  work: Work;
  edition: Edition;
  book: OpenBook;
  start: ProgressRow | undefined;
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

export function EpubReader({ work, edition, book, start }: Props) {
  const prefs = useReaderPrefs();
  const theme = resolveTheme(prefs.theme, useDark());
  const stage = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const navigator = useRef<EpubNavigator | null>(null);
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [locator, setLocator] = useState<Locator | undefined>(() => startLocator(book, start));
  const [chrome, setChrome] = useState(true);
  const [panel, setPanel] = useState<"contents" | "settings" | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  /** The contents entry on screen, as Readium reports it. */
  const [section, setSection] = useState<string | null>(null);
  /** True while moving to a position that came from another device. */
  const adopting = useRef(false);

  const total = book.positions.length;
  const fixedLayout = book.publication.metadata.effectiveLayout === "fixed";
  const readium = useMemo(() => toReadium(prefs, theme), [prefs, theme]);
  const readiumRef = useRef(readium);
  readiumRef.current = readium;

  const turn = useCallback((direction: 1 | -1) => {
    const nav = navigator.current;
    if (!nav) return;
    if (direction > 0) nav.goForward(false, () => {});
    else nav.goBackward(false, () => {});
    setChrome(false);
  }, []);

  // ------------------------------------------------------------ navigator
  useEffect(() => {
    const element = container.current!;
    let alive = true;
    // Positions reported while the book is still opening are not the user
    // moving, so they are not saved.
    let opened = false;
    let lastSaved = "";

    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape") return setPanel(null);
      if ((event.target as HTMLElement | null)?.closest?.("input, select, textarea, [role=dialog]")) return;
      if (["ArrowRight", "PageDown", " "].includes(event.key)) {
        event.preventDefault();
        turn(event.key === " " && event.shiftKey ? -1 : 1);
      } else if (["ArrowLeft", "PageUp"].includes(event.key)) {
        event.preventDefault();
        turn(-1);
      }
    };

    const listeners: Partial<EpubNavigatorListeners> = {
      frameLoaded: (frame) => frame.addEventListener("keydown", onKey),
      positionChanged: (next) => {
        if (!alive) return;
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
      miscPointer: () => setChrome((shown) => !shown),
      scroll: () => setChrome(false),
      handleLocator: (target) => {
        // Links that leave the book open in a new tab.
        if (/^(https?:|mailto:|tel:)/i.test(target.href)) window.open(target.href, "_blank", "noopener");
        return true;
      },
    };

    const nav = new EpubNavigator(
      element,
      book.publication,
      listeners as EpubNavigatorListeners,
      book.positions,
      startLocator(book, start),
      { preferences: readiumRef.current, defaults: {} },
    );
    navigator.current = nav;
    nav.load().then(
      () => {
        if (!alive) return;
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
      window.removeEventListener("keydown", onKey);
      navigator.current = null;
      void nav.destroy();
      void getSync().push();
    };
  }, [book, edition.id, start, total, turn]);

  // ---------------------------------------------------------- preferences
  useEffect(() => {
    if (!ready) return;
    void navigator.current?.submitPreferences(new EpubPreferences(readium));
  }, [readium, ready]);

  // ------------------------------------------------- another device moved
  useEffect(() => {
    const key = `remote-${edition.id}`;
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
      showToast(
        {
          title: `Jump to ${Math.round(row.percent * 100)}%?`,
          detail: "You read further on another device.",
          action: {
            label: "Jump",
            run: () => {
              adopting.current = true;
              const settle = () => window.setTimeout(() => (adopting.current = false), 400);
              if (navigator.current) navigator.current.go(target, false, settle);
              else settle();
            },
          },
          dismissLabel: "Stay here",
        },
        { key },
      );
    });
    return () => {
      stop();
      dismissToastsWithKey(key);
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

  const goToPosition = (index: number) => {
    const target = book.positions[Math.min(total - 1, Math.max(0, index - 1))];
    if (target) navigator.current?.go(target, false, () => {});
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
        onContents={book.toc.length > 0 ? () => setPanel("contents") : null}
        onSettings={() => setPanel("settings")}
      />

      <div
        className="reader-stage"
        ref={stage}
        data-scroll={prefs.scroll && !fixedLayout}
        onClick={(event) => {
          // Clicks beside the page, outside the book's own frame.
          if (event.target !== event.currentTarget) return;
          const box = event.currentTarget.getBoundingClientRect();
          const x = (event.clientX - box.left) / box.width;
          if (x < 0.25) turn(-1);
          else if (x > 0.75) turn(1);
          else setChrome((shown) => !shown);
        }}
      >
        <div className="reader-container" ref={container} aria-label={`${work.title}, book text`} />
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

      <div className="reader-bar bottom glass" data-visible={chrome} inert={!chrome}>
        <button className="button small" onClick={() => turn(-1)} aria-label="Previous page">
          ‹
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
            <span>
              {scrub ?? position} of {total} · {scrub ? Math.round(((scrub - 1) / Math.max(1, total)) * 100) : percent}%
            </span>
          </p>
        </div>
        <button className="button small" onClick={() => turn(1)} aria-label="Next page">
          ›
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
                locations: fragment ? { fragments: [fragment] } : { progression: 0 },
              })!.locations,
            });
            navigator.current?.go(target, false, () => {});
            setPanel(null);
            setChrome(false);
          }}
        />
      )}
      {panel === "settings" && <SettingsPanel kind="epub" onClose={() => setPanel(null)} />}
    </div>
  );

  function commitScrub() {
    if (scrub === null) return;
    goToPosition(scrub);
    setScrub(null);
  }
}
