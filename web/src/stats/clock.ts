import type { SessionRow } from "../api/types";

// Keeps the time spent reading or listening as sessions (docs/api.md,
// "Session"). Whoever is reading or playing calls `beat` every few seconds
// while that is really happening; the clock adds up the time between beats,
// leaves pauses out, and hands the session over to be synced about once a
// minute and when it ends.

/** How often a beat is expected while reading or playing goes on. */
export const BEAT_MS = 15_000;
/** Two beats further apart than this had a pause between them, which is not counted. */
const COUNTED_GAP_MS = 45_000;
/** A pause longer than this ends the session; what follows is a new one. */
const NEW_AFTER_MS = 5 * 60_000;
const SAVE_EVERY_MS = 60_000;
/** Shorter than this was a book opened and closed again, not reading. */
const SHORTEST_MS = 5_000;
const LONGEST_MS = 24 * 3_600_000;

/** The date on this device, as the server wants it: 2026-12-15. */
export function localDay(at: number): string {
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export class SessionClock {
  private row: SessionRow | null = null;
  private lastBeat = 0;
  private lastSaved = 0;
  private savedDuration = 0;

  constructor(
    private readonly kind: SessionRow["kind"],
    private readonly save: (row: SessionRow) => void,
    private readonly makeId: () => string,
  ) {}

  /** Reading or playing of this edition is going on at `now`. */
  beat(editionId: string, now = Date.now()) {
    const row = this.row;
    const gap = now - this.lastBeat;
    const same =
      row !== null &&
      row.edition_id === editionId &&
      row.day === localDay(now) &&
      gap >= 0 &&
      gap <= NEW_AFTER_MS &&
      row.duration_ms < LONGEST_MS;
    if (!row || !same) {
      // What is left of the old session is handed over as it stands.
      this.hand(now);
      this.row = {
        id: this.makeId(),
        edition_id: editionId,
        kind: this.kind,
        started_at: now,
        duration_ms: 0,
        day: localDay(now),
        updated_at: now,
        deleted: false,
      };
      this.lastBeat = now;
      this.lastSaved = now;
      this.savedDuration = 0;
      return;
    }
    if (gap <= COUNTED_GAP_MS) row.duration_ms = Math.min(LONGEST_MS, row.duration_ms + gap);
    this.lastBeat = now;
    if (now - this.lastSaved >= SAVE_EVERY_MS) this.hand(now);
  }

  /** A page of this many characters was read in this long: counted for the reading speed. */
  page(chars: number, ms: number) {
    const row = this.row;
    if (!row) return;
    const tookMs = (row.chars_ms ?? 0) + Math.round(ms);
    // Never more than the session itself; what is over belongs to the one before.
    if (tookMs > row.duration_ms + COUNTED_GAP_MS) return;
    row.chars = (row.chars ?? 0) + Math.round(chars);
    row.chars_ms = tookMs;
  }

  /** Reading or playing has stopped for now: count up to `now` and hand the session over. */
  pause(now = Date.now()) {
    const row = this.row;
    if (!row) return;
    const gap = now - this.lastBeat;
    if (gap > 0 && gap <= COUNTED_GAP_MS && row.day === localDay(now)) {
      row.duration_ms = Math.min(LONGEST_MS, row.duration_ms + gap);
      this.lastBeat = now;
    }
    this.hand(now);
  }

  /** The book was closed: the session is over. */
  end(now = Date.now()) {
    this.pause(now);
    this.row = null;
  }

  private hand(now: number) {
    const row = this.row;
    if (!row || row.duration_ms < SHORTEST_MS || row.duration_ms === this.savedDuration) return;
    row.updated_at = Math.max(now, row.updated_at + 1);
    this.savedDuration = row.duration_ms;
    this.lastSaved = now;
    // A page can be measured a moment before its time has been counted.
    const whole = (row.chars_ms ?? 0) <= row.duration_ms;
    this.save({ ...row, chars_ms: whole ? row.chars_ms : row.duration_ms, chars: whole ? row.chars : Math.round((row.chars! * row.duration_ms) / row.chars_ms!) });
  }
}
