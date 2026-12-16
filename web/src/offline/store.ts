import type { Api } from "../api/client";
import type { Edition, Work } from "../api/types";
import { Store } from "../store";
import { askToKeep, FULL_MESSAGE, isFull, isTooLarge, room, TOO_LARGE_MESSAGE, tooBig } from "./space";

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

/**
 * A large file, kept as pieces of `pieceSize` bytes under `pieceKey`: an
 * audiobook in one file can be bigger than a phone's free memory, so it must
 * never be held whole, neither while it downloads nor while it plays.
 */
interface InPieces {
  type: string;
  size: number;
  pieces: number;
  pieceSize: number;
}

const MB = 1024 * 1024;
/** Sizes in bytes. Tests make them small; `books.offline.pieceBytes` in localStorage does the same in a browser. */
export const SIZES = { piece: 4 * MB, wholeUpTo: 16 * MB };
function sizes() {
  try {
    const asked = Number(globalThis.localStorage?.getItem("books.offline.pieceBytes"));
    if (asked > 0) return { piece: asked, wholeUpTo: asked };
  } catch {
    // No storage to ask: the usual sizes.
  }
  return SIZES;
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
/** The pieces of a file sort after its own key and inside `prefixRange`. The service worker (public/sw.js) builds the same keys. */
const pieceKey = (editionId: string, part: number, piece: number) => `${editionId}/${part}#${String(piece).padStart(6, "0")}`;
const inPieces = (stored: unknown): stored is InPieces => typeof (stored as InPieces | undefined)?.pieces === "number";
/** Every file key of one edition: "<id>/0", "<id>/1", ... */
const prefixRange = (keyBase: string) => IDBKeyRange.bound(`${keyBase}/`, `${keyBase}/\uffff`);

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
      db.transaction(FILES).objectStore(FILES).get(fileKey(editionId, part)) as IDBRequest<Stored | InPieces | Blob | undefined>,
    );
    if (inPieces(stored)) {
      // A reader needs the whole of a book at once; pieces are joined for it.
      const whole = new Uint8Array(stored.size);
      for (let piece = 0; piece < stored.pieces; piece += 1) {
        const bytes = await this.piece(editionId, part, piece);
        if (!bytes) return undefined;
        whole.set(new Uint8Array(bytes), piece * stored.pieceSize);
      }
      return { bytes: whole.buffer, type: stored.type };
    }
    if (!stored) {
      // The record says kept and the file is gone: the browser cleared it
      // (Safari does after a week away). Stop saying it is here.
      void this.remove(editionId).catch(() => {});
      return undefined;
    }
    // Copies kept by earlier versions were stored as Blobs.
    if (stored instanceof Blob) return { bytes: await stored.arrayBuffer(), type: stored.type };
    return stored;
  }

  private async piece(editionId: string, part: number, piece: number): Promise<ArrayBuffer | undefined> {
    const db = await this.database();
    const bytes = await done(db.transaction(FILES).objectStore(FILES).get(pieceKey(editionId, part, piece)) as IDBRequest<ArrayBuffer | undefined>);
    // A piece gone means the browser cleared storage: stop saying the book is here.
    if (!bytes) void this.remove(editionId).catch(() => {});
    return bytes;
  }

  private async head(editionId: string, part: number): Promise<Stored | InPieces | Blob | undefined> {
    if (!this.get(editionId)) return undefined;
    const db = await this.database();
    return done(db.transaction(FILES).objectStore(FILES).get(fileKey(editionId, part)) as IDBRequest<Stored | InPieces | Blob | undefined>);
  }

  /** The same file as a Blob, for an address the audio player can be given. */
  async file(editionId: string, part = 0): Promise<Blob | undefined> {
    const head = await this.head(editionId, part);
    if (inPieces(head)) {
      // Joined a piece at a time, so the page never holds more than one piece
      // of it: what has been joined is the browser's to keep, not the page's.
      let joined = new Blob([], { type: head.type });
      for (let piece = 0; piece < head.pieces; piece += 1) {
        const bytes = await this.piece(editionId, part, piece);
        if (!bytes) return undefined;
        joined = new Blob([joined, bytes], { type: head.type });
      }
      return joined;
    }
    const stored = await this.bytes(editionId, part);
    return stored && new Blob([stored.bytes], { type: stored.type });
  }

  /**
   * Where the audio player can play a kept file from. A file kept in pieces
   * is played through the service worker when there is one (HTTPS or
   * localhost): it hands the player only the stretch being played, so a file
   * of any size plays. Without one, the file is joined into a Blob.
   */
  async address(editionId: string, part = 0): Promise<string | undefined> {
    const head = await this.head(editionId, part);
    if (inPieces(head) && typeof navigator !== "undefined" && navigator.serviceWorker?.controller) {
      const address = new URL(`kept/${encodeURIComponent(this.name)}/${encodeURIComponent(editionId)}/${part}`, document.baseURI).href;
      // A service worker from before this was added would pass the address on to the server: ask first.
      const answers = await fetch(address, { headers: { Range: "bytes=0-0" } }).then(
        (response) => response.status === 206,
        () => false,
      );
      if (answers) return address;
    }
    const file = await this.file(editionId, part);
    return file && URL.createObjectURL(file);
  }

  /** Downloads an edition and keeps it. Rejects if the download fails; resolves quietly if cancelled. */
  async download(work: Work, editionId: string): Promise<void> {
    if (this.aborts.has(editionId) || this.get(editionId)) return;
    const abort = new AbortController();
    this.aborts.set(editionId, abort);
    this.setFraction(editionId, 0);
    try {
      // Ask the browser not to clear this under storage pressure; it may say no.
      void askToKeep();
      // Better to say now that it will not fit than after a long download.
      const size = work.editions.find((edition) => edition.id === editionId)?.size ?? 0;
      const short = tooBig(size, await room());
      if (short) throw new Error(short);
      const fetched = await this.fetchFiles(editionId, editionId, abort);
      const record: KeptEdition = { id: editionId, work, ...fetched, savedAt: Date.now() };
      const db = await this.database();
      const write = db.transaction(EDITIONS, "readwrite");
      write.objectStore(EDITIONS).put(record);
      await finished(write);
      this.kept.set((all) => ({ ...all, [editionId]: record }));
    } catch (error) {
      await this.clear(editionId).catch(() => {});
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (isFull(error)) throw new Error(FULL_MESSAGE);
      if (isTooLarge(error)) throw new Error(TOO_LARGE_MESSAGE);
      throw error;
    } finally {
      this.stopped(editionId);
    }
  }

  /**
   * Fetches again the kept editions whose file has changed on the server
   * since they were kept (a corrected EPUB, a re-encoded audiobook). `works`
   * is the library as the server has just given it. The copy already here
   * stays in use until the new one has arrived whole, so a refresh that
   * fails or is cut off loses nothing. Returns the editions refreshed.
   */
  async refresh(works: Work[]): Promise<string[]> {
    await this.ready;
    const current = new Map(works.flatMap((work) => work.editions.map((edition) => [edition.id, { work, edition }])));
    const refreshed: string[] = [];
    for (const kept of Object.values(this.kept.get())) {
      const now = current.get(kept.id);
      // Gone from the library, or the same file: leave the copy alone.
      if (!now || !now.edition.file_hash || now.edition.file_hash === kept.edition.file_hash) continue;
      if (this.aborts.has(kept.id)) continue;
      const abort = new AbortController();
      this.aborts.set(kept.id, abort);
      const staging = `${kept.id}.new`;
      try {
        const fetched = await this.fetchFiles(kept.id, staging, abort);
        const record: KeptEdition = { id: kept.id, work: now.work, ...fetched, savedAt: Date.now() };
        // Swap the new files in for the old in one step.
        const db = await this.database();
        const swap = db.transaction([FILES, EDITIONS], "readwrite");
        const files = swap.objectStore(FILES);
        const staged = await done(files.getAllKeys(prefixRange(staging)) as IDBRequest<string[]>);
        files.delete(prefixRange(kept.id));
        for (const key of staged) {
          const stored = await done(files.get(key) as IDBRequest<Stored>);
          files.put(stored, `${kept.id}/${key.slice(staging.length + 1)}`);
          files.delete(key);
        }
        swap.objectStore(EDITIONS).put(record);
        await finished(swap);
        this.kept.set((all) => (all[kept.id] ? { ...all, [kept.id]: record } : all));
        refreshed.push(kept.id);
      } catch (error) {
        // The old copy is still whole; try again the next time the library loads.
        await this.clearFiles(staging).catch(() => {});
        if (!(error instanceof DOMException && error.name === "AbortError")) console.warn(error);
      } finally {
        this.stopped(kept.id);
      }
    }
    return refreshed;
  }

  /** Downloads an edition's files and stores them under `keyBase`. */
  private async fetchFiles(
    editionId: string,
    keyBase: string,
    abort: AbortController,
  ): Promise<Pick<KeptEdition, "edition" | "parts" | "bytes">> {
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
    const { piece: pieceSize, wholeUpTo } = sizes();
    for (const each of paths) {
      if (each.size > wholeUpTo && (await this.fetchInPieces(editionId, keyBase, each, pieceSize, before, total, abort))) {
        before += each.size;
        bytes += each.size;
        continue;
      }
      const data = await this.api.download(
        each.path,
        (fraction) => this.setFraction(editionId, (before + fraction * each.size) / total),
        abort.signal,
      );
      const write = db.transaction(FILES, "readwrite");
      // The download is usually one buffer of exactly the file: store that, not a second copy of it.
      const copy =
        data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
          ? (data.buffer as ArrayBuffer)
          : (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
      write.objectStore(FILES).put({ bytes: copy, type: each.mime } satisfies Stored, fileKey(keyBase, each.part));
      await finished(write);
      before += each.size;
      bytes += data.length;
      this.setFraction(editionId, before / total);
    }
    if (abort.signal.aborted) throw new DOMException("cancelled", "AbortError");
    return { edition, parts: paths.length, bytes };
  }

  /**
   * Downloads one large file a piece at a time, each piece written to
   * storage before the next is asked for. False if the server (or something
   * in front of it) will not send part of a file: the caller then downloads
   * it whole.
   */
  private async fetchInPieces(
    editionId: string,
    keyBase: string,
    each: { path: string; part: number; size: number; mime: string },
    pieceSize: number,
    before: number,
    total: number,
    abort: AbortController,
  ): Promise<boolean> {
    const db = await this.database();
    const pieces = Math.ceil(each.size / pieceSize);
    let version: string | null = null;
    for (let piece = 0; piece < pieces; piece += 1) {
      const start = piece * pieceSize;
      const end = Math.min(each.size, start + pieceSize) - 1;
      const got = await this.api.downloadPiece(each.path, start, end, abort.signal);
      if (!got.ranged) return false;
      // Pieces of two versions of a file must never be joined.
      if (piece > 0 && got.version !== version) throw new Error("The file changed on the server while it was downloading. Try again.");
      version = got.version;
      const write = db.transaction(FILES, "readwrite");
      write.objectStore(FILES).put(got.bytes, pieceKey(keyBase, each.part, piece));
      await finished(write);
      this.setFraction(editionId, (before + end + 1) / total);
    }
    const write = db.transaction(FILES, "readwrite");
    write.objectStore(FILES).put({ type: each.mime, size: each.size, pieces, pieceSize } satisfies InPieces, fileKey(keyBase, each.part));
    await finished(write);
    return true;
  }

  /** A download or refresh is over, however it ended. */
  private stopped(editionId: string) {
    this.aborts.delete(editionId);
    this.downloading.set((all) => {
      const { [editionId]: _gone, ...rest } = all;
      return rest;
    });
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
    write.objectStore(FILES).delete(prefixRange(editionId));
    await finished(write);
  }

  private async clearFiles(keyBase: string) {
    const db = await this.database();
    const write = db.transaction(FILES, "readwrite");
    write.objectStore(FILES).delete(prefixRange(keyBase));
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
