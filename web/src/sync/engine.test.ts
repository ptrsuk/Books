import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../api/client";
import type { Annotation, Collection, ProgressRow, PullResponse, PushResponse } from "../api/types";
import { SyncEngine } from "./engine";

const ME = "device-me";
const OTHER = "device-other";

function fakeApi(overrides: Partial<Record<"push" | "pull", unknown>> = {}) {
  return {
    token: "t",
    push: vi.fn(async (rows: ProgressRow[], notes: Annotation[] = [], shelves: Collection[] = []): Promise<PushResponse> => ({
      collections: shelves.map((row) => ({ id: row.id, status: "applied", current: row })),
      seq: 1,
      progress: rows.map((row) => ({ id: row.edition_id, status: "applied", current: row })),
      annotations: notes.map((row) => ({ id: row.id, status: "applied", current: row })),
    })),
    pull: vi.fn(async (): Promise<PullResponse> => ({ progress: [], seq: 0, has_more: false, library_version: 1 })),
    ...overrides,
  } as unknown as Api & { push: ReturnType<typeof vi.fn>; pull: ReturnType<typeof vi.fn> };
}

const remoteRow = (updated_at: number, percent: number, device_id = OTHER): ProgressRow => ({
  edition_id: "book",
  locator: { n: percent },
  percent,
  finished: false,
  updated_at,
  device_id,
});

beforeEach(() => localStorage.clear());

describe("SyncEngine", () => {
  it("queues a position, pushes it, and clears the queue when accepted", async () => {
    const api = fakeApi();
    const engine = new SyncEngine(api, ME, "k");
    engine.setProgress("book", { n: 1 }, 0.25);
    expect(engine.get("book")?.percent).toBe(0.25);
    await engine.push();
    expect(api.push).toHaveBeenCalledTimes(1);
    expect(api.push.mock.calls[0]![0]).toHaveLength(1);
    await engine.push();
    expect(api.push).toHaveBeenCalledTimes(1);
  });

  it("keeps the queue across reloads while the server is unreachable", async () => {
    const api = fakeApi({ push: vi.fn(async () => Promise.reject(new TypeError("offline"))) });
    const engine = new SyncEngine(api, ME, "k");
    engine.setProgress("book", { n: 1 }, 0.4);
    await engine.push();
    expect(engine.status.get()).toBe("offline");

    const later = fakeApi();
    const reloaded = new SyncEngine(later, ME, "k");
    expect(reloaded.get("book")?.percent).toBe(0.4);
    await reloaded.push();
    expect(later.push.mock.calls[0]![0][0].percent).toBe(0.4);
  });

  it("keeps a newer local position that was made while a push was in flight", async () => {
    let release: (() => void) | null = null;
    const api = fakeApi({
      // The first push waits until released; later ones answer at once.
      push: vi.fn((rows: ProgressRow[]) => {
        const answer: PushResponse = {
          seq: 1,
          progress: rows.map((r) => ({ id: r.edition_id, status: "applied", current: r })),
        };
        if (release) return Promise.resolve(answer);
        return new Promise<PushResponse>((resolve) => {
          release = () => resolve(answer);
        });
      }),
    });
    const engine = new SyncEngine(api, ME, "k");
    engine.setProgress("book", { n: 1 }, 0.1);
    const pushing = engine.push();
    engine.setProgress("book", { n: 2 }, 0.2);
    release!();
    await pushing;
    await engine.push();
    expect(api.push).toHaveBeenCalledTimes(2);
    expect(api.push.mock.calls[1]![0][0].percent).toBe(0.2);
  });

  it("adopts the server's row when a push is stale, and says another device moved", async () => {
    const ahead = remoteRow(Date.now() + 60_000, 0.9);
    const api = fakeApi({
      push: vi.fn(async (): Promise<PushResponse> => ({
        seq: 3,
        progress: [{ id: "book", status: "stale", current: ahead }],
      })),
    });
    const engine = new SyncEngine(api, ME, "k");
    const heard: ProgressRow[] = [];
    engine.onRemote("book", (row) => heard.push(row));
    engine.setProgress("book", { n: 1 }, 0.1);
    await engine.push();
    expect(engine.get("book")?.percent).toBe(0.9);
    expect(heard).toEqual([ahead]);
  });

  it("merges pulled rows with the shared rule and remembers the sequence number", async () => {
    const api = fakeApi();
    const engine = new SyncEngine(api, ME, "k");
    engine.setProgress("book", { n: 1 }, 0.5);
    const mine = engine.get("book")!;
    const heard: ProgressRow[] = [];
    engine.onRemote("book", (row) => heard.push(row));

    api.pull.mockResolvedValueOnce({
      progress: [remoteRow(mine.updated_at - 1000, 0.2)],
      seq: 7,
      has_more: true,
      library_version: 4,
    });
    api.pull.mockResolvedValueOnce({
      progress: [{ ...remoteRow(mine.updated_at + 1000, 0.8), edition_id: "other" }],
      seq: 9,
      has_more: false,
      library_version: 4,
    });
    await engine.pull();
    // An older row from elsewhere loses; a row for another book is taken.
    expect(engine.get("book")?.percent).toBe(0.5);
    expect(engine.get("other")?.percent).toBe(0.8);
    expect(heard).toEqual([]);
    expect(api.pull.mock.calls.map((call) => call[0])).toEqual([0, 7]);
    expect(engine.libraryVersion.get()).toBe(4);

    api.pull.mockResolvedValueOnce({
      progress: [remoteRow(mine.updated_at + 5000, 0.7)],
      seq: 10,
      has_more: false,
      library_version: 4,
    });
    await engine.pull();
    expect(api.pull.mock.calls.at(-1)![0]).toBe(9);
    expect(engine.get("book")?.percent).toBe(0.7);
    expect(heard).toHaveLength(1);
  });

  it("does not announce this device's own rows coming back in a pull", async () => {
    const api = fakeApi();
    const engine = new SyncEngine(api, ME, "k");
    const heard: ProgressRow[] = [];
    engine.onRemote("book", (row) => heard.push(row));
    api.pull.mockResolvedValueOnce({
      progress: [remoteRow(Date.now(), 0.3, ME)],
      seq: 1,
      has_more: false,
      library_version: 1,
    });
    await engine.pull();
    expect(engine.get("book")?.percent).toBe(0.3);
    expect(heard).toEqual([]);
  });

  const highlight = (id: string) => ({
    id,
    edition_id: "book",
    kind: "highlight" as const,
    locator: { href: "c1.xhtml", text: { highlight: "whale" } },
    text: null,
    color: "yellow",
    created_at: 1000,
    deleted: false,
  });

  it("queues a highlight, pushes it, and keeps it across reloads", async () => {
    const api = fakeApi();
    const engine = new SyncEngine(api, ME, "k");
    engine.saveAnnotation(highlight("a"));
    expect(engine.annotations.get().a?.device_id).toBe(ME);
    await engine.push();
    expect(api.push.mock.calls[0]![1]).toHaveLength(1);
    await engine.push();
    expect(api.push).toHaveBeenCalledTimes(1);
    expect(new SyncEngine(fakeApi(), ME, "k").annotations.get().a?.color).toBe("yellow");
  });

  it("sends a deletion and a later change with a newer time each", async () => {
    const api = fakeApi();
    const engine = new SyncEngine(api, ME, "k");
    engine.saveAnnotation(highlight("a"));
    const first = engine.annotations.get().a!.updated_at;
    engine.saveAnnotation({ ...engine.annotations.get().a!, deleted: true });
    expect(engine.annotations.get().a!.updated_at).toBeGreaterThan(first);
    await engine.push();
    const sent = api.push.mock.calls[0]![1] as Annotation[];
    expect(sent).toHaveLength(1);
    expect(sent[0]!.deleted).toBe(true);
  });

  it("takes the server's copy when a pushed highlight was stale", async () => {
    const api = fakeApi();
    const engine = new SyncEngine(api, ME, "k");
    engine.saveAnnotation(highlight("a"));
    const mine = engine.annotations.get().a!;
    const theirs: Annotation = { ...mine, color: "blue", updated_at: mine.updated_at + 5000, device_id: OTHER };
    api.push.mockResolvedValueOnce({
      seq: 2,
      progress: [],
      annotations: [{ id: "a", status: "stale", current: theirs }],
    });
    await engine.push();
    expect(engine.annotations.get().a?.color).toBe("blue");
    await engine.push();
    expect(api.push).toHaveBeenCalledTimes(1);
  });

  it("merges pulled annotations, keeping a newer local edit", async () => {
    const api = fakeApi({ push: vi.fn(async () => Promise.reject(new TypeError("offline"))) });
    const engine = new SyncEngine(api, ME, "k");
    engine.saveAnnotation(highlight("a"));
    const mine = engine.annotations.get().a!;
    api.pull.mockResolvedValueOnce({
      progress: [],
      annotations: [
        { ...mine, color: "pink", updated_at: mine.updated_at - 5000, device_id: OTHER },
        { ...mine, id: "b", color: "green", device_id: OTHER },
        { ...mine, id: "c", deleted: true, device_id: OTHER },
      ],
      seq: 3,
      has_more: false,
      library_version: 1,
    });
    await engine.pull();
    const all = engine.annotations.get();
    expect(all.a?.color).toBe("yellow");
    expect(all.b?.color).toBe("green");
    expect(all.c?.deleted).toBe(true);
  });

  it("pulls from the start once when saved data predates annotations", async () => {
    localStorage.setItem("k", JSON.stringify({ progress: {}, queue: {}, seq: 42, libraryVersion: 1 }));
    const api = fakeApi();
    const engine = new SyncEngine(api, ME, "k");
    await engine.pull();
    expect(api.pull.mock.calls[0]![0]).toBe(0);
  });

  const shelf = (id: string, work_ids: string[] = []) => ({ id, name: "To read", work_ids, created_at: 1000, deleted: false });

  it("queues a collection and sends the whole of it each time it changes", async () => {
    const api = fakeApi();
    const engine = new SyncEngine(api, ME, "k");
    engine.saveCollection(shelf("c"));
    engine.saveCollection({ ...engine.collections.get().c!, work_ids: ["w1", "w2"] });
    await engine.push();
    const sent = api.push.mock.calls[0]![2] as Collection[];
    expect(sent).toHaveLength(1);
    expect(sent[0]!.work_ids).toEqual(["w1", "w2"]);
    await engine.push();
    expect(api.push).toHaveBeenCalledTimes(1);
    expect(new SyncEngine(fakeApi(), ME, "k").collections.get().c?.name).toBe("To read");
  });

  it("merges pulled collections, keeping a newer local edit", async () => {
    const api = fakeApi({ push: vi.fn(async () => Promise.reject(new TypeError("offline"))) });
    const engine = new SyncEngine(api, ME, "k");
    engine.saveCollection(shelf("c", ["mine"]));
    const mine = engine.collections.get().c!;
    api.pull.mockResolvedValueOnce({
      progress: [],
      collections: [
        { ...mine, work_ids: ["theirs"], updated_at: mine.updated_at - 5000, device_id: OTHER },
        { ...mine, id: "d", name: "Favourites", device_id: OTHER },
      ],
      seq: 3,
      has_more: false,
      library_version: 1,
    });
    await engine.pull();
    expect(engine.collections.get().c?.work_ids).toEqual(["mine"]);
    expect(engine.collections.get().d?.name).toBe("Favourites");
  });

  it("sends a session's newest state once, also to a server that knows nothing of sessions", async () => {
    const api = fakeApi();
    const engine = new SyncEngine(api, "device", "test.sessions");
    const row = {
      id: "s1",
      edition_id: "book",
      kind: "read" as const,
      started_at: 1,
      duration_ms: 60_000,
      day: "2026-12-15",
      updated_at: 10,
      deleted: false,
    };
    engine.saveSession(row);
    engine.saveSession({ ...row, duration_ms: 120_000, updated_at: 20 });
    await engine.push();
    expect(api.push.mock.calls[0]![3]).toEqual([{ ...row, duration_ms: 120_000, updated_at: 20 }]);
    await engine.push();
    expect(api.push).toHaveBeenCalledTimes(1);
  });
});
