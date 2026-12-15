import { ApiError, type Api } from "../api/client";
import type { Annotation, BookState, Collection, InkRow, LocatorJson, ProgressRow, PushResult, SessionRow } from "../api/types";
import { Store } from "../store";
import { decide } from "./merge";

// Reading and listening positions, offline first: every change is written
// here and queued, pushed when the server is reachable, and everything that
// changed elsewhere is pulled (docs/api.md, "Sync").

interface Saved {
  /** The newest position known for each edition, ours or another device's. */
  progress: Record<string, ProgressRow>;
  /** Positions not yet accepted by the server, newest only, by edition. */
  queue: Record<string, ProgressRow>;
  /** Highlights, notes and bookmarks by id, deleted ones included. */
  annotations: Record<string, Annotation>;
  /** Annotation changes not yet accepted by the server, by id. */
  annotationQueue: Record<string, Annotation>;
  /** The user's shelves by id, deleted ones included. */
  collections: Record<string, Collection>;
  collectionQueue: Record<string, Collection>;
  /** What the user says of each book (shelf, rating), by work. */
  states: Record<string, BookState>;
  stateQueue: Record<string, BookState>;
  /** Pages with handwriting made on another device, by "<edition>:<page>". Read only here. */
  ink: Record<string, InkRow>;
  /** Reading and listening sessions not yet accepted by the server, by id. */
  sessionQueue: Record<string, SessionRow>;
  /** The last sequence number pulled. */
  seq: number;
  libraryVersion: number;
}

const EMPTY: Saved = {
  progress: {},
  queue: {},
  annotations: {},
  annotationQueue: {},
  collections: {},
  collectionQueue: {},
  sessionQueue: {},
  states: {},
  stateQueue: {},
  ink: {},
  seq: 0,
  libraryVersion: 0,
};

export type SyncStatus = "idle" | "syncing" | "offline";

/** A position that arrived from another device for an edition. */
export type RemoteListener = (row: ProgressRow) => void;

const PUSH_DELAY_MS = 1500;
const PUSH_LIMIT = 2000;

export class SyncEngine {
  readonly progress: Store<Record<string, ProgressRow>>;
  readonly annotations: Store<Record<string, Annotation>>;
  readonly collections: Store<Record<string, Collection>>;
  readonly states: Store<Record<string, BookState>>;
  readonly ink: Store<Record<string, InkRow>>;
  readonly status = new Store<SyncStatus>("idle");
  readonly libraryVersion: Store<number>;

  private saved: Saved;
  private pushTimer: number | undefined;
  private pushing: Promise<void> | null = null;
  private pulling: Promise<void> | null = null;
  private socket: WebSocket | null = null;
  private socketRetry = 0;
  private socketTimer: number | undefined;
  private stopped = false;
  private remoteListeners = new Map<string, Set<RemoteListener>>();

  constructor(
    private readonly api: Api,
    private readonly deviceId: string,
    private readonly storageKey: string,
  ) {
    this.saved = load(storageKey);
    this.progress = new Store(this.saved.progress);
    this.annotations = new Store(this.saved.annotations);
    this.collections = new Store(this.saved.collections);
    this.states = new Store(this.saved.states);
    this.ink = new Store(this.saved.ink);
    this.libraryVersion = new Store(this.saved.libraryVersion);
  }

  // ------------------------------------------------------------ lifecycle

  start() {
    window.addEventListener("online", this.onReturn);
    window.addEventListener("pagehide", this.onLeave);
    document.addEventListener("visibilitychange", this.onVisibility);
    void this.sync();
    this.connect();
  }

  stop() {
    this.stopped = true;
    window.removeEventListener("online", this.onReturn);
    window.removeEventListener("pagehide", this.onLeave);
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.clearTimeout(this.pushTimer);
    window.clearTimeout(this.socketTimer);
    this.socket?.close();
    this.socket = null;
  }

  private onReturn = () => {
    void this.sync();
    this.connect();
  };

  private onVisibility = () => {
    if (document.visibilityState === "visible") this.onReturn();
    else this.onLeave();
  };

  /** The tab is going away: send what is queued without waiting for an answer. */
  leave = () => this.onLeave();

  private onLeave = () => {
    const rows = Object.values(this.saved.queue).slice(0, PUSH_LIMIT);
    const notes = Object.values(this.saved.annotationQueue).slice(0, PUSH_LIMIT);
    const shelves = Object.values(this.saved.collectionQueue).slice(0, PUSH_LIMIT);
    const sessions = Object.values(this.saved.sessionQueue).slice(0, PUSH_LIMIT);
    const states = Object.values(this.saved.stateQueue).slice(0, PUSH_LIMIT);
    if (rows.length + notes.length + shelves.length + sessions.length + states.length === 0) return;
    window.clearTimeout(this.pushTimer);
    this.api.push(rows, notes, shelves, sessions, states, true).then(
      (response) => {
        this.settle(rows, response.progress, notes, response.annotations ?? []);
        this.settleCollections(shelves, response.collections ?? []);
        this.settleSessions(sessions);
        this.settleStates(states, response.states);
      },
      () => {},
    );
  };

  // ------------------------------------------------------------- reading

  get(editionId: string): ProgressRow | undefined {
    return this.saved.progress[editionId];
  }

  /** Records where the user is now, and queues it for the server. */
  setProgress(editionId: string, locator: LocatorJson, percent: number, finished = false) {
    const row: ProgressRow = {
      edition_id: editionId,
      locator,
      percent: Math.min(1, Math.max(0, percent)),
      finished,
      // Never go backwards in time against a row we already hold, or a clock
      // that was set back would make this device lose to its own past.
      updated_at: Math.max(Date.now(), (this.saved.progress[editionId]?.updated_at ?? 0) + 1),
      device_id: this.deviceId,
    };
    this.saved.progress = { ...this.saved.progress, [editionId]: row };
    this.saved.queue = { ...this.saved.queue, [editionId]: row };
    this.commit();
    this.schedulePush();
  }

  /**
   * Creates or changes a highlight, note or bookmark, and queues it. Pass
   * `deleted: true` to remove one; the deletion reaches every device.
   */
  saveAnnotation(annotation: Omit<Annotation, "updated_at" | "device_id" | "server_updated_at">) {
    const previous = this.saved.annotations[annotation.id];
    const row: Annotation = {
      ...annotation,
      updated_at: Math.max(Date.now(), (previous?.updated_at ?? 0) + 1),
      device_id: this.deviceId,
    };
    this.saved.annotations = { ...this.saved.annotations, [row.id]: row };
    this.saved.annotationQueue = { ...this.saved.annotationQueue, [row.id]: row };
    this.commit();
    this.schedulePush();
  }

  /**
   * Creates or changes a shelf, and queues it. The whole shelf is sent each
   * time, members included. Pass `deleted: true` to remove it everywhere.
   */
  saveCollection(collection: Omit<Collection, "updated_at" | "device_id" | "server_updated_at">) {
    const previous = this.saved.collections[collection.id];
    const row: Collection = {
      ...collection,
      updated_at: Math.max(Date.now(), (previous?.updated_at ?? 0) + 1),
      device_id: this.deviceId,
    };
    this.saved.collections = { ...this.saved.collections, [row.id]: row };
    this.saved.collectionQueue = { ...this.saved.collectionQueue, [row.id]: row };
    this.commit();
    this.schedulePush();
  }

  /**
   * Says where a book stands (want to read, finished by hand, given up) or
   * rates it. The whole row is sent each time, so pass every field.
   */
  saveState(state: Omit<BookState, "updated_at">) {
    const previous = this.saved.states[state.work_id];
    const row: BookState = { ...state, updated_at: Math.max(Date.now(), (previous?.updated_at ?? 0) + 1) };
    this.saved.states = { ...this.saved.states, [row.work_id]: row };
    this.saved.stateQueue = { ...this.saved.stateQueue, [row.work_id]: row };
    this.commit();
    this.schedulePush();
  }

  /**
   * Queues a reading or listening session. The same session is saved again
   * as it grows; only its newest state is sent.
   */
  saveSession(row: SessionRow) {
    this.saved.sessionQueue = { ...this.saved.sessionQueue, [row.id]: row };
    this.commit();
    this.schedulePush();
  }

  /** Calls `listener` when another device moves this edition's position. */
  onRemote(editionId: string, listener: RemoteListener): () => void {
    let set = this.remoteListeners.get(editionId);
    if (!set) this.remoteListeners.set(editionId, (set = new Set()));
    set.add(listener);
    return () => set.delete(listener);
  }

  // ------------------------------------------------------------- syncing

  /** Push what is queued, then pull what changed. Safe to call at any time. */
  async sync(): Promise<void> {
    await this.push();
    await this.pull();
  }

  private schedulePush() {
    window.clearTimeout(this.pushTimer);
    this.pushTimer = window.setTimeout(() => void this.push(), PUSH_DELAY_MS);
  }

  push(): Promise<void> {
    this.pushing ??= this.doPush().finally(() => {
      this.pushing = null;
    });
    return this.pushing;
  }

  private async doPush() {
    window.clearTimeout(this.pushTimer);
    const rows = Object.values(this.saved.queue).slice(0, PUSH_LIMIT);
    const notes = Object.values(this.saved.annotationQueue).slice(0, PUSH_LIMIT);
    const shelves = Object.values(this.saved.collectionQueue).slice(0, PUSH_LIMIT);
    const sessions = Object.values(this.saved.sessionQueue).slice(0, PUSH_LIMIT);
    const states = Object.values(this.saved.stateQueue).slice(0, PUSH_LIMIT);
    if (rows.length + notes.length + shelves.length + sessions.length + states.length === 0) return;
    this.status.set("syncing");
    try {
      const response = await this.api.push(rows, notes, shelves, sessions, states);
      this.settle(rows, response.progress, notes, response.annotations ?? []);
      this.settleCollections(shelves, response.collections ?? []);
      this.settleSessions(sessions);
      this.settleStates(states, response.states);
      this.status.set("idle");
    } catch (error) {
      this.failed(error);
    }
  }

  /** Applies the server's verdicts on pushed rows. */
  private settle(
    sent: ProgressRow[],
    results: PushResult[],
    sentNotes: Annotation[],
    noteResults: PushResult<Annotation>[],
  ) {
    const queue = { ...this.saved.queue };
    const progress = { ...this.saved.progress };
    const remote: ProgressRow[] = [];
    for (const result of results) {
      const pushed = sent.find((row) => row.edition_id === result.id);
      // Whatever the verdict, retrying will not change it. Leave the queue
      // alone only if the user has moved on since this row was sent.
      if (pushed && queue[result.id]?.updated_at === pushed.updated_at) delete queue[result.id];
      if (result.status !== "stale" || !result.current) continue;
      // The server holds something newer: adopt it unless we moved since.
      const local = progress[result.id];
      if (!local || result.current.updated_at >= local.updated_at) {
        progress[result.id] = result.current;
        if (result.current.device_id !== this.deviceId) remote.push(result.current);
      }
    }
    this.saved.queue = queue;
    this.saved.progress = progress;

    const noteQueue = { ...this.saved.annotationQueue };
    const annotations = { ...this.saved.annotations };
    for (const result of noteResults) {
      const pushed = sentNotes.find((row) => row.id === result.id);
      if (pushed && noteQueue[result.id]?.updated_at === pushed.updated_at) delete noteQueue[result.id];
      if (result.status !== "stale" || !result.current) continue;
      const local = annotations[result.id];
      if (!local || result.current.updated_at >= local.updated_at) annotations[result.id] = result.current;
    }
    this.saved.annotationQueue = noteQueue;
    this.saved.annotations = annotations;

    this.commit();
    for (const row of remote) this.announce(row);
  }

  private settleCollections(sent: Collection[], results: PushResult<Collection>[]) {
    const queue = { ...this.saved.collectionQueue };
    const collections = { ...this.saved.collections };
    for (const result of results) {
      const pushed = sent.find((row) => row.id === result.id);
      if (pushed && queue[result.id]?.updated_at === pushed.updated_at) delete queue[result.id];
      if (result.status !== "stale" || !result.current) continue;
      const local = collections[result.id];
      if (!local || result.current.updated_at >= local.updated_at) collections[result.id] = result.current;
    }
    this.saved.collectionQueue = queue;
    this.saved.collections = collections;
    this.commit();
  }

  /**
   * The server has answered a push that carried these sessions. Whatever it
   * made of them (a server older than reading stats makes nothing of them),
   * sending the same state again would change nothing.
   */
  private settleSessions(sent: SessionRow[]) {
    if (sent.length === 0) return;
    const queue = { ...this.saved.sessionQueue };
    for (const row of sent) if (queue[row.id]?.updated_at === row.updated_at) delete queue[row.id];
    this.saved.sessionQueue = queue;
    this.commit();
  }

  /** A server older than book states answers nothing for them; they wait in the queue for a newer one. */
  private settleStates(sent: BookState[], results: PushResult<BookState>[] | undefined) {
    if (sent.length === 0 || !results) return;
    const queue = { ...this.saved.stateQueue };
    const states = { ...this.saved.states };
    for (const result of results) {
      const pushed = sent.find((row) => row.work_id === result.id);
      if (pushed && queue[result.id]?.updated_at === pushed.updated_at) delete queue[result.id];
      if (result.status !== "stale" || !result.current) continue;
      const local = states[result.id];
      if (!local || result.current.updated_at >= local.updated_at) states[result.id] = result.current;
    }
    this.saved.stateQueue = queue;
    this.saved.states = states;
    this.commit();
  }

  pull(): Promise<void> {
    this.pulling ??= this.doPull().finally(() => {
      this.pulling = null;
    });
    return this.pulling;
  }

  private async doPull() {
    this.status.set("syncing");
    try {
      for (;;) {
        const page = await this.api.pull(this.saved.seq);
        const progress = { ...this.saved.progress };
        const remote: ProgressRow[] = [];
        for (const row of page.progress) {
          const local = progress[row.edition_id];
          if (decide(local?.updated_at, row.updated_at, Date.now()).result !== "applied") continue;
          progress[row.edition_id] = row;
          if (row.device_id !== this.deviceId) remote.push(row);
        }
        this.saved.progress = progress;
        const annotations = { ...this.saved.annotations };
        for (const row of page.annotations ?? []) {
          const local = annotations[row.id];
          if (decide(local?.updated_at, row.updated_at, Date.now()).result === "applied") {
            annotations[row.id] = row;
          }
        }
        this.saved.annotations = annotations;
        const collections = { ...this.saved.collections };
        for (const row of page.collections ?? []) {
          const local = collections[row.id];
          if (decide(local?.updated_at, row.updated_at, Date.now()).result === "applied") collections[row.id] = row;
        }
        this.saved.collections = collections;
        const states = { ...this.saved.states };
        for (const row of page.states ?? []) {
          const local = states[row.work_id];
          if (decide(local?.updated_at, row.updated_at, Date.now()).result === "applied") states[row.work_id] = row;
        }
        this.saved.states = states;
        if (page.ink?.length) {
          const ink = { ...this.saved.ink };
          for (const row of page.ink) {
            const key = `${row.edition_id}:${row.page}`;
            if (ink[key] && ink[key].updated_at > row.updated_at) continue;
            if (row.deleted) delete ink[key];
            else ink[key] = { edition_id: row.edition_id, page: row.page, preview_size: row.preview_size, updated_at: row.updated_at, deleted: false };
          }
          this.saved.ink = ink;
        }
        this.saved.seq = Math.max(this.saved.seq, page.seq);
        this.saved.libraryVersion = page.library_version;
        this.commit();
        for (const row of remote) this.announce(row);
        if (!page.has_more) break;
      }
      this.status.set("idle");
    } catch (error) {
      this.failed(error);
    }
  }

  private failed(error: unknown) {
    // A refusal from the server is not a connection problem; a 401 has
    // already signed the session out through the API client.
    this.status.set(error instanceof ApiError ? "idle" : "offline");
  }

  private announce(row: ProgressRow) {
    for (const listener of this.remoteListeners.get(row.edition_id) ?? []) listener(row);
  }

  private commit() {
    this.progress.set(this.saved.progress);
    this.annotations.set(this.saved.annotations);
    this.collections.set(this.saved.collections);
    this.states.set(this.saved.states);
    this.ink.set(this.saved.ink);
    this.libraryVersion.set(this.saved.libraryVersion);
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.saved));
    } catch {
      // Storage full or blocked: positions still sync while the tab is open.
    }
  }

  // ------------------------------------------------------------ WebSocket

  /** The socket is only a nudge that says when to pull. */
  private connect() {
    if (this.stopped || this.socket || !this.api.token) return;
    window.clearTimeout(this.socketTimer);
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.api.mediaUrl("/sync/ws").replace(/^http/, "ws"));
    } catch {
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      this.socketRetry = 0;
    };
    socket.onmessage = (event) => {
      let message: { type?: string; seq?: number; device_id?: string | null; library_version?: number };
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.type === "hello") {
        if ((message.seq ?? 0) > this.saved.seq) void this.pull();
        this.noteLibrary(message.library_version);
      } else if (message.type === "changes") {
        if (message.device_id !== this.deviceId) void this.pull();
      } else if (message.type === "library") {
        this.noteLibrary(message.library_version);
      }
    };
    socket.onclose = () => {
      if (this.socket === socket) this.socket = null;
      if (this.stopped) return;
      const delay = Math.min(60_000, 1000 * 2 ** this.socketRetry++);
      this.socketTimer = window.setTimeout(() => this.connect(), delay);
    };
  }

  private noteLibrary(version: number | undefined) {
    if (version === undefined || version === this.saved.libraryVersion) return;
    this.saved.libraryVersion = version;
    this.commit();
  }
}

function load(key: string): Saved {
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Saved>;
      // Data saved before annotations were kept here: pull again from the
      // start so highlights made earlier on other devices arrive.
      // The same for what was said about books before this browser kept that.
      if (!saved.annotations || !saved.collections || !saved.states || !saved.ink) saved.seq = 0;
      return { ...EMPTY, ...saved };
    }
  } catch {
    // Unreadable: start again from the server's copy.
  }
  return { ...EMPTY };
}
