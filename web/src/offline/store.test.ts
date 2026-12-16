// @vitest-environment node
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../api/client";
import type { Edition, Work } from "../api/types";
import { OfflineStore, SIZES } from "./store";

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

  describe("a file too large to hold whole", () => {
    const CONTENT = "abcdefghijklmnopqrstuvwxyz";
    const big: Edition = { ...book, id: "big", size: CONTENT.length };
    const bigAudio: Edition = { ...audio, id: "bigaudio", size: CONTENT.length + 3, tracks: [{ ...audio.tracks![0]!, size: CONTENT.length }, audio.tracks![1]!] };
    const usual = { ...SIZES };
    beforeEach(() => Object.assign(SIZES, { piece: 4, wholeUpTo: 10 }));
    afterEach(() => Object.assign(SIZES, usual));

    function piecesApi(over: Partial<{ ranged: boolean; version: (start: number) => string }> = {}) {
      const api = fakeApi();
      const more = api as unknown as { edition: unknown; downloadPiece: ReturnType<typeof vi.fn> };
      more.edition = vi.fn(async (id: string) => (id === "big" ? big : id === "bigaudio" ? bigAudio : book));
      more.downloadPiece = vi.fn(async (_path: string, start: number, end: number) => ({
        bytes: new TextEncoder().encode(CONTENT.slice(start, end + 1)).buffer,
        version: over.version?.(start) ?? "v1",
        ranged: over.ranged ?? true,
      }));
      return api as typeof api & { downloadPiece: ReturnType<typeof vi.fn> };
    }

    it("is downloaded and stored a piece at a time, and reads back whole", async () => {
      const api = piecesApi();
      const db = fresh();
      const store = new OfflineStore(api, db);
      await store.ready;
      await store.download(work, "big");
      // 26 bytes in pieces of 4: seven requests, the last of two bytes; never the whole file at once.
      expect(api.downloadPiece.mock.calls.map((call) => [call[1], call[2]])).toEqual([[0, 3], [4, 7], [8, 11], [12, 15], [16, 19], [20, 23], [24, 25]]);
      expect(api.download).not.toHaveBeenCalled();
      expect(store.get("big")).toMatchObject({ parts: 1, bytes: 26 });
      store.close();

      const again = new OfflineStore(piecesApi(), db);
      await again.ready;
      const file = await again.file("big");
      expect(file?.type).toBe("application/epub+zip");
      expect(await text(file)).toBe(CONTENT);
      expect(new TextDecoder().decode((await again.bytes("big"))!.bytes)).toBe(CONTENT);
    });

    it("keeps small tracks whole beside a large one", async () => {
      const api = piecesApi();
      const store = new OfflineStore(api, fresh());
      await store.ready;
      await store.download(work, "bigaudio");
      expect(api.downloadPiece).toHaveBeenCalledTimes(7);
      expect(api.download).toHaveBeenCalledTimes(1);
      expect(await text(await store.file("bigaudio", 0))).toBe(CONTENT);
      expect(await text(await store.file("bigaudio", 1))).toBe("t1!");
      // With no service worker (plain HTTP, or this test), the player gets the joined file.
      const created = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:joined");
      expect(await store.address("bigaudio", 0)).toBe("blob:joined");
      expect((created.mock.calls[0]![0] as Blob).size).toBe(26);
    });

    it("is downloaded whole when the server will not send part of a file", async () => {
      const api = piecesApi({ ranged: false });
      const store = new OfflineStore(api, fresh());
      await store.ready;
      await store.download(work, "big");
      expect(api.downloadPiece).toHaveBeenCalledTimes(1);
      expect(api.download).toHaveBeenCalledTimes(1);
      expect(await text(await store.file("big"))).toBe("hello");
    });

    it("never joins pieces of two versions of a file", async () => {
      const api = piecesApi({ version: (start) => (start < 12 ? "v1" : "v2") });
      const store = new OfflineStore(api, fresh());
      await store.ready;
      await expect(store.download(work, "big")).rejects.toThrow(/changed on the server/);
      expect(store.get("big")).toBeUndefined();
      expect(await store.file("big")).toBeUndefined();
    });

    it("is removed with all its pieces", async () => {
      const db = fresh();
      const store = new OfflineStore(piecesApi(), db);
      await store.ready;
      await store.download(work, "big");
      await store.remove("big");
      store.close();
      const raw = await new Promise<IDBDatabase>((resolve) => {
        const open = indexedDB.open(db);
        open.onsuccess = () => resolve(open.result);
      });
      const keys = await new Promise<IDBValidKey[]>((resolve) => {
        const all = raw.transaction("files").objectStore("files").getAllKeys();
        all.onsuccess = () => resolve(all.result);
      });
      raw.close();
      expect(keys).toEqual([]);
    });
  });
});
