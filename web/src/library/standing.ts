import type { BookState, BookStatus, ProgressRow, Work } from "../api/types";

// Which shelf a book is on: the same rule as the server's (docs/api.md,
// "Which shelf a book is on"), applied here to what has been synced so the
// library is right with no connection too.

export interface Standing {
  status: BookStatus | null;
  /** When it came to stand there: last read, finished, or put on the list. */
  at: number;
}

export function standing(state: BookState | undefined, positions: ProgressRow[]): Standing {
  // The newest position speaks for the work.
  const latest = positions.reduce<ProgressRow | undefined>(
    (newest, row) => (!newest || row.updated_at > newest.updated_at ? row : newest),
    undefined,
  );
  const read: Standing | undefined = latest && {
    status: latest.finished ? "finished" : latest.percent > 0 ? "reading" : null,
    at: latest.updated_at,
  };
  // Nothing said, or a rating only: the reading decides.
  if (!state?.status) return read ?? { status: null, at: 0 };
  const said = state.status;
  const saidAt = state.updated_at;
  // "Finished" stands whatever is read afterwards.
  if (said === "finished") return { status: "finished", at: state.finished_at ?? saidAt };
  // Reading moves a book forward, never back.
  if (read?.status === "finished" && read.at > saidAt) return { status: "finished", at: read.at };
  if (said === "reading") return { status: "reading", at: Math.max(read?.at ?? 0, saidAt) };
  if (read?.status === "reading" && read.at > saidAt) return { status: "reading", at: read.at };
  return { status: said, at: saidAt };
}

export function standingOf(
  work: Work,
  progress: Record<string, ProgressRow>,
  states: Record<string, BookState>,
): Standing {
  const positions = work.editions.map((edition) => progress[edition.id]).filter((row) => row !== undefined);
  return standing(states[work.id], positions);
}

export const STATUS_LABEL: Record<BookStatus, string> = {
  want: "Want to read",
  reading: "Reading",
  finished: "Finished",
  dropped: "Given up",
};
