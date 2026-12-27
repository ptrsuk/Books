import { useDialogFocus } from "./dialog";
import { useEffect } from "react";
import { useRoute, type Route } from "../router";
import { Store, useStore } from "../store";
import { CloseIcon } from "./icons";

// The keys that work on each screen, and the list of them that "?" brings up.
// The keys themselves are handled by the screens; this is what they promise.

type Keys = [keys: string, does: string][];

const LIBRARY: Keys = [["/", "Search the library"]];
const READING: Keys = [
  ["→  Space  Page Down", "Next page"],
  ["←  Shift Space  Page Up", "Previous page"],
  ["C", "Contents, highlights and bookmarks"],
  ["B", "Bookmark this page"],
  ["L", "Switch to the audiobook, at this page"],
  ["P", "Read aloud from this page, or pause"],
  ["H", "Turn the pages, or scroll, by itself"],
  ["S", "Speed reading: one word at a time"],
  ["R", "Show or hide the reading ruler"],
  ["↑  ↓", "Move the ruler"],
  ["D", "Display settings"],
  ["M", "Show the menu bar and move to it"],
  ["/  or  Ctrl F", "Search in the book"],
  ["Esc", "Close what is open"],
];
const LISTENING: Keys = [
  ["Space", "Play or pause"],
  ["←  →", "Skip back or forward"],
  ["[  ]", "Previous or next chapter"],
  ["C", "Chapters and bookmarks"],
  ["B", "Bookmark this moment"],
  ["R", "Switch to the book, at this moment"],
  ["Esc", "Close what is open"],
];

function keysFor(route: Route): { title: string; keys: Keys } {
  if (route.name === "read") return { title: "While reading", keys: READING };
  if (route.name === "listen") return { title: "While listening", keys: LISTENING };
  return { title: "In the library", keys: LIBRARY };
}

const open = new Store(false);

/** True for a key press meant for a field or a dialog, not for the screen. */
export function typing(event: KeyboardEvent): boolean {
  const target = event.target as HTMLElement | null;
  return Boolean(target?.closest?.("input, select, textarea, [contenteditable]"));
}

/** Shows the list of keys when "?" is pressed. Returns whether it was. */
export function helpKey(event: KeyboardEvent): boolean {
  if (event.key !== "?" || event.metaKey || event.ctrlKey || event.altKey || typing(event)) return false;
  event.preventDefault();
  open.set((shown) => !shown);
  return true;
}

/** Puts the list away; for screens that hear Escape where the window does not. */
export const closeHelp = () => open.set(false);

export function ShortcutHelp() {
  const shown = useStore(open);
  const route = useRoute();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (helpKey(event)) return;
      if (event.key === "Escape") open.set(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // The list belongs to the screen it was asked for on.
  useEffect(() => open.set(false), [route.name]);
  if (!shown) return null;
  return <HelpPanel route={route} />;
}

function HelpPanel({ route }: { route: Route }) {
  const box = useDialogFocus<HTMLDivElement>();
  const { title, keys } = keysFor(route);
  return (
    <div className="shortcut-scrim" onClick={() => open.set(false)}>
      <div
        className="shortcut-help glass"
        role="dialog"
        ref={box}
        aria-label="Keyboard shortcuts"
        onClick={(event) => event.stopPropagation()}
      >
        <header>
          <h2>Keyboard shortcuts</h2>
          <button className="icon-button" aria-label="Close" onClick={() => open.set(false)}>
            <CloseIcon />
          </button>
        </header>
        <h3>{title}</h3>
        <dl>
          {[...keys, ["?", "Show or hide this list"] as [string, string]].map(([key, does]) => (
            <div key={key}>
              <dt>
                {key.split("  ").map((part, index) =>
                  part === "or" ? <span key={index}> or </span> : <kbd key={index}>{part}</kbd>,
                )}
              </dt>
              <dd>{does}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
