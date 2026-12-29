import { getSync } from "../sync";
import { inOrder, nextInSeries, numberLabel, openSeries, seriesIn } from "./series";
import { droppedFiles } from "./dropped";
import type { Picked } from "./importing";
import { accountKey, useSession } from "../session";
import { EmptyLibrary, Welcome, welcomed } from "./FirstRun";
import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { BookStatus, EditionKind, Work } from "../api/types";
import { useKept } from "../offline";
import { navigate } from "../router";
import { persistentStore, useStore } from "../store";
import { useAllProgress, useBookStates, useCollections } from "../sync";
import { typing } from "../ui/shortcuts";
import { BookIcon, GridIcon, HeadphonesIcon, ListIcon, PlusIcon, SearchIcon } from "../ui/icons";
import { carryOn } from "../align/switching";
import { comparing, SORTS, type Sort } from "./arrange";
import { Cover } from "./Cover";
import { BackToBook } from "./BackToBook";
import { aboutLeft, useLeft } from "../reader/left";
import { Inside, useInside } from "./Inside";
import "./home.css";
import { findEdition, kindLabel, latestProgress, refreshLibrary, useLibrary } from "./data";
import { PairPrompt } from "./Pairs";
import { ShelfBar } from "./Shelves";
import { STATUS_LABEL, standingOf } from "./status";
import { WorkSheet } from "./WorkSheet";

// Only administrators add books, and only now and then.
const ImportSheet = lazy(() => import("./Import").then((module) => ({ default: module.ImportSheet })));

type Filter = "all" | "read" | "audio" | "kept" | "series";
type Layout = "grid" | "list";

/** A reading list to show, or everything. */
type List = BookStatus | "any";

const view = persistentStore<{ filter: Filter; sort: Sort; list?: List; layout?: Layout }>("books.library.view", {
  filter: "all",
  sort: "title",
});

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "read", label: "Books" },
  { value: "audio", label: "Audiobooks" },
  { value: "kept", label: "Downloaded" },
  { value: "series", label: "Series" },
];

function matches(work: Work, filter: Filter, kept: Record<string, unknown>): boolean {
  if (filter === "all" || filter === "series") return true;
  if (filter === "kept") return work.editions.some((edition) => edition.id in kept);
  const wanted: EditionKind[] = filter === "audio" ? ["audio"] : ["epub", "pdf"];
  return work.editions.some((edition) => wanted.includes(edition.kind));
}

/** So that the name of a book fills its place and never spills out of it. */
const lengthOf = (title: string) => (title.length > 60 ? "very" : title.length > 26 ? "rather" : undefined);

/** How many titles go on the page at a time. */
const PAGE = 120;

export function Library({ openWorkId }: { openWorkId: string | null }) {
  const library = useLibrary();
  const progress = useAllProgress();
  const { filter, sort, list: readingList = "any", layout = "grid" } = useStore(view);
  const states = useBookStates();
  const [query, setQuery] = useState("");
  const search = useDeferredValue(query.trim().toLowerCase());

  const kept = useKept();
  const collections = useCollections();
  const [shelfId, setShelfId] = useState<string | null>(null);
  const seriesName = useStore(openSeries);
  const shelf = collections.find((collection) => collection.id === shelfId) ?? null;
  const shown = useMemo(() => {
    const onShelf = shelf ? new Set(shelf.work_ids) : null;
    const list = library.works.filter((work) => {
      if (seriesName && work.series !== seriesName) return false;
      if (onShelf && !onShelf.has(work.id)) return false;
      if (!matches(work, filter, kept)) return false;
      if (readingList !== "any" && standingOf(work, progress, states).status !== readingList) return false;
      if (!search) return true;
      return [work.title, work.series ?? "", ...work.authors].some((text) =>
        text.toLowerCase().includes(search),
      );
    });
    return seriesName ? inOrder(list) : list.sort(comparing(sort, progress, states));
  }, [library.works, filter, sort, search, progress, kept, shelf, readingList, states, seriesName]);

  // While searching: the titles that match, or the books that say it.
  const words = useDeferredValue(query.trim());
  const inside = useInside(words);
  const [where, setWhere] = useState<"titles" | "inside" | null>(null);
  useEffect(() => {
    if (!search) setWhere(null);
  }, [search]);
  // Not a title: then it was most likely something in a book.
  const looksInside = search !== "" && (where ?? (shown.length === 0 && library.works.length > 0 && inside.status !== "failed" ? "inside" : "titles")) === "inside";
  const insideCount = inside.status === "done" ? ` (${inside.found.results.length}${inside.found.more ? "+" : ""})` : "";

  // The Series view: every series among the titles that pass the filters, as cards.
  const seriesList = useMemo(() => (filter === "series" && !seriesName ? seriesIn(shown) : []), [filter, seriesName, shown]);
  const upNext = useMemo(() => nextInSeries(library.works, progress, states).slice(0, 12), [library.works, progress, states]);

  // A big library is put on the page a screenful or so at a time: the rest
  // follows as the end of the grid comes near.
  const [reach, setReach] = useState(PAGE);
  const listKey = `${filter}|${sort}|${search}|${shelfId}|${readingList}|${seriesName}`;
  const [reachKey, setReachKey] = useState(listKey);
  if (reachKey !== listKey) {
    setReachKey(listKey);
    setReach(PAGE);
  }
  const more = useRef<HTMLDivElement>(null);
  const rest = shown.length - reach;
  useEffect(() => {
    const mark = more.current;
    if (!mark || rest <= 0) return;
    const watcher = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setReach((count) => count + PAGE);
      },
      { rootMargin: "1500px 0px" },
    );
    watcher.observe(mark);
    return () => watcher.disconnect();
  }, [rest, reach, looksInside]);

  // What is under way, most recent first.
  const continuing = useMemo(() => {
    return Object.values(progress)
      .filter((row) => !row.finished && row.percent > 0 && row.percent < 1)
      .sort((a, b) => b.updated_at - a.updated_at)
      .map((row) => ({ row, found: findEdition(library.works, row.edition_id) }))
      .filter((entry) => entry.found !== null)
      // Not the books given up, or finished in another edition or by hand.
      .filter((entry) => standingOf(entry.found!.work, progress, states).status === "reading")
      // One card for a book, for the edition last used.
      .filter((entry, index, all) => all.findIndex((other) => other.found!.work.id === entry.found!.work.id) === index)
      .slice(0, 12);
  }, [progress, library.works, states]);

  // How much is left of the book in hand.
  const lefts = useLeft();
  const first = continuing[0];
  const leftNow = first
    ? aboutLeft(first.found!.edition.kind === "audio" ? (first.found!.edition.duration_ms ?? 0) * (1 - first.row.percent) : lefts[first.row.edition_id])
    : "";
  // Once it has scrolled out of sight, a bar at the foot of the screen leads back to it.
  const hero = useRef<HTMLDivElement>(null);
  const [past, setPast] = useState(false);
  const hasHero = first !== undefined && !search;
  useEffect(() => {
    const box = hero.current;
    if (!box) return setPast(hasHero);
    const watcher = new IntersectionObserver((entries) => setPast(!entries.at(-1)!.isIntersecting), { rootMargin: "-80px 0px 0px 0px" });
    watcher.observe(box);
    return () => watcher.disconnect();
  }, [hasHero]);

  // "/" goes to the search box, as it does on most sites.
  const searchBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || typing(event)) return;
      if (document.querySelector("[role=dialog]")) return;
      event.preventDefault();
      searchBox.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The newest arrivals, once the library is big enough for that to say something.
  const recent = useMemo(
    () =>
      library.works.length < 8 ? [] : [...library.works].sort((a, b) => b.created_at - a.created_at).slice(0, 12),
    [library.works],
  );

  // Administrators can add books: with the + button, or by dropping files on the library.
  const session = useSession();
  const admin = session?.user.is_admin ?? false;
  // Someone who has not started anything, on any device, gets a few lines of welcome.
  const account = session ? accountKey(session) : "";
  const [greeted, setGreeted] = useState(() => welcomed(account));
  const known = useStore(getSync().known);
  const newcomer = !greeted && known && library.works.length > 0 && Object.keys(progress).length === 0 && Object.keys(states).length === 0;
  const [adding, setAdding] = useState<Picked<File>[] | null>(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!admin) return;
    const files = (event: DragEvent) => [...(event.dataTransfer?.types ?? [])].includes("Files");
    let depth = 0;
    const enter = (event: DragEvent) => {
      if (!files(event)) return;
      depth += 1;
      setDragging(true);
    };
    const leave = (event: DragEvent) => {
      if (!files(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const over = (event: DragEvent) => {
      if (files(event)) event.preventDefault();
    };
    const drop = (event: DragEvent) => {
      if (!files(event) || event.defaultPrevented) return;
      event.preventDefault();
      depth = 0;
      setDragging(false);
      void droppedFiles(event.dataTransfer!).then(
        (found) => setAdding((now) => now ?? found),
        // What was dropped could not be read: open the sheet for choosing instead.
        () => setAdding((now) => now ?? []),
      );
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [admin]);

  // No answer from the server: say so, since the page otherwise looks the same.
  const syncStatus = useStore(getSync().status);
  const offline = syncStatus === "offline" || (library.error !== null && library.works.length > 0);

  const openWork = openWorkId ? library.works.find((work) => work.id === openWorkId) : undefined;
  const loadingFirst = library.loading && library.works.length === 0;

  return (
    <>
      <header className="topbar home glass">
        <h1>Library</h1>
        <label className="search">
          <span className="visually-hidden">Search the library</span>
          <SearchIcon />
          <input
            ref={searchBox}
            type="search"
            placeholder="Search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {admin && (
          <button className="icon-button" aria-label="Add books" title="Add books" onClick={() => setAdding([])}>
            <PlusIcon />
          </button>
        )}
      </header>

      <main className="page">
        {offline && (
          <div className="offline-note" role="status">
            <span>
              <b>Offline.</b> The server cannot be reached, so this is the library as last seen. Downloaded books still open, and your
              place is saved and sent when the server is back.
            </span>
            <button
              className="button small"
              onClick={() => {
                void refreshLibrary();
                void getSync().sync();
              }}
            >
              Try again
            </button>
          </div>
        )}

        {newcomer && !search && <Welcome name={session!.user.display_name || session!.user.username} account={account} onDone={() => setGreeted(true)} />}

        {continuing.length > 0 && !search && (
          <section aria-label="Continue" className="home-continue">
            {(() => {
              const { row, found } = continuing[0]!;
              const { work, edition } = found!;
              const audio = edition.kind === "audio";
              const twin = audio
                ? (work.editions.find((each) => each.kind === "epub") ?? work.editions.find((each) => each.kind === "pdf"))
                : work.editions.find((each) => each.kind === "audio");
              return (
                <div className="hero" ref={hero}>
                  <button className="hero-cover" onClick={() => navigate({ name: "work", workId: work.id })}>
                    <Cover work={work} />
                    <span className="visually-hidden">About {work.title}</span>
                  </button>
                  <div className="meta">
                    <span className="visually-hidden">{audio ? "Keep listening" : "Keep reading"}</span>
                    <h2 className="title" data-long={lengthOf(work.title)}>
                      {work.title}
                    </h2>
                    <span className="author">{work.authors.join(", ")}</span>
                    <span className="go">
                      {[edition, ...(twin ? [twin] : [])].map((each, index) => (
                        <button key={each.id} className={`button${index === 0 ? " primary" : ""}`} onClick={() => void carryOn(work, each)}>
                          {each.kind === "audio" ? <HeadphonesIcon /> : <BookIcon />}
                          {each.kind === "audio" ? "Listen" : "Read"}
                        </button>
                      ))}
                    </span>
                    <span className="how-far">
                      <span className="meter">
                        <i style={{ width: `${row.percent * 100}%` }} />
                      </span>
                      <span className="where">
                        <span className="percent">
                          {Math.round(row.percent * 100)}%<span className="visually-hidden"> done</span>
                        </span>
                        {leftNow && `, ${leftNow}`}
                      </span>
                    </span>
                  </div>
                </div>
              );
            })()}
            {continuing.length > 1 && (
              <>
                <h2 className="section-title">Continue</h2>
                <div className="shelf covers">
                  {continuing.slice(1).map(({ row, found }) => (
                    <button
                      key={row.edition_id}
                      className="shelf-book"
                      onClick={() => void carryOn(found!.work, found!.edition)}
                    >
                      <span className="shelf-cover"><Cover work={found!.work} square={false} /></span>
                      <span className="visually-hidden">
                        {found!.work.title}, {found!.edition.kind === "audio" ? "audiobook" : "book"},
                      </span>
                      <span className="kind-badge" aria-hidden="true">
                        {found!.edition.kind === "audio" ? <HeadphonesIcon /> : <BookIcon />}
                      </span>
                      <span className="meter">
                        <i style={{ width: `${row.percent * 100}%` }} />
                      </span>
                      <span className="percent">
                        {Math.round(row.percent * 100)}%<span className="visually-hidden"> done</span>
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </section>
        )}

        {admin && !search && <PairPrompt />}

        {upNext.length > 0 && !search && (
          <section aria-label="Next in series">
            <h2 className="section-title">Next in series</h2>
            <div className="shelf covers">
              {upNext.map(({ work, series }) => (
                <button key={work.id} className="shelf-book" onClick={() => navigate({ name: "work", workId: work.id })}>
                  <span className="shelf-cover"><Cover work={work} square={false} /></span>
                  <span className="title">{work.title}</span>
                  <span className="author">{[series, numberLabel(work)].filter(Boolean).join(" · ")}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        {recent.length > 0 && !search && (
          <section aria-label="Recently added">
            <h2 className="section-title">Recently added</h2>
            <div className="shelf covers">
              {recent.map((work) => (
                <button
                  key={work.id}
                  className="shelf-book"
                  onClick={() => navigate({ name: "work", workId: work.id })}
                >
                  <span className="shelf-cover"><Cover work={work} square={false} /></span>
                  <span className="title">{work.title}</span>
                  <span className="author">{work.authors.join(", ")}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        {!search && (continuing.length > 0 || recent.length > 0 || upNext.length > 0) && <h2 className="section-title all">All books</h2>}

        {search && (
          <div className="segmented search-where" role="group" aria-label="Where to look">
            <button aria-pressed={!looksInside} onClick={() => setWhere("titles")}>
              Titles ({shown.length})
            </button>
            <button aria-pressed={looksInside} onClick={() => setWhere("inside")}>
              Inside books{insideCount}
            </button>
          </div>
        )}

        {!looksInside && (
        <>
        <ShelfBar selected={shelf} onSelect={setShelfId} />

        {seriesName && (
          <div className="series-head">
            <button
              className="button small"
              onClick={() => {
                openSeries.set(null);
                view.set((v) => ({ ...v, filter: "series" }));
              }}
            >
              All series
            </button>
            <h2 className="section-title">{seriesName}</h2>
          </div>
        )}

        <div className="toolbar">
          <div className="segmented" role="group" aria-label="Show">
            {FILTERS.map((option) => (
              <button
                key={option.value}
                aria-pressed={filter === option.value}
                onClick={() => {
                  openSeries.set(null);
                  view.set((v) => ({ ...v, filter: option.value }));
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
          <span className="count">
            {filter === "series" && !seriesName
              ? `${seriesList.length} ${seriesList.length === 1 ? "series" : "series"}`
              : `${shown.length} ${shown.length === 1 ? "title" : "titles"}`}
          </span>
          <select
            className="select"
            aria-label="Reading list"
            value={readingList}
            onChange={(e) => view.set((v) => ({ ...v, list: e.target.value as List }))}
          >
            <option value="any">Any list</option>
            {(Object.keys(STATUS_LABEL) as BookStatus[]).map((status) => (
              <option key={status} value={status}>
                {STATUS_LABEL[status]}
              </option>
            ))}
          </select>
          <select
            className="select"
            aria-label="Sort by"
            value={sort}
            onChange={(e) => view.set((v) => ({ ...v, sort: e.target.value as Sort }))}
          >
            {SORTS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            className="icon-button"
            aria-label={layout === "list" ? "Show covers" : "Show a list"}
            title={layout === "list" ? "Show covers" : "Show a list"}
            onClick={() => view.set((v) => ({ ...v, layout: layout === "list" ? "grid" : "list" }))}
          >
            {layout === "list" ? <GridIcon /> : <ListIcon />}
          </button>
        </div>
        </>
        )}

        {looksInside ? (
          <Inside words={words} state={inside} />
        ) : loadingFirst ? (
          <div className="empty">
            <div className="spinner" role="progressbar" aria-label="Loading the library" />
          </div>
        ) : library.error && library.works.length === 0 ? (
          <div className="empty">
            <h2>The library could not be loaded</h2>
            <p>{library.error}</p>
            <button className="button" onClick={() => void refreshLibrary()}>
              Try again
            </button>
          </div>
        ) : library.works.length === 0 && !library.error ? (
          <EmptyLibrary admin={admin} onAdd={() => setAdding([])} />
        ) : shown.length === 0 ? (
          <div className="empty">
            <h2>
              {library.works.length === 0
                ? "Your library is empty"
                : shelf && shelf.work_ids.length === 0
                  ? "This collection is empty"
                  : "Nothing matches"}
            </h2>
            <p>
              {library.works.length === 0
                ? "Add ebook, PDF, comic or audiobook files to the server's library folder and they will appear here."
                : shelf && shelf.work_ids.length === 0
                  ? "Open a title and add it to this collection from its page."
                  : "Try a different search or filter."}
            </p>
          </div>
        ) : filter === "series" && !seriesName ? (
          seriesList.length === 0 ? (
            <div className="empty">
              <h2>No series here</h2>
              <p>Books that say which series they belong to are gathered on this page.</p>
            </div>
          ) : (
            <div className="grid">
              {seriesList.map((series) => (
                <button key={series.name} className="work series-card" onClick={() => openSeries.set(series.name)}>
                  <span className="series-stack">
                    {series.works.slice(0, 3).map((work) => (
                      <Cover key={work.id} work={work} />
                    ))}
                  </span>
                  <span className="caption">
                    <span className="title">{series.name}</span>
                    <span className="author">
                      {series.works.length} {series.works.length === 1 ? "book" : "books"}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )
        ) : layout === "list" ? (
          <div className="book-list">
            {shown.slice(0, reach).map((work) => {
              const row = latestProgress(work, progress);
              const standing = standingOf(work, progress, states);
              const rating = states[work.id]?.rating;
              return (
                <button key={work.id} className="book-line" onClick={() => navigate({ name: "work", workId: work.id })}>
                  <span className="book-line-cover">
                    <Cover work={work} square={false} />
                  </span>
                  <span className="book-line-words">
                    <span className="title">{work.title}</span>
                    <span className="author">
                      {[work.authors.join(", "), work.series && [work.series, numberLabel(work)].filter(Boolean).join(" ")].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <span className="book-line-kinds">
                    {[...new Set(work.editions.map((e) => kindLabel[e.kind]))].join(", ")}
                    {work.editions.some((edition) => edition.id in kept) ? ", downloaded" : ""}
                  </span>
                  <span className="book-line-rating">{rating ? `★ ${rating}` : ""}</span>
                  <span className="book-line-far">
                    {standing.status === "finished" || row?.finished ? (
                      "Finished"
                    ) : row && row.percent > 0 ? (
                      <>
                        <span className="meter">
                          <i style={{ width: `${row.percent * 100}%` }} />
                        </span>
                        {Math.round(row.percent * 100)}%
                      </>
                    ) : standing.status ? (
                      STATUS_LABEL[standing.status]
                    ) : (
                      ""
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="grid">
            {shown.slice(0, reach).map((work) => {
              const row = latestProgress(work, progress);
              return (
                <button
                  key={work.id}
                  className="work"
                  onClick={() => navigate({ name: "work", workId: work.id })}
                >
                  <Cover
                    work={work}
                    badges
                    kept={work.editions.some((edition) => edition.id in kept)}
                    progress={row?.finished ? 1 : row?.percent}
                  />
                  <span className="caption">
                    <span className="title">{work.title}</span>
                    <span className="author">
                      {seriesName ? [numberLabel(work), work.authors.join(", ")].filter(Boolean).join(" · ") : work.authors.join(", ")}
                    </span>
                    <span className="visually-hidden">
                      {work.editions.map((e) => kindLabel[e.kind]).join(" and ")}
                      {work.editions.some((edition) => edition.id in kept) ? ", downloaded" : ""}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
        {rest > 0 && !looksInside && <div ref={more} className="grid-more" aria-hidden="true" />}
      </main>

      {first && past && !search && !openWork && <BackToBook work={first.found!.work} edition={first.found!.edition} left={leftNow || `${Math.round(first.row.percent * 100)}%`} />}
      {openWork && <WorkSheet work={openWork} />}
      {dragging && !adding && <div className="library-drop">Drop to add to the library</div>}
      {adding && (
        <Suspense fallback={null}>
          <ImportSheet first={adding} onClose={() => setAdding(null)} />
        </Suspense>
      )}
    </>
  );
}
