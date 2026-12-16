import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../api/client";
import type { Annotation, ProgressRow, PullResponse, PushResponse, PushResult } from "../api/types";
import { SyncEngine } from "./engine";
import { decide } from "./merge";

// The awkward cases: long spells offline, two devices, clocks that are wrong,
// a server put back from a backup, two tabs of one browser. Each is played
// against a small stand-in server that applies the real merge rule, with the
// clock in the test's hands.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = Date.UTC(2026, 11, 16, 9);

/** A stand-in for the server: rows by key, a change number per write, the shared merge rule. */
class Server {
  progress = new Map<string, ProgressRow & { seq: number }>();
  annotations = new Map<string, Annotation & { seq: number }>();
  seq = 0;
  /** As the real server: a name for this run of numbers, renewed by a restore. Undefined plays an older server. */
  history: string | undefined = "first";
  /** The server's own clock, which is always right. */
  now = START;
  reachable = true;
  pushes = 0;

  private judge<Row extends { updated_at: number }>(table: Map<string, Row & { seq: number }>, id: string, row: Row): PushResult<Row> {
    const held = table.get(id);
    const verdict = decide(held?.updated_at, row.updated_at, this.now);
    if (verdict.result === "rejected") return { id, status: "rejected", reason: verdict.reason };
    if (verdict.result === "applied") table.set(id, { ...row, seq: ++this.seq });
    const { seq: _, ...current } = table.get(id)!;
    return { id, status: verdict.result, current: current as unknown as Row };
  }

  api(deviceId: string): Api {
    const stamp = <Row>(row: Row) => ({ ...row, device_id: deviceId });
    return {
      token: "t",
      mediaUrl: (path: string) => `http://books.test/api${path}`,
      push: async (rows: ProgressRow[], notes: Annotation[] = []): Promise<PushResponse> => {
        if (!this.reachable) throw new TypeError("Failed to fetch");
        this.pushes += 1;
        if (rows.length > 2000 || notes.length > 2000) throw new Error("more than 2000 rows in one push");
        return {
          progress: rows.map((row) => this.judge(this.progress, row.edition_id, stamp(row))),
          annotations: notes.map((row) => this.judge(this.annotations, row.id, stamp(row))),
          collections: [],
          states: [],
          seq: this.seq,
        } as PushResponse;
      },
      pull: async (since: number): Promise<PullResponse> => {
        if (!this.reachable) throw new TypeError("Failed to fetch");
        const after = <Row extends { seq: number }>(table: Map<string, Row>) =>
          [...table.values()].filter((row) => row.seq > since).map(({ seq: _, ...row }) => row);
        return {
          progress: after(this.progress) as ProgressRow[],
          annotations: after(this.annotations) as Annotation[],
          seq: this.seq,
          history: this.history,
          has_more: false,
          library_version: 1,
        };
      },
    } as unknown as Api;
  }
}

const highlight = (id: string, text: string | null = null): Omit<Annotation, "updated_at" | "device_id"> => ({
  id,
  edition_id: "book",
  kind: text ? "note" : "highlight",
  color: "yellow",
  text,
  locator: { href: "c1.xhtml" },
  created_at: START,
  deleted: false,
});

let server: Server;
/** This device's clock, which a test may set wrong. */
let clock: number;
const device = (name: string, storage = `sync.${name}`) => new SyncEngine(server.api(name), name, storage);
const tick = (ms: number) => {
  clock += ms;
  server.now += ms;
};

beforeEach(() => {
  localStorage.clear();
  server = new Server();
  clock = START;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
});
afterEach(() => vi.restoreAllMocks());

describe("a long spell offline", () => {
  it("sends everything in order of arrival back online, however much there is", async () => {
    // Months of marking with the server switched off, as the browser saved it.
    const waiting = Object.fromEntries(
      Array.from({ length: 4500 }, (_, n) => [`h${n}`, { ...highlight(`h${n}`), updated_at: START, device_id: "phone" }]),
    );
    localStorage.setItem("sync.phone", JSON.stringify({ annotations: waiting, annotationQueue: waiting, collections: {}, states: {}, ink: {}, seq: 0 }));
    const phone = device("phone");
    server.reachable = false;
    phone.setProgress("book", { n: 1 }, 0.5);
    await phone.push();
    expect(phone.status.get()).toBe("offline");
    expect(server.annotations.size).toBe(0);

    server.reachable = true;
    await phone.sync();
    // Three batches of at most 2000, in one go: nothing is left waiting for the next change.
    expect(server.annotations.size).toBe(4500);
    expect(server.progress.get("book")?.percent).toBe(0.5);
    expect(server.pushes).toBe(3);
    await phone.push();
    expect(server.pushes).toBe(3);
  });

  it("keeps what was read offline on this device when another device read less, later in the day", async () => {
    const phone = device("phone");
    const tablet = device("tablet");
    server.reachable = false;
    phone.setProgress("book", { n: 1 }, 0.8);
    server.reachable = true;
    tick(HOUR);
    tablet.setProgress("book", { n: 2 }, 0.3);
    await tablet.sync();

    // The phone comes back with an older change: the tablet's later one stands, and the phone is told.
    const told: number[] = [];
    phone.onRemote("book", (row) => told.push(row.percent));
    await phone.sync();
    expect(server.progress.get("book")?.percent).toBe(0.3);
    expect(phone.get("book")?.percent).toBe(0.3);
    expect(told).toEqual([0.3]);
  });

  it("does not bring back a highlight that was deleted elsewhere while this device was away", async () => {
    const phone = device("phone");
    const tablet = device("tablet");
    phone.saveAnnotation(highlight("h1"));
    await phone.sync();
    await tablet.sync();

    server.reachable = false;
    tick(HOUR);
    phone.saveAnnotation({ ...phone.annotations.get().h1!, text: "a note written on the train", kind: "note" });
    server.reachable = true;
    tick(HOUR);
    tablet.saveAnnotation({ ...tablet.annotations.get().h1!, deleted: true });
    await tablet.sync();

    await phone.sync();
    expect(server.annotations.get("h1")?.deleted).toBe(true);
    expect(phone.annotations.get().h1?.deleted).toBe(true);
  });

  it("keeps a note written after the other device's deletion: the later word wins", async () => {
    const phone = device("phone");
    const tablet = device("tablet");
    phone.saveAnnotation(highlight("h1"));
    await phone.sync();
    await tablet.sync();
    tick(HOUR);
    tablet.saveAnnotation({ ...tablet.annotations.get().h1!, deleted: true });
    await tablet.sync();
    tick(HOUR);
    server.reachable = false;
    phone.saveAnnotation({ ...phone.annotations.get().h1!, text: "still wanted", kind: "note" });
    server.reachable = true;
    await phone.sync();
    await tablet.sync();
    expect(tablet.annotations.get().h1).toMatchObject({ deleted: false, text: "still wanted" });
  });
});

describe("an answer that never arrives", () => {
  it("sends the change again and settles when the server already has it", async () => {
    const phone = device("phone");
    phone.setProgress("book", { n: 1 }, 0.4);
    // The server takes the push, and the connection drops before the answer.
    const api = server.api("phone");
    const real = api.push;
    let dropped = false;
    (phone as unknown as { api: Api }).api = {
      ...api,
      push: async (...parts: Parameters<Api["push"]>) => {
        const answer = await real(...parts);
        if (!dropped) {
          dropped = true;
          throw new TypeError("Failed to fetch");
        }
        return answer;
      },
    } as Api;
    await phone.push();
    expect(phone.status.get()).toBe("offline");
    expect(server.progress.get("book")?.percent).toBe(0.4);
    await phone.sync();
    expect(phone.status.get()).toBe("idle");
    expect(phone.get("book")?.percent).toBe(0.4);
    const before = server.pushes;
    await phone.push();
    expect(server.pushes).toBe(before);
  });
});

describe("a device whose clock is wrong", () => {
  it("holds its changes while the clock is days ahead and sends them once it is put right", async () => {
    const phone = device("phone");
    clock = START + 3 * DAY;
    phone.saveAnnotation(highlight("h1", "written with the date set wrong"));
    phone.setProgress("book", { n: 1 }, 0.6);
    await phone.sync();
    expect(server.annotations.size).toBe(0);
    expect(phone.clockAhead.get()).toBe(true);
    // Still here after a reload, still waiting.
    const reloaded = device("phone");
    expect(reloaded.annotations.get().h1?.text).toBe("written with the date set wrong");

    clock = START + HOUR;
    server.now = START + HOUR;
    await reloaded.sync();
    expect(reloaded.clockAhead.get()).toBe(false);
    expect(server.annotations.get("h1")?.text).toBe("written with the date set wrong");
    expect(server.progress.get("book")).toMatchObject({ percent: 0.6, updated_at: START + HOUR });
    // And the next thing read is not dated days ahead either.
    tick(60_000);
    reloaded.setProgress("book", { n: 2 }, 0.7);
    expect(reloaded.get("book")?.updated_at).toBe(clock);
  });

  it("is not shut out of the book for days by a row it wrote under the wrong clock", async () => {
    // What an earlier version left behind: a row dated days ahead that the server refused and nobody kept trying.
    localStorage.setItem(
      "sync.phone",
      JSON.stringify({ progress: { book: { edition_id: "book", locator: { n: 1 }, percent: 0.6, finished: false, updated_at: START + 3 * DAY, device_id: "phone" } }, queue: {}, annotations: {}, collections: {}, states: {}, ink: {}, seq: 0 }),
    );
    const phone = device("phone");
    const tablet = device("tablet");
    tablet.setProgress("book", { n: 2 }, 0.9);
    await tablet.sync();
    await phone.sync();
    expect(phone.get("book")?.percent).toBe(0.9);
  });

  it("loses to the other device while its clock is behind, and does not go back in time against itself", async () => {
    const phone = device("phone");
    const tablet = device("tablet");
    tablet.setProgress("book", { n: 1 }, 0.2);
    await tablet.sync();
    await phone.sync();
    // The phone's clock is two hours slow. Its new place still counts as newer than the row it holds.
    clock = START - 2 * HOUR;
    phone.setProgress("book", { n: 2 }, 0.5);
    expect(phone.get("book")!.updated_at).toBeGreaterThan(START);
    await phone.sync();
    expect(server.progress.get("book")?.percent).toBe(0.5);
  });
});

describe("a server put back from an older copy", () => {
  it("is offered what this browser still holds, so nothing read or marked since is lost", async () => {
    const phone = device("phone");
    phone.saveAnnotation(highlight("old"));
    phone.setProgress("book", { n: 1 }, 0.2);
    await phone.sync();
    const backup = { progress: new Map(server.progress), annotations: new Map(server.annotations), seq: server.seq };

    tick(DAY);
    phone.saveAnnotation(highlight("new", "made after the backup"));
    phone.setProgress("book", { n: 2 }, 0.7);
    await phone.sync();
    expect(server.annotations.size).toBe(2);

    // The disk dies; yesterday's backup is restored.
    server.progress = backup.progress;
    server.annotations = backup.annotations;
    server.seq = backup.seq;
    tick(HOUR);
    await phone.sync();
    expect(server.annotations.get("new")?.text).toBe("made after the backup");
    expect(server.progress.get("book")?.percent).toBe(0.7);

    // Another device that never saw the lost day gets it too.
    const tablet = device("tablet");
    await tablet.sync();
    expect(tablet.annotations.get().new?.text).toBe("made after the backup");
    expect(tablet.get("book")?.percent).toBe(0.7);
  });

  it("notices a restore that another device has already written to", async () => {
    const phone = device("phone");
    phone.saveAnnotation(highlight("old"));
    await phone.sync();
    const backup = { annotations: new Map(server.annotations), seq: server.seq };
    tick(HOUR);
    phone.saveAnnotation(highlight("new", "made after the backup"));
    phone.saveAnnotation({ ...phone.annotations.get().old!, deleted: true });
    await phone.sync();

    // Restored: the numbering jumps far ahead and the history has a new name.
    server.annotations = backup.annotations;
    server.seq = backup.seq + 1_000_000;
    server.history = "second";
    // A tablet writes first, so the phone's number is no longer ahead of the server's.
    tick(HOUR);
    const tablet = device("tablet");
    tablet.saveAnnotation(highlight("tablet"));
    await tablet.sync();
    expect(server.seq).toBeGreaterThan(1_000_000);

    await phone.sync();
    expect(server.annotations.get("new")?.text).toBe("made after the backup");
    // What the phone had deleted since the backup is deleted again, not brought back.
    expect(server.annotations.get("old")?.deleted).toBe(true);
    expect(phone.annotations.get().tablet).toBeDefined();
    // Once is enough: the next sync sends nothing.
    const pushes = server.pushes;
    await phone.sync();
    expect(server.pushes).toBe(pushes);
  });

  it("takes up a history's name without starting over, from a server that has just learnt to give one", async () => {
    server.history = undefined;
    const phone = device("phone");
    phone.setProgress("book", { n: 1 }, 0.2);
    await phone.sync();
    const before = server.pushes;
    server.history = "first";
    tick(HOUR);
    await phone.sync();
    await phone.sync();
    expect(server.pushes).toBe(before);
  });

  it("does not start over when the server is merely up to date", async () => {
    const phone = device("phone");
    phone.setProgress("book", { n: 1 }, 0.2);
    await phone.sync();
    const before = server.pushes;
    await phone.sync();
    await phone.sync();
    expect(server.pushes).toBe(before);
  });
});

describe("two tabs of one browser", () => {
  /** Carries one tab's save to the other, as the browser does. */
  const carry = (to: SyncEngine, key: string) =>
    (to as unknown as { onStorage: (event: Pick<StorageEvent, "key" | "newValue">) => void }).onStorage({ key, newValue: localStorage.getItem(key) });

  it("do not wipe out each other's unsent changes", async () => {
    server.reachable = false;
    const first = device("laptop", "sync.shared");
    const second = device("laptop", "sync.shared");
    first.saveAnnotation(highlight("in-first"));
    carry(second, "sync.shared");
    second.setProgress("other-book", { n: 1 }, 0.3);
    carry(first, "sync.shared");
    first.setProgress("book", { n: 2 }, 0.6);
    carry(second, "sync.shared");

    // Each tab shows what the other did.
    expect(second.annotations.get()["in-first"]).toBeDefined();
    expect(first.get("other-book")?.percent).toBe(0.3);

    // Both tabs are closed with the server still out of reach. Everything is in what was saved.
    server.reachable = true;
    const reopened = device("laptop", "sync.shared");
    await reopened.sync();
    expect(server.annotations.has("in-first")).toBe(true);
    expect(server.progress.get("other-book")?.percent).toBe(0.3);
    expect(server.progress.get("book")?.percent).toBe(0.6);
  });

  it("settle without writing back and forth for ever", () => {
    const first = device("laptop", "sync.shared");
    const second = device("laptop", "sync.shared");
    first.setProgress("book", { n: 1 }, 0.5);
    const writes = vi.spyOn(Storage.prototype, "setItem");
    carry(second, "sync.shared");
    carry(first, "sync.shared");
    carry(second, "sync.shared");
    expect(writes).not.toHaveBeenCalled();
    expect(second.get("book")?.percent).toBe(0.5);
  });
});
