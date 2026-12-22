import type { AlignmentJob, AlignmentJobs, BuiltInAligner, Edition, Work } from "../api/types";

/** A book and an audiobook of the same title: what can be lined up for switching between reading and listening. */
export interface Pair {
  work: Work;
  ebook: Edition;
  audio: Edition;
}

export function pairsOf(works: Work[]): Pair[] {
  const pairs: Pair[] = [];
  for (const work of works) {
    const audio = work.editions.filter((edition) => edition.kind === "audio");
    // Every EPUB; a PDF only where there is no EPUB of the title.
    const epubs = work.editions.filter((edition) => edition.kind === "epub");
    for (const ebook of epubs.length > 0 ? epubs : work.editions.filter((edition) => edition.kind === "pdf")) {
      for (const recording of audio) pairs.push({ work, ebook, audio: recording });
    }
  }
  return pairs.sort((a, b) => a.work.sort_title.localeCompare(b.work.sort_title));
}

/** A job nobody has taken for this long means no aligner is running (one asks for work every few seconds). */
export const UNCLAIMED_MS = 90_000;
/** The server hands a running job to another worker after this much silence. */
export const SILENT_MS = 15 * 60_000;

export type PairState =
  | { kind: "ready" }
  | { kind: "differs" }
  | { kind: "none" }
  | { kind: "waiting"; job: AlignmentJob; unclaimed: boolean }
  | { kind: "running"; job: AlignmentJob; silent: boolean }
  | { kind: "failed"; job: AlignmentJob };

/** Where one pair stands, from the library's word on maps and the newest job for the pair. */
export function stateOf(pair: Pair, jobs: AlignmentJob[], now: number): PairState {
  const job = jobs
    .filter((entry) => entry.ebook_edition_id === pair.ebook.id && entry.audio_edition_id === pair.audio.id)
    .sort((a, b) => b.created_at - a.created_at)[0];
  if (job?.status === "queued") return { kind: "waiting", job, unclaimed: now - job.created_at > UNCLAIMED_MS };
  if (job?.status === "running") return { kind: "running", job, silent: now - (job.heartbeat_at ?? job.started_at ?? job.created_at) > SILENT_MS };
  // A map is what counts: it may have been made by hand, or before the jobs were cleared.
  if (pair.ebook.aligned_with?.includes(pair.audio.id)) return { kind: "ready" };
  if (pair.ebook.differs_from?.includes(pair.audio.id)) return { kind: "differs" };
  if (job?.status === "failed") return { kind: "failed", job };
  return { kind: "none" };
}

const percent = (fraction: number) => `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`;

/** What to say under a pair's title; `aligner` is what is known of the one that does the work. */
export function describeState(state: PairState, aligner?: Aligner): string {
  switch (state.kind) {
    case "ready":
      return "Ready: you can switch between reading and listening at the same sentence.";
    case "differs":
      return "A different version: this audiobook tells the book too differently to follow it (a full-cast or rewritten one, or another language, say). Reading and listening each keep their own place.";
    case "none":
      return "Not lined up yet.";
    case "waiting":
      if (aligner?.builtIn?.preparing) return "Waiting: the server is downloading what it needs to listen, about 200 MB. That happens once.";
      if (aligner?.builtIn?.problem) return "Waiting: the server will try again by itself.";
      return state.unclaimed && aligner?.seems !== "working" ? "Waiting, and nothing has taken it up." : "Waiting for its turn.";
    case "running":
      return state.silent
        ? `Stopped at ${percent(state.job.progress)}: the aligner has gone quiet. It is handed out again when one asks for work.`
        : `Listening to the audiobook: ${percent(state.job.progress)}${state.job.message ? ` (${state.job.message})` : ""}`;
    case "failed":
      return `Did not work: ${state.job.message ?? "no reason given"}`;
  }
}

/** The aligner, as far as the server's answer tells. */
export interface Aligner {
  seems: "working" | "missing" | "unknown";
  /** The one built into the server; null when it is off, or on a server from before it had one. */
  builtIn: BuiltInAligner | null;
}

export const alignerOf = (answer: AlignmentJobs, now: number): Aligner => ({
  seems: alignerSeems(answer.jobs, now, answer.aligner_seen_at ?? null),
  builtIn: answer.aligner ?? null,
});

/** An aligner asks for work every half minute, or reports on what it is doing. */
const SEEN_MS = 3 * 60_000;

/**
 * Whether an aligner is at work: by when the server last heard from one, or on
 * an older server as far as the jobs show.
 */
export function alignerSeems(jobs: AlignmentJob[], now: number, seenAt: number | null = null): "working" | "missing" | "unknown" {
  if (seenAt !== null && now - seenAt < SEEN_MS) return "working";
  const alive = jobs.some((job) => job.status === "running" && now - (job.heartbeat_at ?? job.started_at ?? job.created_at) <= SILENT_MS);
  if (alive) return "working";
  const waiting = jobs.filter((job) => job.status === "queued");
  if (waiting.some((job) => now - job.created_at > UNCLAIMED_MS)) return "missing";
  return "unknown";
}
