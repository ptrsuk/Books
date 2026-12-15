import { describe, expect, it } from "vitest";
import type { SessionRow } from "../api/types";
import { localDay, SessionClock } from "./clock";

function clock() {
  const saved: SessionRow[] = [];
  let next = 0;
  const made = new SessionClock("read", (row) => saved.push(row), () => `id-${++next}`);
  return { made, saved };
}

// Noon on a day in local time, so nothing here crosses midnight by accident.
const noon = new Date(2026, 11, 15, 12, 0, 0).getTime();
const s = 1000;

describe("SessionClock", () => {
  it("adds up the time between beats and saves about once a minute", () => {
    const { made, saved } = clock();
    for (let at = 0; at <= 150 * s; at += 15 * s) made.beat("book", noon + at);
    expect(saved.map((row) => row.duration_ms)).toEqual([60 * s, 120 * s]);
    expect(new Set(saved.map((row) => row.id)).size).toBe(1);
    expect(saved[1]!.updated_at).toBeGreaterThan(saved[0]!.updated_at);
    expect(saved[0]).toMatchObject({ edition_id: "book", kind: "read", started_at: noon, day: localDay(noon), deleted: false });
    made.end(noon + 155 * s);
    expect(saved.at(-1)!.duration_ms).toBe(155 * s);
  });

  it("leaves a pause out, and keeps the session when the pause is short", () => {
    const { made, saved } = clock();
    made.beat("book", noon);
    made.beat("book", noon + 15 * s);
    made.pause(noon + 20 * s);
    made.beat("book", noon + 200 * s);
    made.beat("book", noon + 215 * s);
    made.end(noon + 215 * s);
    expect(saved.at(-1)!.duration_ms).toBe(35 * s);
    expect(new Set(saved.map((row) => row.id)).size).toBe(1);
  });

  it("starts a new session after a long pause, for another book, and at midnight", () => {
    const { made, saved } = clock();
    made.beat("book", noon);
    made.beat("book", noon + 30 * s);
    made.beat("book", noon + 30 * s + 6 * 60 * s);
    made.beat("book", noon + 60 * s + 6 * 60 * s);
    made.beat("other", noon + 70 * s + 6 * 60 * s);
    made.beat("other", noon + 100 * s + 6 * 60 * s);
    made.end(noon + 100 * s + 6 * 60 * s);
    expect(saved.map((row) => [row.id, row.edition_id, row.duration_ms])).toEqual([
      ["id-1", "book", 30 * s],
      ["id-2", "book", 30 * s],
      ["id-3", "other", 30 * s],
    ]);

    const late = clock();
    const beforeMidnight = new Date(2026, 11, 15, 23, 59, 40).getTime();
    late.made.beat("book", beforeMidnight);
    late.made.beat("book", beforeMidnight + 15 * s);
    late.made.beat("book", beforeMidnight + 30 * s);
    late.made.beat("book", beforeMidnight + 45 * s);
    late.made.end(beforeMidnight + 45 * s);
    expect(late.saved.map((row) => row.day)).toEqual(["2026-12-15", "2026-12-16"]);
  });

  it("does not save a book that was opened and closed again", () => {
    const { made, saved } = clock();
    made.beat("book", noon);
    made.end(noon + 3 * s);
    expect(saved).toEqual([]);
  });
});
