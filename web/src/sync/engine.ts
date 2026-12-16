import { ApiError, type Api } from "../api/client";
import type { Annotation, BookState, Collection, InkRow, LocatorJson, ProgressRow, PushResult, SessionRow } from "../api/types";
import { Store } from "../store";
import { decide, MAX_FUTURE_MS } from "./merge";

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
  /** The server's name for the run of sequence numbers `seq` belongs to (docs/api.md, "After a restore"). */
  history?: string;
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
/**
 * The server refuses rows dated more than a day ahead of it. A row held here
 * that is dated about that far into this device's own future was written
 * while its clock was wrong, and the clock has since been put right.
 * (A row a little ahead is normal: a device never dates a change before the
 * row it replaces, so one whose clock runs slow writes just past the last.)
 */
const FUTURE_SLACK_MS = MAX_FUTURE_MS - 5 * 60_000;

/** The kinds of row that are kept whole and merged by `updated_at`, each with its queue of unsent changes. */
const TABLES = [
  ["progress", "queue"],
  ["annotations", "annotationQueue"],
  ["collections", "collectionQueue"],
  ["states", "stateQueue"],
] as const;
type Dated = { updated_at: number };
type Tables = Record<string, Record<string, Dated>>;

/** A row the server would not take because this device's clock is more than a day ahead. It waits; see `redate`. */
const misdated = (result: { status: string; reason?: string }) => result.status === "rejected" && result.reason === "clock_too_far_ahead";

/**
 * The time to hold a local row to when a pulled row is weighed against it.
 * A row that is not waiting to be sent and is dated in this device's own
 * future never reached the server (it was written under a wrong clock), so
 * it does not stand in the way of what the server holds.
 */
function standing(local: Dated | undefined, queued: Dated | undefined, now: number): number | undefined {
  if (!local) return undefined;
  if (!queued && local.updated_at > now + FUTURE_SLACK_MS) return undefined;
  return local.updated_at;
}

export class SyncEngine {
  readonly progress: Store<Record<string, ProgressRow>>;
  readonly annotations: Store<Record<string, Annotation>>;
  readonly collections: Store<Record<string, Collection>>;
  readonly states: Store<Record<string, BookState>>;
  readonly ink: Store<Record<string, InkRow>>;
  readonly status = new Store<SyncStatus>("idle");
  /** True while the server refuses this device's changes because its clock is more than a day ahead. */
  readonly clockAhead = new Store(false);
  /** True once this browser knows what the server holds for the account: after its first pull, now or on an earlier visit. */
  readonly known = new Store(false);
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
    this.known.set(this.saved.seq > 0 || this.saved.history !== undefined);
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
    window.addEventListener("storage", this.onStorage);
    void this.sync();
    this.connect();
  }

  stop() {
    this.stopped = true;
    window.removeEventListener("online", this.onReturn);
    window.removeEventListener("pagehide", this.onLeave);
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("storage", this.onStorage);
    window.clearTimeout(this.pushTimer);
    window.clearTimeout(this.socketTimer);
    this.socket?.close();
    this.socket = null;
  }

  /**
   * Another tab of this browser saved its copy. Both tabs write the same
   * place, whole, so without this the last one to write would wipe out the
   * other's unsent changes. Each row is kept in its newer state.
   */
  private onStorage = (event: StorageEvent) => {
    if (event.key !== this.storageKey || !event.newValue) return;
    let theirs: Saved;
    try {
      theirs = { ...EMPTY, ...(JSON.parse(event.newValue) as Partial<Saved>) };
    } catch {
      return;
    }
    const mine = this.saved as unknown as Tables;
    const other = theirs as unknown as Tables;
    let gained = false;
    let theyLack = false;
    for (const name of [...TABLES.flat(), "sessionQueue"]) {
      const merged = { ...mine[name] };
      for (const [id, row] of Object.entries(other[name] ?? {})) {
        if (!merged[id] || row.updated_at > merged[id].updated_at) {
          merged[id] = row;
          gained = true;
        }
      }
      for (const [id, row] of Object.entries(merged)) {
        const there = other[name]?.[id];
        if (!there || row.updated_at > there.updated_at) theyLack = true;
      }
      mine[name] = merged;
    }
    // Their handwriting list and place in the server's history go with whichever tab has pulled further.
    if (theirs.seq > this.saved.seq) {
      this.saved.seq = theirs.seq;
      this.saved.ink = theirs.ink;
      this.saved.libraryVersion = theirs.libraryVersion;
      gained = true;
    }
    if (theyLack) this.commit();
    else if (gained) this.show();
    if (Object.keys(this.saved.queue).length + Object.keys(this.saved.annotationQueue).length > 0) this.schedulePush();
  };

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

  private queued(): number {
    const saved = this.saved;
    return [saved.queue, saved.annotationQueue, saved.collectionQueue, saved.sessionQueue, saved.stateQueue].reduce(
      (count, queue) => count + Object.keys(queue).length,
      0,
    );
  }

  /**
   * Unsent rows dated in this device's own future were written while its
   * clock was wrong, and the server refuses anything more than a day ahead.
   * Now that the clock says otherwise they are dated now, so they can go.
   */
  private redate() {
    const now = Date.now();
    const tables = this.saved as unknown as Tables;
    let changed = false;
    for (const [store, queue] of TABLES) {
      for (const [id, row] of Object.entries(tables[queue]!)) {
        if (row.updated_at <= now + FUTURE_SLACK_MS) continue;
        const fixed = { ...row, updated_at: now };
        tables[queue] = { ...tables[queue], [id]: fixed };
        tables[store] = { ...tables[store], [id]: fixed };
        changed = true;
      }
    }
    if (changed) this.commit();
  }

  private async doPush() {
    window.clearTimeout(this.pushTimer);
    this.redate();
    // The server takes 2000 rows at a time; a long spell offline can leave more than that.
    for (let waiting = this.queued(); waiting > 0; ) {
      const rows = Object.values(this.saved.queue).slice(0, PUSH_LIMIT);
      const notes = Object.values(this.saved.annotationQueue).slice(0, PUSH_LIMIT);
      const shelves = Object.values(this.saved.collectionQueue).slice(0, PUSH_LIMIT);
      const sessions = Object.values(this.saved.sessionQueue).slice(0, PUSH_LIMIT);
      const states = Object.values(this.saved.stateQueue).slice(0, PUSH_LIMIT);
      this.status.set("syncing");
      try {
        const response = await this.api.push(rows, notes, shelves, sessions, states);
        const refused = [response.progress, response.annotations, response.collections, response.states].some((list) => list?.some(misdated));
        this.clockAhead.set(refused);
        this.settle(rows, response.progress, notes, response.annotations ?? []);
        this.settleCollections(shelves, response.collections ?? []);
        this.settleSessions(sessions);
        this.settleStates(states, response.states);
        this.status.set("idle");
      } catch (error) {
        this.failed(error);
        return;
      }
      // Go round again only while that made the queue shorter: rows the server will not take yet stay in it.
      const left = this.queued();
      if (left >= waiting) return;
      waiting = left;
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
      // A wrong clock is the one verdict that can change: the row waits for the clock to be put right.
      if (misdated(result)) continue;
      // Whatever else the verdict, retrying will not change it. Leave the queue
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
      if (misdated(result)) continue;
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
      if (misdated(result)) continue;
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
      if (misdated(result)) continue;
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
        const since = this.saved.seq;
        const page = await this.api.pull(since);
        const renewed = page.history !== undefined && this.saved.history !== undefined && page.history !== this.saved.history;
        if (renewed || page.seq < since) {
          // The server was restored from an older copy, or set up afresh: its
          // history has a new name, or (a server too old to name it) knows
          // less than this browser has seen. Start again from its beginning,
          // and offer it everything held here, deletions included.
          this.startOver(page.history);
          continue;
        }
        // The first answer from a server that names its history: nothing to compare it with yet.
        if (page.history !== undefined) this.saved.history = page.history;
        const now = Date.now();
        const progress = { ...this.saved.progress };
        const remote: ProgressRow[] = [];
        for (const row of page.progress) {
          const local = progress[row.edition_id];
          if (decide(standing(local, this.saved.queue[row.edition_id], now), row.updated_at, now).result !== "applied") continue;
          progress[row.edition_id] = row;
          if (row.device_id !== this.deviceId) remote.push(row);
        }
        this.saved.progress = progress;
        const annotations = { ...this.saved.annotations };
        for (const row of page.annotations ?? []) {
          const local = annotations[row.id];
          if (decide(standing(local, this.saved.annotationQueue[row.id], now), row.updated_at, now).result === "applied") {
            annotations[row.id] = row;
          }
        }
        this.saved.annotations = annotations;
        const collections = { ...this.saved.collections };
        for (const row of page.collections ?? []) {
          const local = collections[row.id];
          if (decide(standing(local, this.saved.collectionQueue[row.id], now), row.updated_at, now).result === "applied") collections[row.id] = row;
        }
        this.saved.collections = collections;
        const states = { ...this.saved.states };
        for (const row of page.states ?? []) {
          const local = states[row.work_id];
          if (decide(standing(local, this.saved.stateQueue[row.work_id], now), row.updated_at, now).result === "applied") states[row.work_id] = row;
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
      this.known.set(true);
      this.status.set("idle");
    } catch (error) {
      this.failed(error);
    }
    // What a restored server was offered goes once the pull has said what it holds.
    if (this.restarted) {
      this.restarted = false;
      void this.push();
    }
  }

  private restarted = false;

  /** Forgets how far the server's history had been read and queues every row held here to be offered again. */
  private startOver(history?: string) {
    const tables = this.saved as unknown as Tables;
    for (const [store, queue] of TABLES) tables[queue] = { ...tables[store], ...tables[queue] };
    this.saved.seq = 0;
    if (history !== undefined) this.saved.history = history;
    this.restarted = true;
    this.commit();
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
    this.show();
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.saved));
    } catch {
      // Storage full or blocked: positions still sync while the tab is open.
    }
  }

  /** Tells the page what is held now, without saving it. */
  private show() {
    this.progress.set(this.saved.progress);
    this.annotations.set(this.saved.annotations);
    this.collections.set(this.saved.collections);
    this.states.set(this.saved.states);
    this.ink.set(this.saved.ink);
    this.libraryVersion.set(this.saved.libraryVersion);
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
      let message: { type?: string; seq?: number; history?: string; device_id?: string | null; library_version?: number };
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.type === "hello") {
        // Ahead of this browser: something to fetch. Behind it, or a history
        // of another name: a restored server, which the pull deals with.
        const renewed = message.history !== undefined && this.saved.history !== undefined && message.history !== this.saved.history;
        if (renewed || (message.seq ?? this.saved.seq) !== this.saved.seq) void this.pull();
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
