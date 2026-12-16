import { useDialogFocus } from "../ui/dialog";
import { useState, type CSSProperties, type ReactNode } from "react";
import type { Annotation } from "../api/types";
import { goBack } from "../router";
import { BackIcon, CopyIcon, ListIcon, NoteIcon, OverleafIcon, SearchIcon, TextIcon, TrashIcon } from "../ui/icons";
import { COLORS, changeAnnotation, deleteAnnotation, quoteOf, tint, whereOf, type Color } from "./annotations";
import type { Theme } from "./prefs";

/** The reader's colours, handed to CSS so the bars match the page. */
export function themeProps(theme: Theme) {
  return {
    // The bars and drawers follow the page, not the rest of the app.
    "data-theme": theme.dark ? "dark" : "light",
    style: { "--page": theme.background, "--ink": theme.text } as CSSProperties,
  };
}

interface TopProps {
  title: string;
  visible: boolean;
  onContents: (() => void) | null;
  onSettings: () => void;
  onSearch?: () => void;
  children?: ReactNode;
}

/** The bar over the page: back, title, contents and display settings. */
export function ReaderTop({ title, visible, onContents, onSettings, onSearch, children }: TopProps) {
  return (
    <header className="reader-bar top glass" data-visible={visible} inert={!visible}>
      <button className="icon-button" aria-label="Back to the library" onClick={goBack}>
        <BackIcon />
      </button>
      <h1>{title}</h1>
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

interface ContentsProps {
  entries: { title: string; level: number; current: boolean; key: string }[];
  onPick: (index: number) => void;
  onClose: () => void;
  /** Bookmarks and highlights, shown on their own tabs. */
  marks?: {
    all: Annotation[];
    onPick: (annotation: Annotation) => void;
    /** False where text cannot be highlighted yet, as in PDFs. */
    highlights?: boolean;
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

/** The drawer beside the page: the table of contents, and what the reader marked. */
export function Contents({ entries, onPick, onClose, marks, pages }: ContentsProps) {
  const tabs = TABS.filter((tab) => {
    if (tab.id === "contents") return entries.length > 0;
    if (tab.id === "pages") return pages !== undefined;
    return marks !== undefined && (tab.id === "bookmarks" || marks.highlights !== false);
  });
  const [tab, setTab] = useState<Tab>(tabs[0]?.id ?? "contents");
  const box = useDialogFocus<HTMLElement>();
  const shown = (marks?.all ?? []).filter((annotation) =>
    tab === "bookmarks" ? annotation.kind === "bookmark" : annotation.kind !== "bookmark",
  );
  return (
    <div className="scrim clear" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <aside className="drawer glass" role="dialog" ref={box} aria-label={TABS.find((each) => each.id === tab)!.label}>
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
          <ol>
            {entries.map((entry, index) => (
              <li key={entry.key}>
                <button
                  aria-current={entry.current}
                  style={{ paddingLeft: 14 + entry.level * 18 }}
                  onClick={() => onPick(index)}
                  ref={
                    entry.current
                      ? (element) => {
                          element?.scrollIntoView({ block: "center" });
                        }
                      : undefined
                  }
                >
                  {entry.title}
                </button>
              </li>
            ))}
          </ol>
        )}
        {tab !== "contents" && tab !== "pages" && shown.length === 0 && (
          <p className="drawer-empty">
            {tab === "bookmarks"
              ? "No bookmarks yet. Use the bookmark button at the top of the page to add one."
              : "No highlights yet. Select some text in the book to highlight it or add a note."}
          </p>
        )}
        {tab !== "contents" && tab !== "pages" && shown.length > 0 && (
          <ul className="marks">
            {shown.map((annotation) => (
              <li key={annotation.id}>
                <button className="mark" onClick={() => marks!.onPick(annotation)}>
                  {annotation.kind !== "bookmark" && (
                    <q style={{ "--tint": tint(annotation.color) } as CSSProperties}>{quoteOf(annotation)}</q>
                  )}
                  {annotation.text && <span className="mark-note">{annotation.text}</span>}
                  <small>{whereOf(annotation) || "Bookmark"}</small>
                </button>
                <button
                  className="icon-button"
                  aria-label={annotation.kind === "bookmark" ? "Remove bookmark" : "Delete highlight"}
                  onClick={() => deleteAnnotation(annotation)}
                >
                  <TrashIcon />
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>
    </div>
  );
}

interface MarkBarProps {
  /** The colour in use, when changing an existing highlight. */
  color?: string | null;
  hasNote?: boolean;
  onColor: (color: Color) => void;
  onNote: () => void;
  onCopy?: () => void;
  onDelete?: () => void;
  /** Carries a selection over onto the next page. */
  onExtend?: () => void;
}

/** The bar that appears for selected text or a tapped highlight. */
export function MarkBar({ color, hasNote, onColor, onNote, onCopy, onDelete, onExtend }: MarkBarProps) {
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
      <button className="icon-button" aria-label={hasNote ? "Edit note" : "Add a note"} onClick={onNote}>
        <NoteIcon />
      </button>
      {onCopy && (
        <button className="icon-button" aria-label="Copy" onClick={onCopy}>
          <CopyIcon />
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
