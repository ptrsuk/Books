import { BookIcon, HeadphonesIcon } from "../ui/icons";

/** Read or listen: the same switch in the same place in the reader and the player. */
export function ModeSwitch({ mode, onSwitch }: { mode: "read" | "listen"; onSwitch: () => void }) {
  return (
    <div className="mode-switch" role="group" aria-label="Read or listen">
      <button aria-pressed={mode === "read"} aria-label={mode === "read" ? "Reading" : "Read from here"} onClick={mode === "read" ? undefined : onSwitch}>
        <BookIcon />
        <span>Read</span>
      </button>
      <button
        aria-pressed={mode === "listen"}
        aria-label={mode === "listen" ? "Listening" : "Listen from here"}
        onClick={mode === "listen" ? undefined : onSwitch}
      >
        <HeadphonesIcon />
        <span>Listen</span>
      </button>
    </div>
  );
}
