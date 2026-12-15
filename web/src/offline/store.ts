import type { Api } from "../api/client";
import type { Edition, Work } from "../api/types";
import { Store } from "../store";

// Books kept on this device. The files live in IndexedDB, which (unlike the
// Cache API and service workers) also works on a plain-HTTP home network.
// An edition counts as kept only once its record is written, after every
// file has arrived, so an interrupted download never looks complete.

export interface KeptEdition {
  id: string;
  /** The work and the edition's full details, to open it with no server. */
  work: Work;
  edition: Edition;
  /** How many files: one, or one per track of an audiobook. */
  parts: number;
  bytes: number;
  savedAt: number;
}

/**
 * One kept file. Plain bytes, not a Blob: Safari refuses to store Blobs in
 * IndexedDB in private windows, and bytes work everywhere.
 */
interface Stored {
  bytes: ArrayBuffer;
  type: string;
}

const FILES = "files";
const EDITIONS = "editions";

function open(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(FILES);
      request.result.createObjectStore(EDITIONS, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("The browser refused to open its storage."));
    request.onblocked = () => reject(new Error("Storage is in use by another tab."));
  });
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Storage failed."));
  });
}

function finished(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Storage is full or unavailable."));
    transaction.onerror = () => reject(transaction.error ?? new Error("Storage failed."));
  });
}

const fileKey = (editionId: string, part: number) => `${editionId}/${part}`;

export class OfflineStore {
  /** What is kept on this device, by edition. */
  readonly kept = new Store<Record<string, KeptEdition>>({});
  /** Downloads under way: how far each has got, 0 to 1. */
  readonly downloading = new Store<Record<string, number>>({});
  /** Resolves once `kept` has been read from storage. */
  readonly ready: Promise<void>;

  private db: Promise<IDBDatabase> | null = null;
  private aborts = new Map<string, AbortController>();

  constructor(
    private readonly api: Api,
    private readonly name: string,
  ) {
    this.ready = this.load();
  }

  /** False where the browser has no IndexedDB, as in some private windows. */
  static get supported(): boolean {
    return typeof indexedDB !== "undefined";
  }

  private database(): Promise<IDBDatabase> {
    this.db ??= open(this.name);
    return this.db;
  }

  private async load() {
    if (!OfflineStore.supported) return;
    try {
      const db = await this.database();
      const all = await done(db.transaction(EDITIONS).objectStore(EDITIONS).getAll() as IDBRequest<KeptEdition[]>);
      this.kept.set(Object.fromEntries(all.map((each) => [each.id, each])));
    } catch (error) {
      // Nothing kept is readable: the app still works online.
      console.warn(error);
      this.db = null;
    }
  }

  get(editionId: string): KeptEdition | undefined {
    return this.kept.get()[editionId];
  }

  /**
   * One of a kept edition's files as bytes: part 0 for a book, the track
   * number for audio. The readers take this, not a Blob: reading a Blob back
   * is a second trip through the browser's storage that can fail offline.
   */
  async bytes(editionId: string, part = 0): Promise<{ bytes: ArrayBuffer; type: string } | undefined> {
    if (!this.get(editionId)) return undefined;
    const db = await this.database();
    const stored = await done(
      db.transaction(FILES).objectStore(FILES).get(fileKey(editionId, part)) as IDBRequest<Stored | Blob | undefined>,
    );
    if (!stored) return undefined;
    // Copies kept by earlier versions were stored as Blobs.
    if (stored instanceof Blob) return { bytes: await stored.arrayBuffer(), type: stored.type };
    return stored;
  }

  /** The same file as a Blob, for an address the audio player can be given. */
  async file(editionId: string, part = 0): Promise<Blob | undefined> {
    const stored = await this.bytes(editionId, part);
    return stored && new Blob([stored.bytes], { type: stored.type });
  }

  /** Downloads an edition and keeps it. Rejects if the download fails; resolves quietly if cancelled. */
  async download(work: Work, editionId: string): Promise<void> {
    if (this.aborts.has(editionId) || this.get(editionId)) return;
    const abort = new AbortController();
    this.aborts.set(editionId, abort);
    this.setFraction(editionId, 0);
    try {
      // Ask the browser not to clear this under storage pressure; it may say no.
      void navigator.storage?.persist?.().catch(() => false);
      const edition = await this.api.edition(editionId);
      const paths =
        edition.kind === "audio"
          ? (edition.tracks ?? []).map((track) => ({
              path: `/editions/${editionId}/tracks/${track.index}`,
              part: track.index,
              size: track.size,
              mime: track.mime,
            }))
          : [{ path: `/editions/${editionId}/file`, part: 0, size: edition.size, mime: edition.mime }];
      if (paths.length === 0) throw new Error("This audiobook has no tracks to download.");
      const total = paths.reduce((sum, each) => sum + each.size, 0) || 1;
      const db = await this.database();
      let before = 0;
      let bytes = 0;
      for (const each of paths) {
        const data = await this.api.download(
          each.path,
          (fraction) => this.setFraction(editionId, (before + fraction * each.size) / total),
          abort.signal,
        );
        const write = db.transaction(FILES, "readwrite");
        const copy = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
        write.objectStore(FILES).put({ bytes: copy, type: each.mime } satisfies Stored, fileKey(editionId, each.part));
        await finished(write);
        before += each.size;
        bytes += data.length;
        this.setFraction(editionId, before / total);
      }
      if (abort.signal.aborted) throw new DOMException("cancelled", "AbortError");
      const record: KeptEdition = { id: editionId, work, edition, parts: paths.length, bytes, savedAt: Date.now() };
      const write = db.transaction(EDITIONS, "readwrite");
      write.objectStore(EDITIONS).put(record);
      await finished(write);
      this.kept.set((all) => ({ ...all, [editionId]: record }));
    } catch (error) {
      await this.clear(editionId).catch(() => {});
      if (!(error instanceof DOMException && error.name === "AbortError")) throw error;
    } finally {
      this.aborts.delete(editionId);
      this.downloading.set((all) => {
        const { [editionId]: _gone, ...rest } = all;
        return rest;
      });
    }
  }

  cancel(editionId: string) {
    this.aborts.get(editionId)?.abort();
  }

  /** Removes an edition's files from this device. */
  async remove(editionId: string): Promise<void> {
    this.cancel(editionId);
    this.kept.set((all) => {
      const { [editionId]: _gone, ...rest } = all;
      return rest;
    });
    await this.clear(editionId);
  }

  async removeAll(): Promise<void> {
    for (const id of this.aborts.keys()) this.cancel(id);
    this.kept.set({});
    const db = await this.database();
    const write = db.transaction([FILES, EDITIONS], "readwrite");
    write.objectStore(FILES).clear();
    write.objectStore(EDITIONS).clear();
    await finished(write);
  }

  private async clear(editionId: string) {
    const db = await this.database();
    const write = db.transaction([FILES, EDITIONS], "readwrite");
    write.objectStore(EDITIONS).delete(editionId);
    // Every key of this edition: "<id>/0", "<id>/1", ...
    write.objectStore(FILES).delete(IDBKeyRange.bound(`${editionId}/`, `${editionId}/￿`));
    await finished(write);
  }

  private setFraction(editionId: string, fraction: number) {
    const rounded = Math.round(Math.min(1, Math.max(0, fraction)) * 100) / 100;
    this.downloading.set((all) => (all[editionId] === rounded ? all : { ...all, [editionId]: rounded }));
  }

  close() {
    for (const abort of this.aborts.values()) abort.abort();
    void this.db?.then((db) => db.close()).catch(() => {});
    this.db = null;
  }
}
