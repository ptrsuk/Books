import { useWarmTint } from "./warmth";
import { useDialogFocus } from "../ui/dialog";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import type { Annotation } from "../api/types";
import { goBack } from "../router";
import { BackIcon, BesideIcon, CloseIcon, CopyIcon, ListIcon, NoteIcon, OverleafIcon, PencilIcon, PersonIcon, QuoteCardIcon, SearchIcon, TextIcon, TrashIcon } from "../ui/icons";
import { COLORS, changeAnnotation, deleteAnnotation, quoteOf, tint, whereOf, type Color } from "./annotations";
import { keepBeside, useBeside } from "./beside";
import { smallPrint, type Theme } from "./prefs";

/** The reader's colours, handed to CSS so the bars match the page. */
export function themeProps(theme: Theme) {
  return {
    // The bars and drawers follow the page, not the rest of the app.
    "data-theme": theme.dark ? "dark" : "light",
    style: { "--page": theme.background, "--ink": theme.text, "--small-print": smallPrint(theme) } as CSSProperties,
  };
}

interface TopProps {
  title: string;
  visible: boolean;
  onContents: (() => void) | null;
  onSettings: () => void;
  onSearch?: () => void;
  /** The Read and Listen switch, for a book the library also has as an audiobook. */
  mode?: ReactNode;
  children?: ReactNode;
}

/** The bar over the page: back, title, contents and display settings. */
export function ReaderTop({ title, visible, onContents, onSettings, onSearch, mode, children }: TopProps) {
  return (
    <header className="reader-bar top glass" data-visible={visible} data-paired={Boolean(mode)} inert={!visible}>
      <button className="icon-button" aria-label="Back to the library" onClick={goBack}>
        <BackIcon />
      </button>
      <h1>{title}</h1>
      {mode}
      {onSearch && (
        <button className="icon-button" aria-label="Search in this book" onClick={onSearch}>
          <SearchIcon />
        </button>
      )}
      {children}
      {onContents && (
        <button className="icon-button" aria-label="Contents" onClick={onContents}>
          <ListIcon />
        </button>
      )}
      <button className="icon-button" aria-label="Display settings" onClick={onSettings}>
        <TextIcon />
      </button>
    </header>
  );
}

/**
 * The page's top corner, away from the binding: folded down on a bookmarked
 * page, and a tap folds or unfolds it. The bar's bookmark button does the
 * same, so to a keyboard and a screen reader this is only a picture.
 */
export function Corner({ folded, onToggle }: { folded: boolean; onToggle: () => void }) {
  return (
    <button
      className="corner"
      data-folded={folded}
      aria-hidden="true"
      tabIndex={-1}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
    />
  );
}

/** A mark from elsewhere (the audiobook), listed among this book's own. */
export interface ExtraMark {
  id: string;
  order: number;
  title: string;
  detail: string;
  onPick: () => void;
}

export interface ContentsProps {
  entries: { title: string; level: number; current: boolean; key: string; page?: number | null }[];
  onPick: (index: number) => void;
  onClose: () => void;
  /** Bookmarks and highlights, shown on their own tabs. */
  marks?: {
    all: Annotation[];
    onPick: (annotation: Annotation) => void;
    /** False where text cannot be highlighted yet, as in PDFs. */
    highlights?: boolean;
    /** Sorts marks as they come in the book. */
    order: (annotation: Annotation) => number;
    /** What page a mark is on, when that is known. */
    page?: (annotation: Annotation) => string | null;
    /** Bookmarks made in the audiobook. */
    extra?: ExtraMark[];
  };
  /** A small picture of every page, for books made of pages (PDFs). */
  pages?: ReactNode;
}

type Tab = "pages" | "contents" | "bookmarks" | "highlights";
const TABS: { id: Tab; label: string }[] = [
  { id: "contents", label: "Contents" },
  { id: "pages", label: "Pages" },
  { id: "bookmarks", label: "Bookmarks" },
  { id: "highlights", label: "Highlights" },
];

/** The table of contents, and what the reader marked: in a drawer over the page. */
export function Contents(props: ContentsProps) {
  const box = useDialogFocus<HTMLElement>();
  const beside = useBeside();
  return (
    <div className="scrim clear" onClick={(event) => event.target === event.currentTarget && props.onClose()}>
      <ContentsList
        {...props}
        box={box}
        pin={
          beside === null ? undefined : (
            <button
              className="icon-button pin"
              aria-label="Keep open beside the page"
              title="Keep open beside the page"
              onClick={() => {
                keepBeside(true);
                props.onClose();
              }}
            >
              <BesideIcon />
            </button>
          )
        }
      />
    </div>
  );
}

/** The same, staying open beside the page. */
export function ContentsBeside(props: ContentsProps) {
  return (
    <ContentsList
      {...props}
      pin={
        <button className="icon-button pin" aria-label="Close the contents" title="Close the contents" onClick={() => keepBeside(false)}>
          <CloseIcon width={18} height={18} />
        </button>
      }
    />
  );
}

function ContentsList({ entries, onPick, marks, pages, box, pin }: ContentsProps & { box?: RefObject<HTMLElement | null>; pin?: ReactNode }) {
  const tabs = TABS.filter((tab) => {
    if (tab.id === "contents") return entries.length > 0;
    if (tab.id === "pages") return pages !== undefined;
    return marks !== undefined && (tab.id === "bookmarks" || marks.highlights !== false);
  });
  const [tab, setTab] = useState<Tab>(tabs[0]?.id ?? "contents");
  const [renaming, setRenaming] = useState<string | null>(null);
  // The chapter being read is brought into view when it changes, and not while the list is being looked through.
  const list = useRef<HTMLOListElement>(null);
  const here = entries.findIndex((entry) => entry.current);
  useEffect(() => {
    list.current?.querySelector("[aria-current=true]")?.scrollIntoView({ block: "center" });
  }, [here, tab]);
  const shown = (marks?.all ?? [])
    .filter((annotation) => (tab === "bookmarks" ? annotation.kind === "bookmark" : annotation.kind !== "bookmark"))
    .map((annotation) => ({ annotation, order: marks!.order(annotation) }));
  const listed: ({ order: number; annotation: Annotation } | { order: number; extra: ExtraMark })[] = [
    ...shown,
    ...(tab === "bookmarks" ? (marks?.extra ?? []) : []).map((extra) => ({ order: extra.order, extra })),
  ].sort((a, b) => a.order - b.order);
  return (
      <aside
        className={box ? "drawer glass" : "drawer beside"}
        role={box ? "dialog" : undefined}
        ref={box}
        aria-label={TABS.find((each) => each.id === tab)!.label}
      >
        {pin}
        {tabs.length > 1 ? (
          <div className="segmented" role="group" aria-label="Show">
            {tabs.map((each) => (
              <button key={each.id} aria-pressed={each.id === tab} onClick={() => setTab(each.id)}>
                {each.label}
              </button>
            ))}
          </div>
        ) : (
          <h2>{tabs[0]?.label ?? "Contents"}</h2>
        )}
        {tab === "pages" && pages}
        {tab === "contents" && (
          <ol ref={list}>
            {entries.map((entry, index) => (
              <li key={entry.key}>
                <button
                  aria-current={entry.current}
                  aria-description={entry.page ? `Page ${entry.page}` : undefined}
                  style={{ paddingLeft: 14 + entry.level * 18 }}
                  onClick={() => onPick(index)}
                >
                  <span>{entry.title}</span>
                  {entry.page ? <small aria-hidden="true">{entry.page}</small> : null}
                </button>
              </li>
            ))}
          </ol>
        )}
        {tab !== "contents" && tab !== "pages" && listed.length === 0 && (
          <p className="drawer-empty">
            {tab === "bookmarks"
              ? "No bookmarks yet. Tap the top corner of a page to fold it down, or use the bookmark button."
              : "No highlights yet. Select some text in the book to highlight it or add a note."}
          </p>
        )}
        {tab !== "contents" && tab !== "pages" && listed.length > 0 && (
          <ul className="marks">
            {listed.map((item) => {
              if ("extra" in item) {
                return (
                  <li key={item.extra.id}>
                    <button className="mark" onClick={item.extra.onPick}>
                      <b>{item.extra.title}</b>
                      <small>{item.extra.detail}</small>
                    </button>
                  </li>
                );
              }
              const { annotation } = item;
              const bookmark = annotation.kind === "bookmark";
              const where = [marks!.page?.(annotation), whereOf(annotation)].filter((part, at, all) => part && all.indexOf(part) === at);
              if (renaming === annotation.id) {
                return (
                  <li key={annotation.id}>
                    <BookmarkName annotation={annotation} onDone={() => setRenaming(null)} />
                  </li>
                );
              }
              return (
                <li key={annotation.id}>
                  <button className="mark" onClick={() => marks!.onPick(annotation)}>
                    {bookmark && annotation.text && <b>{annotation.text}</b>}
                    {(!bookmark || quoteOf(annotation)) && (
                      <q className={bookmark ? "plain" : undefined} style={{ "--tint": tint(annotation.color) } as CSSProperties}>
                        {quoteOf(annotation)}
                      </q>
                    )}
                    {!bookmark && annotation.text && <span className="mark-note">{annotation.text}</span>}
                    <small>{where.join(" · ") || "Bookmark"}</small>
                  </button>
                  {bookmark && (
                    <button className="icon-button" aria-label="Name this bookmark" title="Name this bookmark" onClick={() => setRenaming(annotation.id)}>
                      <PencilIcon />
                    </button>
                  )}
                  <button
                    className="icon-button"
                    aria-label={bookmark ? "Remove bookmark" : "Delete highlight"}
                    onClick={() => deleteAnnotation(annotation)}
                  >
                    <TrashIcon />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </aside>
  );
}

/** A bookmark's name, typed in its place in the list. */
export function BookmarkName({ annotation, onDone }: { annotation: Annotation; onDone: () => void }) {
  const [name, setName] = useState(annotation.text ?? "");
  const save = () => {
    const text = name.trim() || null;
    if (text !== annotation.text) changeAnnotation(annotation, { text });
    onDone();
  };
  return (
    <form
      className="mark-name"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <input
        className="input"
        autoFocus
        value={name}
        maxLength={120}
        placeholder="Name this bookmark"
        aria-label="Bookmark name"
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          onDone();
        }}
      />
      <button className="button small primary" type="submit">
        Save
      </button>
    </form>
  );
}

interface MarkBarProps {
  /** The colour in use, when changing an existing highlight. */
  color?: string | null;
  hasNote?: boolean;
  onColor: (color: Color) => void;
  onNote: () => void;
  onCopy?: () => void;
  /** Makes a picture of it to share. */
  onCard?: () => void;
  onDelete?: () => void;
  /** Carries a selection over onto the next page. */
  onExtend?: () => void;
  /** Asks who the selected name is. */
  onWho?: () => void;
}

/** The bar that appears for selected text or a tapped highlight. */
export function MarkBar({ color, hasNote, onColor, onNote, onCopy, onCard, onDelete, onExtend, onWho }: MarkBarProps) {
  return (
    <div className="mark-bar glass" role="toolbar" aria-label={onDelete ? "Highlight" : "Selected text"}>
      {COLORS.map((each) => (
        <button
          key={each}
          className="ink"
          style={{ "--tint": tint(each) } as CSSProperties}
          aria-label={`Highlight ${each}`}
          aria-pressed={color === each}
          onClick={() => onColor(each)}
        />
      ))}
      <span className="mark-bar-rule" />
      {onWho && (
        <button className="icon-button" aria-label="Who's this?" title="Who's this?" onClick={onWho}>
          <PersonIcon />
        </button>
      )}
      <button className="icon-button" aria-label={hasNote ? "Edit note" : "Add a note"} onClick={onNote}>
        <NoteIcon />
      </button>
      {onCopy && (
        <button className="icon-button" aria-label="Copy" onClick={onCopy}>
          <CopyIcon />
        </button>
      )}
      {onCard && (
        <button className="icon-button" aria-label="Make a quote card" title="Make a quote card" onClick={onCard}>
          <QuoteCardIcon />
        </button>
      )}
      {onExtend && (
        <button className="icon-button" aria-label="Continue onto the next page" title="Continue onto the next page" onClick={onExtend}>
          <OverleafIcon />
        </button>
      )}
      {onDelete && (
        <button className="icon-button" aria-label="Delete highlight" onClick={onDelete}>
          <TrashIcon />
        </button>
      )}
    </div>
  );
}

/** Takes some of the blue out of the page of an evening: white becomes cream, black stays black. */
export function WarmPage() {
  const tint = useWarmTint();
  return tint ? <div className="warm-page" aria-hidden="true" style={{ background: tint }} /> : null;
}

/** A footnote, over the page it is mentioned on. */
export function Footnote({ text, onGo, onClose }: { text: string; onGo: () => void; onClose: () => void }) {
  const box = useDialogFocus<HTMLElement>();
  return (
    <div
      className="scrim clear"
      onClick={(event) => event.target === event.currentTarget && onClose()}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      <section className="footnote glass" role="dialog" ref={box} aria-label="Footnote" tabIndex={-1}>
        <div className="footnote-text">
          {text.split("\n").map((line, index) => (
            <p key={index}>{line}</p>
          ))}
        </div>
        <div className="footnote-buttons">
          <button className="button small" onClick={onGo}>
            Go to it
          </button>
          <button className="button small primary" onClick={onClose}>
            Close
          </button>
        </div>
      </section>
    </div>
  );
}

interface NoteEditorProps {
  annotation: Annotation;
  onClose: () => void;
}

const colorOf = (annotation: Annotation): Color => (COLORS as readonly string[]).includes(annotation.color ?? "") ? (annotation.color as Color) : "yellow";

/** Writes or changes the note on a highlight, and its colour. */
export function NoteEditor({ annotation, onClose }: NoteEditorProps) {
  const [text, setText] = useState(annotation.text ?? "");
  const [color, setColor] = useState<Color>(colorOf(annotation));
  const box = useDialogFocus<HTMLFormElement>();
  const save = () => {
    const note = text.trim();
    if (note !== (annotation.text ?? "") || color !== colorOf(annotation)) {
      changeAnnotation(annotation, { text: note || null, kind: note ? "note" : "highlight", color });
    }
    onClose();
  };
  return (
    <div className="scrim" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <form
        className="sheet note-editor glass"
        role="dialog"
        ref={box}
        aria-label="Note"
        onKeyDown={(event) => {
          // Wherever the editor is shown, Escape puts it away unsaved.
          if (event.key !== "Escape") return;
          event.stopPropagation();
          onClose();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <h2>Note</h2>
        <q style={{ "--tint": tint(color) } as CSSProperties}>{quoteOf(annotation)}</q>
        <div className="note-colors" role="group" aria-label="Colour">
          {COLORS.map((each) => (
            <button
              type="button"
              key={each}
              className="ink"
              style={{ "--tint": tint(each) } as CSSProperties}
              aria-label={each[0]!.toUpperCase() + each.slice(1)}
              aria-pressed={color === each}
              onClick={() => setColor(each)}
            />
          ))}
        </div>
        <textarea
          autoFocus
          rows={5}
          value={text}
          placeholder="Write a note"
          aria-label="Note"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) save();
          }}
        />
        <div className="note-actions">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary">
            Save
          </button>
        </div>
      </form>
    </div>
  );
}
