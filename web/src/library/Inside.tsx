import { useEffect, useState } from "react";
import { openBookAt } from "../align";
import { ApiError, NetworkError } from "../api/client";
import type { InsideFound, InsidePlace, InsideResults } from "../api/types";
import { navigate } from "../router";
import { getApi } from "../session";
import { Cover } from "./Cover";

// Search inside every book at once. The server does it (docs/api.md); this
// asks, and shows what it found.

export type InsideState =
  | { status: "idle" }
  | { status: "looking"; last: InsideResults | null }
  | { status: "done"; found: InsideResults }
  | { status: "failed"; reason: string };

/** Fewer letters than this would be on every page. */
const LEAST = 2;

/** What is inside the books for these words, asked for once the typing pauses. */
export function useInside(words: string): InsideState {
  const [state, setState] = useState<InsideState>({ status: "idle" });
  useEffect(() => {
    if (words.replace(/[\s"“”]/g, "").length < LEAST) return setState({ status: "idle" });
    const abort = new AbortController();
    setState((before) => ({ status: "looking", last: before.status === "done" ? before.found : before.status === "looking" ? before.last : null }));
    const timer = window.setTimeout(() => {
      getApi()
        .searchInside(words, null, abort.signal)
        .then(
          (found) => !abort.signal.aborted && setState({ status: "done", found }),
          (error: unknown) =>
            !abort.signal.aborted &&
            setState({
              status: "failed",
              reason:
                error instanceof ApiError && error.status === 404
                  ? "The server is an older version that cannot search inside books."
                  : error instanceof NetworkError
                    ? "The server cannot be reached. Open a book to search in it without one."
                    : "The search did not work. Try again.",
            }),
        );
    }, 350);
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [words]);
  return state;
}

/** The text with the words that were looked for marked. */
export function marked(text: string, marks: [number, number][]) {
  const parts: { text: string; found: boolean }[] = [];
  let at = 0;
  for (const [start, length] of marks) {
    if (start < at) continue;
    if (start > at) parts.push({ text: text.slice(at, start), found: false });
    parts.push({ text: text.slice(start, start + length), found: true });
    at = start + length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), found: false });
  return parts;
}

/** The first words that were found, and those that follow straight on. */
export function firstRun(text: string, marks: [number, number][]): [start: number, length: number] {
  const [start, length] = marks[0] ?? [0, 0];
  let end = start + length;
  for (const [next, more] of marks.slice(1)) {
    if (next < end || text.slice(end, next).trim() !== "") break;
    end = next + more;
  }
  return [start, end - start];
}

function open(book: InsideFound, place: InsidePlace) {
  const [start, length] = firstRun(place.text, place.marks);
  openBookAt(book.edition_id, {
    href: place.href,
    offset: place.offset,
    percent: place.fraction,
    found: { before: place.text.slice(0, start), match: place.text.slice(start, start + length), after: place.text.slice(start + length) },
  });
  navigate({ name: "read", editionId: book.edition_id });
}

const where = (book: InsideFound, place: InsidePlace) =>
  [place.chapter, book.kind === "pdf" ? `Page ${place.href.replace("page=", "")}` : `${Math.round(place.fraction * 100)}%`].filter(Boolean).join(" · ");

export function Inside({ words, state }: { words: string; state: InsideState }) {
  const found = state.status === "done" ? state.found : state.status === "looking" ? state.last : null;
  if (state.status === "failed") {
    return (
      <div className="empty" role="alert">
        <h2>Nothing to show</h2>
        <p>{state.reason}</p>
      </div>
    );
  }
  if (state.status === "idle") {
    return (
      <div className="empty">
        <p>Type a word or two to look for inside your books. Put them in "quotes" to find them just as they are.</p>
      </div>
    );
  }
  if (!found) {
    return (
      <div className="empty">
        <div className="spinner" role="progressbar" aria-label="Looking inside the books" />
      </div>
    );
  }
  return (
    <div className="inside" aria-busy={state.status === "looking"}>
      {found.waiting > 0 && (
        <p className="inside-note" role="status">
          The server is still reading {found.waiting === 1 ? "1 book" : `${found.waiting} books`}, so there may be more to find later.
        </p>
      )}
      {found.results.length === 0 ? (
        <div className="empty">
          <h2>Not in any book</h2>
          <p>Every word has to be on the same page. Try fewer words, or another spelling.</p>
        </div>
      ) : (
        found.results.map((book) => <Book key={`${words}|${book.edition_id}`} book={book} words={words} />)
      )}
      {found.more && <p className="inside-note">More books say this. Add a word to narrow it down.</p>}
    </div>
  );
}

function Book({ book, words }: { book: InsideFound; words: string }) {
  const [all, setAll] = useState<InsidePlace[] | null>(null);
  const [busy, setBusy] = useState(false);
  const places = all ?? book.places;
  const more = () => {
    setBusy(true);
    getApi()
      .searchInside(words, book.work.id)
      .then((found) => setAll(found.results.find((each) => each.edition_id === book.edition_id)?.places ?? null))
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  return (
    <section className="inside-book" aria-label={book.work.title}>
      <button className="inside-cover" onClick={() => navigate({ name: "work", workId: book.work.id })}>
        <Cover work={book.work} square={false} />
        <span className="visually-hidden">About {book.work.title}</span>
      </button>
      <div>
        <h3>{book.work.title}</h3>
        <p className="inside-by">
          {[book.work.authors.join(", "), book.count === 1 ? "1 place" : `${book.count} places`].filter(Boolean).join(" · ")}
        </p>
        <ul>
          {places.map((place) => (
            <li key={`${place.href}|${place.offset}`}>
              <button onClick={() => open(book, place)}>
                <span>
                  {marked(place.text, place.marks).map((part, index) => (part.found ? <mark key={index}>{part.text}</mark> : part.text))}
                </span>
                <small>{where(book, place)}</small>
              </button>
            </li>
          ))}
        </ul>
        {!all && book.count > book.places.length && (
          <button className="button small" disabled={busy} onClick={more}>
            {busy ? "Looking…" : "More from this book"}
          </button>
        )}
      </div>
    </section>
  );
}
