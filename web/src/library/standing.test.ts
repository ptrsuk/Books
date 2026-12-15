import { describe, expect, it } from "vitest";
import type { BookState, BookStatus, ProgressRow } from "../api/types";
import { standing } from "./standing";

const at = (updated_at: number, percent: number, finished = false): ProgressRow => ({
  edition_id: `e${updated_at}`,
  locator: {},
  percent,
  finished,
  updated_at,
});
const said = (status: BookStatus | null, updated_at: number, extra: Partial<BookState> = {}): BookState => ({
  work_id: "w",
  status,
  rating: null,
  updated_at,
  ...extra,
});

describe("which shelf a book is on", () => {
  it("lets the newest position decide when nothing is said", () => {
    expect(standing(undefined, [])).toEqual({ status: null, at: 0 });
    expect(standing(undefined, [at(5, 0.2), at(9, 0)])).toEqual({ status: null, at: 9 });
    expect(standing(undefined, [at(5, 1, true), at(9, 0.3)])).toEqual({ status: "reading", at: 9 });
    expect(standing(said(null, 20, { rating: 4 }), [at(5, 1, true)])).toEqual({ status: "finished", at: 5 });
  });

  it("keeps a book finished by hand whatever is read afterwards", () => {
    expect(standing(said("finished", 10), [at(50, 0.1)])).toEqual({ status: "finished", at: 10 });
    expect(standing(said("finished", 10, { finished_at: 7 }), [])).toEqual({ status: "finished", at: 7 });
  });

  it("starts a wanted or given-up book when it is opened afterwards", () => {
    expect(standing(said("want", 10), [])).toEqual({ status: "want", at: 10 });
    expect(standing(said("want", 10), [at(5, 0.4)])).toEqual({ status: "want", at: 10 });
    expect(standing(said("want", 10), [at(15, 0.4)])).toEqual({ status: "reading", at: 15 });
    expect(standing(said("dropped", 10), [at(15, 0.4)])).toEqual({ status: "reading", at: 15 });
    expect(standing(said("dropped", 10), [at(5, 0.4)])).toEqual({ status: "dropped", at: 10 });
  });

  it("finishes a book that is read to the end after the state was set", () => {
    expect(standing(said("want", 10), [at(15, 1, true)])).toEqual({ status: "finished", at: 15 });
    expect(standing(said("reading", 10), [at(15, 1, true)])).toEqual({ status: "finished", at: 15 });
    // Finished before being marked as being read again: the person's word is newer.
    expect(standing(said("reading", 20), [at(15, 1, true)])).toEqual({ status: "reading", at: 20 });
  });

  it("orders a book being read by when it was last read", () => {
    expect(standing(said("reading", 10), [at(30, 0.5)])).toEqual({ status: "reading", at: 30 });
    expect(standing(said("reading", 10), [])).toEqual({ status: "reading", at: 10 });
  });
});
