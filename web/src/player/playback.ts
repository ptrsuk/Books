import { worthOffering, type SleepMark } from "./slept";
import { audible, SilenceSkipper, supported as silenceSupported } from "./silence";
import type { AudioLocator, Chapter, Edition, ProgressRow, Work } from "../api/types";
import { cachedWorks, findEdition, formatClock } from "../library/data";
import { getOffline } from "../offline";
import { getApi } from "../session";
import { persistentStore, Store, useStore } from "../store";
import { listeningChanged } from "../stats";
import { getSync } from "../sync";
import { OfferGate, offerDetail } from "../sync/offers";
import { showToast } from "../ui/toasts";
import { createAnnotation } from "../reader/annotations";

// One audiobook plays at a time, on one <audio> element that outlives the
// player screen, so listening carries on while browsing the library.

export interface PlayerChapter {
  title: string;
  startMs: number;
  endMs: number;
}

export type SleepTimer = { kind: "time"; endsAt: number } | { kind: "chapter"; endMs: number } | null;

export interface PlayerState {
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  work: Work | null;
  edition: Edition | null;
  chapters: PlayerChapter[];
  playing: boolean;
  /** Waiting for audio data. */
  buffering: boolean;
  /** Position in the whole audiobook. */
  positionMs: number;
  durationMs: number;
  sleep: SleepTimer;
  /** Where a sleep timer stopped this audiobook, while that is worth asking about. */
  slept: SleepMark | null;
}

const IDLE: PlayerState = {
  status: "idle",
  error: null,
  work: null,
  edition: null,
  chapters: [],
  playing: false,
  buffering: false,
  positionMs: 0,
  durationMs: 0,
  sleep: null,
  slept: null,
};

const sleptAt = persistentStore<SleepMark | null>("books.slept", null);
/** Where the book was when the sleep timer was set. */
let sleepSetAt = 0;
const sleptThrough = (editionId: string, positionMs: number) => {
  const mark = sleptAt.get();
  return worthOffering(mark, editionId, positionMs) ? mark : null;
};

/** Goes back to before the listener slept, or stays (null); either way it is not asked again. */
export function wakeUp(positionMs: number | null) {
  sleptAt.set(null);
  patch({ slept: null });
  if (positionMs !== null) seek(positionMs);
}

export const playerPrefs = persistentStore("books.player", {
  rate: 1,
  volume: 1,
  back: 15,
  forward: 30,
  skipSilence: false,
  voiceBoost: false,
  /** Go back a few seconds when playing again after a pause. */
  rewind: true,
});

/**
 * How far to go back when playing again after resting this long: the last
 * words before a pause are the ones lost, and the longer the pause, the more.
 */
export function rewindFor(restedMs: number): number {
  if (restedMs >= 60 * 60_000) return 30_000;
  if (restedMs >= 10 * 60_000) return 15_000;
  if (restedMs >= 60_000) return 5_000;
  return 0;
}
/** When the audiobook was last left: paused here, or its saved place written (on any device). */
let restingSince: number | null = null;

export function setRewind(on: boolean) {
  playerPrefs.set((prefs) => ({ ...prefs, rewind: on }));
}

const state = new Store<PlayerState>(IDLE);
export const usePlayer = () => useStore(state);
export const usePlayerPrefs = () => useStore(playerPrefs);

const audio = new Audio();
audio.preload = "auto";

/** Where playback is this very moment; the state's own place moves only a few times a second. */
export const positionNow = () => (trackStarts[trackIndex] ?? 0) + audio.currentTime * 1000;

const skipper = new SilenceSkipper(audio, () => playerPrefs.get().rate);
/** Whether silence can be skipped for what is playing here. */
export const canSkipSilence = () => silenceSupported() && audible(audio.currentSrc || audio.src);
/** Turns skip silence on or off. Returns false when it could not be turned on. */
export function setSkipSilence(on: boolean): boolean {
  const done = on ? skipper.start() : (skipper.stop(), true);
  playerPrefs.set((prefs) => ({ ...prefs, skipSilence: on && done }));
  return done;
}

/** Lifts a quiet narrator. Returns false when it could not be turned on. */
export function setVoiceBoost(on: boolean): boolean {
  const done = skipper.setBoost(on);
  playerPrefs.set((prefs) => ({ ...prefs, voiceBoost: on && done }));
  return done;
}

let trackStarts: number[] = [];
let trackIndex = -1;
/** A seek to perform once the current track's data has loaded. */
let pendingSeekMs: number | null = null;
let lastSavedAt = 0;
let stopRemote: (() => void) | null = null;
let loadToken = 0;

const SAVE_EVERY_MS = 10_000;

function patch(change: Partial<PlayerState>) {
  state.set((previous) => ({ ...previous, ...change }));
}

function buildChapters(edition: Edition, durationMs: number): PlayerChapter[] {
  const marks: { title: string; startMs: number }[] = [];
  const listed = (edition.chapters ?? []).filter((c): c is Chapter & { start_ms: number } => c.start_ms != null);
  if (listed.length > 1) {
    for (const chapter of listed) {
      marks.push({ title: chapter.title || `Chapter ${chapter.index + 1}`, startMs: chapter.start_ms });
    }
  } else {
    // No chapter marks: the files themselves are the chapters.
    (edition.tracks ?? []).forEach((track, i) => {
      marks.push({ title: track.title || `Part ${i + 1}`, startMs: trackStarts[i] ?? 0 });
    });
  }
  marks.sort((a, b) => a.startMs - b.startMs);
  return marks.map((mark, i) => ({ ...mark, endMs: marks[i + 1]?.startMs ?? durationMs }));
}

function locatorPosition(row: ProgressRow | undefined, durationMs: number): number {
  if (!row || row.finished) return 0;
  const locator = row.locator as Partial<AudioLocator>;
  const position =
    locator.type === "audio" && typeof locator.position_ms === "number"
      ? locator.position_ms
      : row.percent * durationMs;
  // Almost at the end counts as finished: start again.
  return position >= durationMs - 2000 ? 0 : Math.max(0, position);
}

/** The track holding a position, and the offset inside it. */
function locate(positionMs: number): { track: number; offsetMs: number } {
  let track = 0;
  for (let i = 0; i < trackStarts.length; i++) {
    if (positionMs >= trackStarts[i]!) track = i;
  }
  return { track, offsetMs: positionMs - (trackStarts[track] ?? 0) };
}

function setTrack(index: number, offsetMs: number, play: boolean) {
  const edition = state.get().edition;
  if (!edition) return;
  if (index !== trackIndex) {
    trackIndex = index;
    pendingSeekMs = offsetMs;
    const request = ++sourceToken;
    sourcePending = true;
    startWhenReady = play;
    const use = (source: string) => {
      sourcePending = false;
      releaseSource(currentSource);
      currentSource = source;
      audio.src = source;
      audio.playbackRate = playerPrefs.get().rate;
      audio.load();
      if (startWhenReady) start();
      startWhenReady = false;
    };
    // The next file was looked up while this one was ending, so the change
    // happens at once: a locked phone gives a page that has gone quiet only
    // a moment before it stops it.
    const ready = takeReadied(edition.id, index);
    if (ready) use(ready);
    else {
      void trackSource(edition.id, index).then((source) => {
        // A later track change, or another book, has overtaken this one.
        if (request !== sourceToken) return releaseSource(source);
        use(source);
      });
    }
    return;
  } else if (audio.readyState >= 1) {
    audio.currentTime = offsetMs / 1000;
  } else {
    pendingSeekMs = offsetMs;
  }
  if (play) start();
}

let sourceToken = 0;
/** True while the file to play is being looked up: until then there is nothing for the audio element to start. */
let sourcePending = false;
/** Play was asked for meanwhile. */
let startWhenReady = false;
let currentSource = "";

/** Where a track plays from: the copy kept on this device, or the server. */
async function trackSource(editionId: string, index: number): Promise<string> {
  try {
    const offline = getOffline();
    await offline.ready;
    const kept = await offline.address(editionId, index);
    if (kept) return kept;
  } catch {
    // Storage unreadable: play from the server.
  }
  return getApi().mediaUrl(`/editions/${editionId}/tracks/${index}`);
}

/** The file after the one playing, found ahead of its turn. */
let readied: { editionId: string; index: number; source: string } | null = null;
let readying = -1;
/** How long before a file ends the next one is looked up. */
const READY_AHEAD_S = 45;

function readyNext() {
  const edition = state.get().edition;
  const next = trackIndex + 1;
  if (!edition || next >= trackStarts.length || readying === next || readied?.index === next) return;
  readying = next;
  const editionId = edition.id;
  void trackSource(editionId, next).then((source) => {
    if (readying !== next || state.get().edition?.id !== editionId) return releaseSource(source);
    dropReadied();
    readied = { editionId, index: next, source };
  });
}

function takeReadied(editionId: string, index: number): string | null {
  const found = readied;
  readying = -1;
  if (found?.editionId === editionId && found.index === index) {
    readied = null;
    return found.source;
  }
  dropReadied();
  return null;
}

function dropReadied() {
  if (readied) releaseSource(readied.source);
  readied = null;
}

function releaseSource(source: string) {
  if (source.startsWith("blob:")) URL.revokeObjectURL(source);
}

let loading: { editionId: string; done: Promise<void> } | null = null;

/**
 * Loads an audiobook and gets ready at the saved position. `placed` when the
 * caller goes to a place of its own, so the saved one need not be asked for.
 */
export function loadAudiobook(editionId: string, autoplay = false, placed = false): Promise<void> {
  // Two callers asking for the same book share one load.
  if (loading?.editionId === editionId) return loading.done;
  const done = load(editionId, autoplay, placed).finally(() => {
    if (loading?.done === done) loading = null;
  });
  loading = { editionId, done };
  return done;
}

/** Opens an audiobook at a given time and plays, as when switching from reading. */
export async function listenFrom(editionId: string, positionMs: number): Promise<void> {
  await loadAudiobook(editionId, false, true);
  const current = state.get();
  if (current.edition?.id !== editionId || current.status !== "ready") return;
  seek(positionMs);
  play();
}

/** How long to wait for the newest place before starting from the one held here. */
const PLACE_WAIT_MS = 1500;

async function load(editionId: string, autoplay: boolean, placed: boolean): Promise<void> {
  if (state.get().edition?.id === editionId && state.get().status !== "error") {
    if (autoplay) play();
    return;
  }
  stopPlayer();
  const token = ++loadToken;
  patch({ status: "loading" });
  try {
    const api = getApi();
    const offline = getOffline();
    // A place this browser has not heard of yet must not be overwritten by
    // starting from an older one, or from the beginning.
    const pulled = placed ? null : Promise.race([getSync().sync(), new Promise((resolve) => setTimeout(resolve, PLACE_WAIT_MS))]);
    await offline.ready;
    const kept = offline.get(editionId);
    const edition = kept?.edition ?? (await api.edition(editionId));
    const work = findEdition(cachedWorks(), editionId)?.work ?? kept?.work ?? (await api.work(edition.work_id));
    await pulled;
    if (token !== loadToken) return;
    if (edition.kind !== "audio" || !edition.tracks?.length) throw new Error("This is not an audiobook.");

    trackStarts = [];
    let total = 0;
    for (const track of edition.tracks) {
      trackStarts.push(total);
      total += track.duration_ms;
    }
    const durationMs = total || edition.duration_ms || 0;
    const sync = getSync();
    const positionMs = locatorPosition(sync.get(editionId), durationMs);
    restingSince = positionMs > 0 ? (sync.get(editionId)?.updated_at ?? null) : null;

    patch({
      status: "ready",
      error: null,
      work,
      edition,
      chapters: buildChapters(edition, durationMs),
      durationMs,
      positionMs,
      playing: false,
      sleep: null,
      slept: sleptThrough(edition.id, positionMs),
    });
    const at = locate(positionMs);
    setTrack(at.track, at.offsetMs, autoplay);
    updateMediaSession();

    stopRemote = sync.onRemote(editionId, onRemoteProgress);
  } catch (error) {
    if (token !== loadToken) return;
    const gone = (error as { status?: unknown } | null)?.status === 404;
    patch({ ...IDLE, status: "error", error: gone ? "This audiobook is no longer in the library." : error instanceof Error ? error.message : "Could not load." });
  }
}

/** Another device moved this audiobook's position. */
function onRemoteProgress(row: ProgressRow) {
  const current = state.get();
  if (!current.edition) return;
  const target = locatorPosition(row, current.durationMs);
  if (Math.abs(target - current.positionMs) < 5000) return;
  if (!current.playing) {
    // Not listening right now: quietly take the newer place.
    seek(target, { save: false });
    return;
  }
  gateFor(current.edition.id).offer(row.device_id, {
    title: `Jump to ${formatClock(target)}?`,
    detail: offerDetail(target > current.positionMs, "listened"),
    jump: () => seek(target, { save: false }),
  });
}

/** One gate per audiobook being played: what was turned down for one book says nothing about the next. */
let gate: { editionId: string; gate: OfferGate } | null = null;
function gateFor(editionId: string): OfferGate {
  if (gate?.editionId !== editionId) {
    gate?.gate.close();
    gate = { editionId, gate: new OfferGate(`remote-${editionId}`) };
  }
  return gate.gate;
}

/** Starts the audio, and says so when the browser will not. */
function start() {
  if (sourcePending) {
    startWhenReady = true;
    return;
  }
  void audio.play().catch((error: unknown) => {
    const name = error instanceof DOMException ? error.name : "";
    // Changing track or pausing straight away cuts a start short; that is not a failure.
    if (name === "AbortError") return;
    console.warn("The audio did not start:", error);
    patch({ playing: false });
    if (name === "NotAllowedError") {
      showToast(
        { title: "Press play to start", detail: "This browser only starts audio when you press a button." },
        { key: "play-blocked" },
      );
    }
  });
}

export function play() {
  const { status, sleep, positionMs, durationMs } = state.get();
  if (status !== "ready") return;
  // A timer that ran out during a pause has nothing left to stop.
  if (sleep?.kind === "time" && Date.now() >= sleep.endsAt) patch({ sleep: null });
  // Finished: again from the beginning, not from the start of the last file.
  if (positionMs >= durationMs - 500) seek(0, { save: false });
  // The page was left open overnight.
  const { edition, slept } = state.get();
  if (edition && !slept) patch({ slept: sleptThrough(edition.id, state.get().positionMs) });
  const rested = restingSince;
  restingSince = null;
  if (rested !== null && playerPrefs.get().rewind !== false) {
    const back = rewindFor(Date.now() - rested);
    const current = state.get();
    // Not back past the start of the chapter: that would announce it again.
    const floor = current.chapters[currentChapterIndex(current)]?.startMs ?? 0;
    const target = Math.max(floor, current.positionMs - back);
    if (back > 0 && target < current.positionMs) seek(target, { save: false });
  }
  start();
}

export function pause() {
  startWhenReady = false;
  audio.pause();
}

/** True while this audiobook is the one playing. */
export const playingNow = (editionId: string) => state.get().playing && state.get().edition?.id === editionId;

export function togglePlay() {
  if (audio.paused) play();
  else pause();
}

export function seek(positionMs: number, options: { save?: boolean } = {}) {
  const current = state.get();
  if (current.status !== "ready") return;
  const target = Math.min(Math.max(0, positionMs), Math.max(0, current.durationMs - 500));
  // A place that was chosen is played from exactly.
  restingSince = null;
  const at = locate(target);
  patch({ positionMs: target });
  // "End of chapter" means the one being listened to.
  if (current.sleep?.kind === "chapter") setSleepTimer("chapter");
  setTrack(at.track, at.offsetMs, current.playing);
  if (options.save !== false) save(true);
  updatePositionState();
}

/** Marks this moment, to come back to. Null when nothing is loaded. */
export function bookmarkHere(): { id: string; positionMs: number } | null {
  const current = state.get();
  if (current.status !== "ready" || !current.edition) return null;
  const at = locate(current.positionMs);
  const locator: AudioLocator & { title?: string } = {
    type: "audio",
    position_ms: Math.round(current.positionMs),
    track: at.track,
    track_position_ms: Math.round(at.offsetMs),
  };
  const chapter = current.chapters[currentChapterIndex(current)]?.title;
  if (chapter) locator.title = chapter;
  return { id: createAnnotation({ edition_id: current.edition.id, kind: "bookmark", locator: { ...locator } }), positionMs: current.positionMs };
}

export const skip = (seconds: number) => seek(state.get().positionMs + seconds * 1000);

export function currentChapterIndex(current = state.get()): number {
  let index = 0;
  current.chapters.forEach((chapter, i) => {
    if (current.positionMs >= chapter.startMs - 1) index = i;
  });
  return index;
}

export function nextChapter() {
  const current = state.get();
  const next = current.chapters[currentChapterIndex(current) + 1];
  if (next) seek(next.startMs);
}

/** Back to the start of this chapter, or to the one before if already there. */
export function previousChapter() {
  const current = state.get();
  const index = currentChapterIndex(current);
  const chapter = current.chapters[index];
  if (!chapter) return seek(0);
  if (current.positionMs - chapter.startMs > 3000 || index === 0) seek(chapter.startMs);
  else seek(current.chapters[index - 1]!.startMs);
}

export function setRate(rate: number) {
  playerPrefs.set((prefs) => ({ ...prefs, rate }));
  audio.playbackRate = rate;
  updatePositionState();
}

export function setVolume(volume: number) {
  playerPrefs.set((prefs) => ({ ...prefs, volume }));
  audio.volume = volume;
}

/** Minutes from now, "chapter" for the end of this chapter, or null for off. */
export function setSleepTimer(option: number | "chapter" | null) {
  const current = state.get();
  if (option !== null && !current.sleep) sleepSetAt = current.positionMs;
  if (option === null) patch({ sleep: null });
  else if (option === "chapter") {
    const chapter = current.chapters[currentChapterIndex(current)];
    patch({ sleep: { kind: "chapter", endMs: chapter?.endMs ?? current.durationMs } });
  } else patch({ sleep: { kind: "time", endsAt: Date.now() + option * 60_000 } });
}

/** Stops playback and forgets the audiobook. */
export function stopPlayer() {
  loadToken++;
  sourceToken++;
  sourcePending = false;
  startWhenReady = false;
  releaseSource(currentSource);
  currentSource = "";
  if (state.get().edition) save(true);
  stopRemote?.();
  stopRemote = null;
  listeningChanged(null);
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  trackIndex = -1;
  pendingSeekMs = null;
  readying = -1;
  dropReadied();
  gate?.gate.close();
  gate = null;
  state.set(IDLE);
  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = null;
    navigator.mediaSession.playbackState = "none";
  }
}

function save(force = false, finished = false) {
  const current = state.get();
  if (!current.edition || current.durationMs <= 0) return;
  const now = Date.now();
  if (!force && now - lastSavedAt < SAVE_EVERY_MS) return;
  lastSavedAt = now;
  const at = locate(current.positionMs);
  const locator: AudioLocator = {
    type: "audio",
    position_ms: Math.round(current.positionMs),
    track: at.track,
    track_position_ms: Math.round(at.offsetMs),
  };
  getSync().setProgress(
    current.edition.id,
    { ...locator },
    finished ? 1 : current.positionMs / current.durationMs,
    finished,
  );
}

// ------------------------------------------------------------ audio events

audio.volume = playerPrefs.get().volume;

audio.addEventListener("loadedmetadata", () => {
  if (pendingSeekMs !== null) {
    audio.currentTime = pendingSeekMs / 1000;
    pendingSeekMs = null;
  }
  // Browsers reset the rate when the source changes.
  audio.playbackRate = playerPrefs.get().rate;
});

audio.addEventListener("timeupdate", () => {
  const current = state.get();
  if (current.status !== "ready" || pendingSeekMs !== null || trackIndex < 0) return;
  const positionMs = (trackStarts[trackIndex] ?? 0) + audio.currentTime * 1000;
  patch({ positionMs });
  if (lockScreenLine() !== lockScreen) updateMediaSession();
  if (current.playing) save();
  // Listened on for a few minutes: this is where they wanted to be.
  if (current.slept && (positionMs > current.slept.to + 180_000 || positionMs < current.slept.from)) wakeUp(null);
  if (Number.isFinite(audio.duration) && audio.duration - audio.currentTime < READY_AHEAD_S) readyNext();
  const sleep = current.sleep;
  if (sleep && current.playing) {
    const due = sleep.kind === "time" ? Date.now() >= sleep.endsAt : positionMs >= sleep.endMs - 250;
    if (due) {
      pause();
      patch({ sleep: null });
      if (current.edition) sleptAt.set({ editionId: current.edition.id, from: sleepSetAt, to: positionMs, at: Date.now() });
    }
  }
});

audio.addEventListener("play", () => {
  // Pressing play is the gesture browsers want before sound may be listened to.
  if (playerPrefs.get().skipSilence && !skipper.on) skipper.start();
  if (playerPrefs.get().voiceBoost) skipper.setBoost(true);
  skipper.wake();
  patch({ playing: true });
  listeningChanged(state.get().edition?.id ?? null);
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
});
audio.addEventListener("pause", () => {
  // Moving to the next file pauses for a moment; that is not the user pausing.
  if (audio.ended) return;
  patch({ playing: false, buffering: false });
  restingSince = Date.now();
  listeningChanged(null);
  save(true);
  void getSync().push();
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
});
audio.addEventListener("waiting", () => patch({ buffering: true }));
audio.addEventListener("playing", () => patch({ buffering: false }));
audio.addEventListener("canplay", () => patch({ buffering: false }));
audio.addEventListener("ratechange", updatePositionState);

audio.addEventListener("ended", () => {
  const current = state.get();
  if (!current.edition) return;
  if (trackIndex + 1 < trackStarts.length) {
    setTrack(trackIndex + 1, 0, true);
    return;
  }
  patch({ playing: false, positionMs: current.durationMs });
  listeningChanged(null);
  save(true, true);
  void getSync().push();
});

/** Sources the service worker was asked for and the player would not take, so they are not tried again. */
const refusedKept = new Set<string>();

audio.addEventListener("error", () => {
  if (!audio.getAttribute("src") || state.get().status !== "ready") return;
  // A kept file played through the service worker that this browser's player
  // will not take: play the same file joined into one, from the same place.
  const edition = state.get().edition;
  if (edition && currentSource.includes("/kept/") && !refusedKept.has(currentSource)) {
    refusedKept.add(currentSource);
    const index = trackIndex;
    const at = Math.max(0, state.get().positionMs - (trackStarts[index] ?? 0));
    const playing = state.get().playing;
    const request = ++sourceToken;
    void getOffline()
      .file(edition.id, index)
      .then((file) => {
        if (request !== sourceToken) return;
        const source = file ? URL.createObjectURL(file) : getApi().mediaUrl(`/editions/${edition.id}/tracks/${index}`);
        currentSource = source;
        pendingSeekMs = at;
        audio.src = source;
        audio.playbackRate = playerPrefs.get().rate;
        audio.load();
        if (playing) start();
      })
      .catch(() => {});
    return;
  }
  patch({
    playing: false,
    buffering: false,
    status: "error",
    error:
      audio.error?.code === MediaError.MEDIA_ERR_NETWORK || !navigator.onLine
        ? "The connection to the server was lost while playing. Your place is saved; try again when the server is in reach."
        : "This audio could not be played. The file may be in a format this browser does not support.",
  });
});

// ------------------------------------------------------------ media keys

function updatePositionState() {
  const current = state.get();
  if (!("mediaSession" in navigator) || current.status !== "ready" || current.durationMs <= 0) return;
  const chapter = chapterSpan(current);
  try {
    navigator.mediaSession.setPositionState({
      duration: (chapter.endMs - chapter.startMs) / 1000,
      position: Math.min(Math.max(0, current.positionMs - chapter.startMs), chapter.endMs - chapter.startMs) / 1000,
      playbackRate: audio.playbackRate || 1,
    });
  } catch {
    // Some browsers reject states they consider inconsistent; not worth failing for.
  }
}

/** The chapter being heard, or the whole book when it has none: what the lock screen counts within. */
function chapterSpan(current: PlayerState): { startMs: number; endMs: number; title: string | undefined } {
  const index = currentChapterIndex(current);
  const chapter = current.chapters[index];
  const startMs = chapter?.startMs ?? 0;
  const endMs = chapter ? (current.chapters[index + 1]?.startMs ?? current.durationMs) : current.durationMs;
  return endMs > startMs ? { startMs, endMs, title: chapter?.title } : { startMs: 0, endMs: current.durationMs, title: undefined };
}
let lockScreen = "";
/** The line under the title: who wrote it, and how long the book still takes at this speed. */
function lockScreenLine(): string {
  const current = state.get();
  const minutes = Math.round((current.durationMs - current.positionMs) / 60_000 / (playerPrefs.get().rate || 1));
  const hours = Math.floor(minutes / 60);
  const left = minutes < 1 ? "" : `${[hours && `${hours} hr`, minutes % 60 && `${minutes % 60} min`].filter(Boolean).join(" ")} left`;
  return [chapterSpan(current).title, [current.work?.authors.join(", "), left].filter(Boolean).join(" · ")].join("\n");
}

function updateMediaSession() {
  if (!("mediaSession" in navigator)) return;
  const current = state.get();
  if (!current.work) return;
  const cover = getApi().coverUrl(current.work, false);
  lockScreen = lockScreenLine();
  navigator.mediaSession.metadata = new MediaMetadata({
    title: lockScreen.split("\n")[0] || current.work.title,
    artist: lockScreen.split("\n")[1],
    album: current.work.title,
    // No type: covers are JPEG or PNG, and a wrong one makes some lock screens show nothing.
    // The same picture is offered at each size a lock screen or car asks for.
    artwork: cover ? ["96x96", "256x256", "512x512"].map((sizes) => ({ src: cover, sizes })) : [],
  });
  const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
    ["play", play],
    ["pause", pause],
    ["seekbackward", (d) => skip(-(d.seekOffset ?? playerPrefs.get().back))],
    ["seekforward", (d) => skip(d.seekOffset ?? playerPrefs.get().forward)],
    ["previoustrack", previousChapter],
    ["nexttrack", nextChapter],
    ["seekto", (d) => d.seekTime != null && seek(chapterSpan(state.get()).startMs + d.seekTime * 1000)],
  ];
  for (const [action, handler] of handlers) {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch {
      // This browser does not offer that control.
    }
  }
  updatePositionState();
}

window.addEventListener("pagehide", () => {
  if (state.get().edition) save(true);
  if (state.get().playing) {
    // Hand over the time listened so far; playing may go on in the background.
    listeningChanged(null);
    listeningChanged(state.get().edition?.id ?? null);
    getSync().leave();
  }
});
