import type { CSSProperties, ReactNode } from "react";
import { goBack } from "../router";
import { BackIcon, ListIcon, TextIcon } from "../ui/icons";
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
  children?: ReactNode;
}

/** The bar over the page: back, title, contents and display settings. */
export function ReaderTop({ title, visible, onContents, onSettings, children }: TopProps) {
  return (
    <header className="reader-bar top glass" data-visible={visible} inert={!visible}>
      <button className="icon-button" aria-label="Back to the library" onClick={goBack}>
        <BackIcon />
      </button>
      <h1>{title}</h1>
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
}

export function Contents({ entries, onPick, onClose }: ContentsProps) {
  return (
    <div className="scrim clear" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <aside className="drawer glass" role="dialog" aria-label="Contents">
        <h2>Contents</h2>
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
      </aside>
    </div>
  );
}
