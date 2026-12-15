import { useEffect, useRef, useState } from "react";
import { CloseIcon, SearchIcon } from "../../ui/icons";
import type { OpenBook } from "./book";
import { LIMIT, pattern, searchBook, type Hit } from "./search";

export interface SearchState {
  query: string;
  hits: Hit[];
}

interface Props {
  book: OpenBook;
  /** The last search, kept by the reader so the results are still there on coming back. */
  state: SearchState;
  onState: (state: SearchState) => void;
  onPick: (hit: Hit) => void;
  onClose: () => void;
}

/** The drawer that searches the text of the open book. */
export function SearchPanel({ book, state, onState, onPick, onClose }: Props) {
  const [query, setQuery] = useState(state.query);
  const [busy, setBusy] = useState(false);
  const keep = useRef(onState);
  keep.current = onState;

  useEffect(() => {
    if (query === state.query) return;
    if (!pattern(query)) {
      keep.current({ query, hits: [] });
      return;
    }
    const stop = new AbortController();
    // Wait for a pause in typing before reading the whole book.
    const timer = window.setTimeout(() => {
      setBusy(true);
      void searchBook(book, query, stop.signal, (hits) => keep.current({ query, hits })).then((hits) => {
        if (stop.signal.aborted) return;
        keep.current({ query, hits });
        setBusy(false);
      });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      stop.abort();
      setBusy(false);
    };
    // `state.query` is what the results on screen belong to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, query]);

  const settled = !busy && query === state.query;
  const count = state.hits.length;
  let status = "";
  if (!pattern(query)) status = query.trim() ? "Type at least two letters." : "";
  else if (busy && count === 0) status = "Searching…";
  else if (settled && count === 0) status = "Nothing found.";
  else if (count >= LIMIT) status = `The first ${LIMIT} results`;
  else if (count > 0) status = `${count} ${count === 1 ? "result" : "results"}${busy ? "…" : ""}`;

  return (
    <div className="scrim clear" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <aside className="drawer glass search-panel" role="dialog" aria-label="Search in this book">
        <label className="search-field">
          <SearchIcon />
          <input
            type="search"
            autoFocus
            value={query}
            placeholder="Search in this book"
            aria-label="Search in this book"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button type="button" className="icon-button" aria-label="Clear" onClick={() => setQuery("")}>
              <CloseIcon />
            </button>
          )}
        </label>
        <p className="drawer-empty" role="status">
          {status}
        </p>
        {count > 0 && (
          <ul className="marks">
            {state.hits.map((hit, index) => (
              <li key={index}>
                <button className="mark" onClick={() => onPick(hit)}>
                  <span className="hit">
                    {hit.before.replace(/\s+/g, " ")}
                    <mark>{hit.match}</mark>
                    {hit.after.replace(/\s+/g, " ")}
                  </span>
                  <small>
                    {[hit.chapter, percentOf(hit)].filter(Boolean).join(" · ")}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>
    </div>
  );
}

function percentOf(hit: Hit): string {
  const total = (hit.locator as { locations?: { totalProgression?: number } }).locations?.totalProgression;
  return typeof total === "number" ? `${Math.round(total * 100)}%` : "";
}
