// @vitest-environment node
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../api/client";
import type { Edition, Work } from "../api/types";
import { OfflineStore } from "./store";

const work = { id: "w", title: "A Book", authors: [], editions: [] } as unknown as Work;

const book: Edition = {
  id: "book",
  work_id: "w",
  kind: "epub",
  mime: "application/epub+zip",
  size: 5,
  file_hash: "h",
  duration_ms: null,
  narrators: [],
  publisher: null,
  published: null,
  identifier: null,
  has_cover: false,
  added_at: 0,
  updated_at: 0,
};

const audio: Edition = {
  ...book,
  id: "audio",
  kind: "audio",
  mime: "audio/mpeg",
  size: 6,
  tracks: [
    { index: 0, title: null, size: 3, duration_ms: 1000, mime: "audio/mpeg" },
    { index: 1, title: null, size: 3, duration_ms: 1000, mime: "audio/mpeg" },
  ],
};

function fakeApi(download?: Api["download"]) {
  return {
    edition: vi.fn(async (id: string) => (id === "audio" ? audio : book)),
    download: vi.fn(
      download ??
        (async (path: string, onProgress?: (fraction: number) => void) => {
          onProgress?.(0.5);
          return new TextEncoder().encode(path.endsWith("/file") ? "hello" : `t${path.slice(-1)}!`);
        }),
    ),
  } as unknown as Api & { download: ReturnType<typeof vi.fn> };
}

let name = 0;
const fresh = () => `test-${name++}`;
const text = async (blob: Blob | undefined) => (blob ? new TextDecoder().decode(await blob.arrayBuffer()) : undefined);

beforeEach(() => vi.restoreAllMocks());

describe("OfflineStore", () => {
  it("keeps a book and finds it again after a reload", async () => {
    const db = fresh();
    const store = new OfflineStore(fakeApi(), db);
    await store.ready;
    await store.download(work, "book");
    expect(store.get("book")).toMatchObject({ parts: 1, bytes: 5, work: { title: "A Book" } });
    expect(store.downloading.get()).toEqual({});
    store.close();

    const again = new OfflineStore(fakeApi(), db);
    await again.ready;
    expect(again.get("book")?.edition.mime).toBe("application/epub+zip");
    const file = await again.file("book");
    expect(file?.type).toBe("application/epub+zip");
    expect(await text(file)).toBe("hello");
  });

  it("keeps every track of an audiobook", async () => {
    const api = fakeApi();
    const store = new OfflineStore(api, fresh());
    await store.download(work, "audio");
    expect(api.download.mock.calls.map((call) => call[0])).toEqual([
      "/editions/audio/tracks/0",
      "/editions/audio/tracks/1",
    ]);
    expect(store.get("audio")?.parts).toBe(2);
    expect(await text(await store.file("audio", 1))).toBe("t1!");
  });

  it("leaves nothing behind when a download fails part way", async () => {
    let calls = 0;
    const api = fakeApi(async () => {
      if (calls++ === 1) throw new Error("connection lost");
      return new Uint8Array([1, 2, 3]);
    });
    const db = fresh();
    const store = new OfflineStore(api, db);
    await expect(store.download(work, "audio")).rejects.toThrow("connection lost");
    expect(store.get("audio")).toBeUndefined();
    expect(store.downloading.get()).toEqual({});
    store.close();
    const again = new OfflineStore(fakeApi(), db);
    await again.ready;
    expect(again.kept.get()).toEqual({});
  });

  it("stops quietly when cancelled", async () => {
    const api = fakeApi(
      (_path, _progress, signal) =>
        new Promise((_resolve, reject) =>
          signal!.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError"))),
        ),
    );
    const store = new OfflineStore(api, fresh());
    const running = store.download(work, "book");
    await vi.waitFor(() => expect(api.download).toHaveBeenCalled());
    expect(store.downloading.get()).toHaveProperty("book");
    store.cancel("book");
    await running;
    expect(store.get("book")).toBeUndefined();
    expect(store.downloading.get()).toEqual({});
  });

  it("removes one edition's files and leaves the others", async () => {
    const store = new OfflineStore(fakeApi(), fresh());
    await store.download(work, "book");
    await store.download(work, "audio");
    await store.remove("audio");
    expect(Object.keys(store.kept.get())).toEqual(["book"]);
    expect(await store.file("audio", 0)).toBeUndefined();
    expect(await text(await store.file("book"))).toBe("hello");
    await store.removeAll();
    expect(store.kept.get()).toEqual({});
  });

  it("fetches a kept book again when its file has changed on the server", async () => {
    let words = "hello";
    let hash = "h";
    const api = {
      edition: vi.fn(async () => ({ ...book, file_hash: hash })),
      download: vi.fn(async () => new TextEncoder().encode(words)),
    } as unknown as Api & { download: ReturnType<typeof vi.fn> };
    const store = new OfflineStore(api, fresh());
    await store.download(work, "book");
    const library = () => [{ ...work, editions: [{ ...book, file_hash: hash }] }] as Work[];

    // The same file: nothing is fetched.
    expect(await store.refresh(library())).toEqual([]);
    expect(api.download).toHaveBeenCalledTimes(1);

    words = "hello again";
    hash = "h2";
    expect(await store.refresh(library())).toEqual(["book"]);
    expect(await text(await store.file("book"))).toBe("hello again");
    expect(store.get("book")).toMatchObject({ bytes: 11, edition: { file_hash: "h2" } });
    expect(store.downloading.get()).toEqual({});
    // And it is settled: the next look fetches nothing.
    expect(await store.refresh(library())).toEqual([]);
  });

  it("keeps the old copy when fetching the new one fails, and when the book has left the library", async () => {
    let fail = false;
    const api = {
      edition: vi.fn(async () => ({ ...audio, file_hash: "h2" })),
      download: vi.fn(async (path: string) => {
        if (fail && path.endsWith("/1")) throw new TypeError("offline");
        return new TextEncoder().encode(fail ? "new" : "old");
      }),
    } as unknown as Api;
    const name = fresh();
    const store = new OfflineStore(api, name);
    await store.download(work, "audio");
    fail = true;
    const changed = [{ ...work, editions: [{ ...audio, file_hash: "h2" }] }] as Work[];
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await store.refresh(changed)).toEqual([]);
    expect(await text(await store.file("audio", 0))).toBe("old");
    expect(await text(await store.file("audio", 1))).toBe("old");
    // Nothing half-fetched is left lying about.
    const reopened = new OfflineStore(api, name);
    await reopened.ready;
    expect(reopened.get("audio")?.bytes).toBe(6);

    expect(await store.refresh([])).toEqual([]);
    expect(await text(await store.file("audio", 0))).toBe("old");
  });
});
