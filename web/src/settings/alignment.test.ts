import { describe, expect, it } from "vitest";
import type { AlignmentJob, Edition, Work } from "../api/types";
import { alignerOf, alignerSeems, describeState, pairsOf, stateOf, UNCLAIMED_MS } from "./alignment";

const NOW = 1_800_000_000_000;
const edition = (id: string, kind: Edition["kind"], aligned: string[] = []) => ({ id, kind, aligned_with: aligned }) as Edition;
const work = (title: string, editions: Edition[]) => ({ id: title, title, sort_title: title.toLowerCase(), editions }) as Work;
const job = (status: AlignmentJob["status"], over: Partial<AlignmentJob> = {}): AlignmentJob => ({
  id: "j",
  ebook_edition_id: "e",
  audio_edition_id: "a",
  status,
  progress: 0,
  message: null,
  worker: null,
  created_at: NOW - 10_000,
  started_at: null,
  heartbeat_at: null,
  finished_at: null,
  ...over,
});

describe("pairs", () => {
  it("are every EPUB with every audiobook of the same title, or its PDF where there is none", () => {
    const works = [
      work("Zebra", [edition("e2", "epub"), edition("a2", "audio"), edition("a3", "audio")]),
      work("Apple", [edition("e", "epub"), edition("a", "audio"), edition("p", "pdf")]),
      work("Only text", [edition("x", "epub")]),
      work("Beta, a PDF", [edition("y", "pdf"), edition("z", "audio")]),
    ];
    expect(pairsOf(works).map((pair) => `${pair.ebook.id}+${pair.audio.id}`)).toEqual(["e+a", "y+z", "e2+a2", "e2+a3"]);
  });
});

describe("where a pair stands", () => {
  const pair = (aligned = false) => pairsOf([work("Book", [edition("e", "epub", aligned ? ["a"] : []), edition("a", "audio")])])[0]!;

  it("goes by the map when there is one, and by the newest job otherwise", () => {
    expect(stateOf(pair(), [], NOW).kind).toBe("none");
    expect(stateOf(pair(true), [], NOW).kind).toBe("ready");
    expect(stateOf(pair(true), [job("failed")], NOW).kind).toBe("ready");
    expect(stateOf(pair(), [job("failed", { created_at: NOW - 5000 }), job("done", { created_at: NOW - 9000 })], NOW).kind).toBe("failed");
    // Being made again shows as that, even with an older map in place.
    expect(stateOf(pair(true), [job("running", { started_at: NOW - 1000 })], NOW).kind).toBe("running");
    expect(stateOf(pair(), [job("queued", { ebook_edition_id: "other" })], NOW).kind).toBe("none");
  });

  it("says so when the audiobook is a different version of the book", () => {
    const told = pair();
    told.ebook.differs_from = ["a"];
    expect(stateOf(told, [job("done")], NOW)).toEqual({ kind: "differs" });
    expect(describeState({ kind: "differs" })).toContain("different version");
    expect(stateOf(told, [job("running", { started_at: NOW - 1000 })], NOW).kind).toBe("running");
  });

  it("notices a job nobody takes, and a worker gone quiet", () => {
    expect(stateOf(pair(), [job("queued")], NOW)).toMatchObject({ kind: "waiting", unclaimed: false });
    expect(stateOf(pair(), [job("queued", { created_at: NOW - UNCLAIMED_MS - 1 })], NOW)).toMatchObject({ kind: "waiting", unclaimed: true });
    expect(stateOf(pair(), [job("running", { started_at: NOW - 3_600_000, heartbeat_at: NOW - 60_000 })], NOW)).toMatchObject({ silent: false });
    expect(stateOf(pair(), [job("running", { started_at: NOW - 3_600_000, heartbeat_at: NOW - 20 * 60_000 })], NOW)).toMatchObject({ silent: true });
  });
});

describe("whether an aligner is running", () => {
  it("is told from the jobs alone", () => {
    expect(alignerSeems([], NOW)).toBe("unknown");
    expect(alignerSeems([job("queued")], NOW)).toBe("unknown");
    expect(alignerSeems([job("queued", { created_at: NOW - 5 * 60_000 })], NOW)).toBe("missing");
    expect(alignerSeems([job("queued", { created_at: NOW - 5 * 60_000 }), job("running", { heartbeat_at: NOW - 30_000 })], NOW)).toBe("working");
    expect(alignerSeems([job("queued", { created_at: NOW - 5 * 60_000 }), job("running", { heartbeat_at: NOW - 60 * 60_000 })], NOW)).toBe("missing");
  });
});

describe("what a waiting pair is waiting for", () => {
  const old = { kind: "waiting", job: job("queued", { created_at: NOW - 60 * 60_000 }), unclaimed: true } as const;
  const said = (answer: Parameters<typeof alignerOf>[0]) => describeState(old, alignerOf(answer, NOW));

  it("is its turn while an aligner is there, however long that takes", () => {
    expect(said({ jobs: [old.job], aligner_seen_at: NOW - 5000 })).toBe("Waiting for its turn.");
    expect(said({ jobs: [old.job] })).toBe("Waiting, and nothing has taken it up.");
  });

  it("is the download, or another try, when the built-in one says so", () => {
    expect(said({ jobs: [old.job], aligner: { preparing: true, problem: null } })).toContain("downloading");
    expect(said({ jobs: [old.job], aligner: { preparing: false, problem: "no internet" } })).toContain("try again by itself");
  });
});
