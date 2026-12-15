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
});
