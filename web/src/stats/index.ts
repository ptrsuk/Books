import { useEffect } from "react";
import { uuid } from "../reader/annotations";
import { getSession } from "../session";
import { getSync } from "../sync";
import { BEAT_MS, SessionClock } from "./clock";

// Where the time spent reading and listening is measured. Sessions are
// queued with everything else that syncs, so time read offline is sent later.

const save = (row: Parameters<ReturnType<typeof getSync>["saveSession"]>[0]) => {
  // Signed out in the meantime: there is nobody to count the time for.
  if (getSession()) getSync().saveSession(row);
};

const reading = new SessionClock("read", save, uuid);
const listening = new SessionClock("listen", save, uuid);

/** A page left open and untouched for this long is not being read. */
const IDLE_MS = 3 * 60_000;
let lastActivity = 0;

/** The reader did something: turned a page, scrolled, tapped. */
export function readingActivity() {
  lastActivity = Date.now();
}

/** Counts the time a book is open, on show, and being used. */
export function useReadingSession(editionId: string) {
  useEffect(() => {
    readingActivity();
    const beat = () => {
      if (document.visibilityState === "visible" && Date.now() - lastActivity < IDLE_MS) reading.beat(editionId);
    };
    beat();
    const timer = window.setInterval(beat, BEAT_MS);
    const events = ["keydown", "pointerdown", "wheel", "touchstart", "scroll"] as const;
    for (const event of events) window.addEventListener(event, readingActivity, { capture: true, passive: true });
    const hidden = () => {
      if (document.visibilityState === "visible") return beat();
      reading.pause();
      getSync().leave();
    };
    const leaving = () => {
      reading.pause();
      getSync().leave();
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", leaving);
    return () => {
      window.clearInterval(timer);
      for (const event of events) window.removeEventListener(event, readingActivity, { capture: true });
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", leaving);
      reading.end();
    };
  }, [editionId]);
}

/** A page was read, and not only leafed past. */
export function pageRead(chars: number, ms: number) {
  reading.page(chars, ms);
}

let playing: { editionId: string; timer: number } | null = null;

/** The player started or stopped playing an audiobook. */
export function listeningChanged(editionId: string | null) {
  if (playing && playing.editionId === editionId) return;
  if (playing) {
    window.clearInterval(playing.timer);
    listening.end();
    playing = null;
  }
  if (!editionId) return;
  listening.beat(editionId);
  playing = { editionId, timer: window.setInterval(() => listening.beat(editionId), BEAT_MS) };
}

/** A length of time for people: "25 min", "3 h 05 min". */
export function formatTime(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return ms > 0 ? "under a minute" : "0 min";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}
