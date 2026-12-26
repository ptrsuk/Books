import {
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import type { Annotation } from "../api/types";
import { Cover } from "../library/Cover";
import { useLibrary } from "../library/data";
import { listenFrom } from "../player/playback";
import { COLORS, deleteAnnotation, quoteOf, tint } from "../reader/annotations";
import { NoteEditor } from "../reader/Chrome";
import { goBack, navigate } from "../router";
import { getSync } from "../sync";
import type { Quote } from "./cardPicture";
import { QuoteCard } from "./QuoteCard";
import {
  BackIcon,
  BookmarkIcon,
  NoteIcon,
  QuoteCardIcon,
  SearchIcon,
  TrashIcon,
} from "../ui/icons";
import {
  byBook,
  gather,
  markedBooks,
  matches,
  NO_FILTER,
  openAt,
  placeLabel,
  type Filter,
  type KindFilter,
  type Marked,
} from "./index";
import "./notes.css";

const KINDS: { id: KindFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "highlight", label: "Highlights" },
  { id: "note", label: "Notes" },
  { id: "bookmark", label: "Bookmarks" },
];

/** How many marks are drawn before "Show more": a heavy annotator has thousands. */
const PAGE = 200;

function open(marked: Marked) {
  const { annotation, edition } = marked;
  if (!edition) return;
  if (edition.kind === "audio") {
    const ms = (annotation.locator as { position_ms?: unknown }).position_ms;
    navigate({ name: "listen", editionId: edition.id });
    if (typeof ms === "number") void listenFrom(edition.id, ms);
    return;
  }
  openAt(annotation);
  navigate({ name: "read", editionId: edition.id });
}

const day = (time: number) =>
  new Date(time).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/** Every highlight, note and bookmark in every book, to read, recolour, annotate or delete. */
export function Notes() {
  const sync = getSync();
  const all = useSyncExternalStore(
    sync.annotations.subscribe,
    sync.annotations.get,
  );
  const { works } = useLibrary();
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  const [limit, setLimit] = useState(PAGE);
  const [card, setCard] = useState<Quote | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const editing = editingId
    ? (all[editingId] as Annotation | undefined)
    : undefined;
  const change = (part: Partial<Filter>) => {
    setFilter((now) => ({ ...now, ...part }));
    setLimit(PAGE);
  };

  const marked = useMemo(
    () => gather(Object.values(all) as Annotation[], works),
    [all, works],
  );
  const books = useMemo(() => markedBooks(marked), [marked]);
  const found = useMemo(
    () => marked.filter((each) => matches(each, filter)),
    [marked, filter],
  );
  const groups = useMemo(() => byBook(found), [found]);
  const filtered =
    filter.query.trim() !== "" ||
    filter.kind !== "all" ||
    filter.color !== null ||
    filter.workId !== null;

  let room = limit;
  return (
    <>
      <header className="topbar glass" style={{ paddingLeft: 8 }}>
        <button
          className="icon-button"
          aria-label="Back to the library"
          onClick={goBack}
        >
          <BackIcon />
        </button>
        <h1>Highlights and notes</h1>
      </header>
      <main className="page">
        <div className="settings notes">
          {marked.length === 0 ? (
            <section className="card">
              <div className="row">
                <div className="label">
                  Nothing marked yet
                  <small>
                    Select some text in a book to highlight it or add a note, or
                    use the bookmark button at the top of the page. Everything
                    you mark, on any device, is gathered here.
                  </small>
                </div>
              </div>
            </section>
          ) : (
            <>
              <div className="notes-filters">
                <label className="search notes-search">
                  <SearchIcon />
                  <input
                    type="search"
                    placeholder="Search highlights and notes"
                    aria-label="Search highlights and notes"
                    value={filter.query}
                    onChange={(event) => change({ query: event.target.value })}
                  />
                </label>
                <div className="segmented" role="group" aria-label="Kind">
                  {KINDS.map((kind) => (
                    <button
                      key={kind.id}
                      aria-pressed={filter.kind === kind.id}
                      onClick={() => change({ kind: kind.id })}
                    >
                      {kind.label}
                    </button>
                  ))}
                </div>
                <div className="notes-narrow">
                  <div
                    className="notes-colors"
                    role="group"
                    aria-label="Colour"
                  >
                    <button
                      className="notes-any"
                      aria-pressed={filter.color === null}
                      onClick={() => change({ color: null })}
                    >
                      Any colour
                    </button>
                    {COLORS.map((color) => (
                      <button
                        key={color}
                        className="notes-dot"
                        aria-label={color[0]!.toUpperCase() + color.slice(1)}
                        title={color[0]!.toUpperCase() + color.slice(1)}
                        aria-pressed={filter.color === color}
                        style={{ "--tint": tint(color) } as CSSProperties}
                        onClick={() =>
                          change({
                            color: filter.color === color ? null : color,
                          })
                        }
                      />
                    ))}
                  </div>
                  <select
                    aria-label="Book"
                    value={filter.workId ?? ""}
                    onChange={(event) =>
                      change({ workId: event.target.value || null })
                    }
                  >
                    <option value="">Every book</option>
                    {books.map((work) => (
                      <option key={work.id} value={work.id}>
                        {work.title}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <p className="notes-count" role="status">
                {found.length === 0
                  ? "Nothing matches."
                  : `${found.length} ${found.length === 1 ? "mark" : "marks"} in ${groups.length} ${groups.length === 1 ? "book" : "books"}`}
                {filtered && (
                  <>
                    {" "}
                    <button className="link" onClick={() => change(NO_FILTER)}>
                      Show everything
                    </button>
                  </>
                )}
              </p>

              {groups.map((group) => {
                if (room <= 0) return null;
                const shown = group.marks.slice(0, room);
                room -= shown.length;
                return (
                  <section
                    className="card notes-book"
                    key={group.key}
                    aria-label={
                      group.work?.title ?? "A book no longer in the library"
                    }
                  >
                    <header>
                      {group.work && (
                        <span className="notes-cover" aria-hidden="true">
                          <Cover work={group.work} />
                        </span>
                      )}
                      <div>
                        <h3>
                          {group.work?.title ??
                            "A book no longer in the library"}
                        </h3>
                        {group.work && group.work.authors.length > 0 && (
                          <small>{group.work.authors.join(", ")}</small>
                        )}
                      </div>
                      <span className="notes-total">{group.marks.length}</span>
                    </header>
                    <ul>
                      {shown.map((each) => {
                        // Said after the button's name, so a row of identical buttons can be told apart by ear.
                        const about =
                          quoteOf(each.annotation).slice(0, 60) ||
                          placeLabel(each);
                        return (
                          <li key={each.annotation.id}>
                            <Mark marked={each} />
                            <span className="notes-actions">
                              {each.annotation.kind !== "bookmark" && (
                                <button
                                  className="icon-button"
                                  aria-label={`${each.annotation.text ? "Edit note" : "Add a note"}${about ? `: ${about}` : ""}`}
                                  title={
                                    each.annotation.text
                                      ? "Edit note or colour"
                                      : "Add a note or change colour"
                                  }
                                  onClick={() =>
                                    setEditingId(each.annotation.id)
                                  }
                                >
                                  <NoteIcon />
                                </button>
                              )}
                              {each.annotation.kind !== "bookmark" && (
                                <button
                                  className="icon-button"
                                  aria-label={`Make a quote card${about ? `: ${about}` : ""}`}
                                  title="Make a quote card"
                                  onClick={() =>
                                    setCard({
                                      text: quoteOf(each.annotation),
                                      title: group.work?.title ?? "",
                                      author: group.work?.authors.join(", ") ?? "",
                                    })
                                  }
                                >
                                  <QuoteCardIcon />
                                </button>
                              )}
                              <button
                                className="icon-button"
                                aria-label={`${each.annotation.kind === "bookmark" ? "Remove bookmark" : "Delete highlight"}${about ? `: ${about}` : ""}`}
                                title={
                                  each.annotation.kind === "bookmark"
                                    ? "Remove bookmark"
                                    : "Delete highlight"
                                }
                                onClick={() =>
                                  deleteAnnotation(each.annotation)
                                }
                              >
                                <TrashIcon />
                              </button>
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
              {found.length > limit && (
                <button
                  className="button notes-more"
                  onClick={() => setLimit(limit + PAGE)}
                >
                  Show more
                </button>
              )}
            </>
          )}
        </div>
      </main>
      {card && <QuoteCard quote={card} onClose={() => setCard(null)} />}
      {editing && !editing.deleted && (
        <NoteEditor annotation={editing} onClose={() => setEditingId(null)} />
      )}
    </>
  );
}

function Mark({ marked }: { marked: Marked }) {
  const { annotation, edition } = marked;
  const quote = quoteOf(annotation);
  const where = placeLabel(marked);
  const body = (
    <>
      {annotation.kind === "bookmark" ? (
        <span className="notes-bookmark">
          <BookmarkIcon filled /> Bookmark
        </span>
      ) : quote ? (
        <q style={{ "--tint": tint(annotation.color) } as CSSProperties}>
          {quote}
        </q>
      ) : (
        <span
          className="notes-swatch"
          style={{ "--tint": tint(annotation.color) } as CSSProperties}
        >
          {edition?.kind === "pdf" ? "Highlight on the page" : "Highlight"}
        </span>
      )}
      {annotation.text && <span className="notes-note">{annotation.text}</span>}
      <small>
        {[where, day(annotation.created_at)].filter(Boolean).join(" · ")}
      </small>
    </>
  );
  return edition ? (
    <button className="notes-mark" onClick={() => open(marked)}>
      {body}
    </button>
  ) : (
    <div className="notes-mark">{body}</div>
  );
}
