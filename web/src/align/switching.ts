import { useEffect, useState } from "react";
import type { Edition, ProgressRow, Work } from "../api/types";
import { getOffline } from "../offline";
import { listenFrom, loadAudiobook, pause, seek } from "../player/playback";
import { navigate } from "../router";
import { getApi } from "../session";
import { getSync } from "../sync";
import { showToast } from "../ui/toasts";
import { alignmentFor, firstOnPage, heardBetween, heardOnPage, isPaged, nearAudio, nearBook, openBookAt, sentenceAt, toAudio, toBook, type Alignment, type Handover } from "./index";
import { anchorsOf, roughAudio, roughBook, type Anchor } from "./estimate";

// One book in two forms: which editions belong together, and how to get from
// a place in one to the same place in the other.

export interface Pair {
  bookId: string;
  audioId: string;
  /** Sentence by sentence, when the two have been lined up. */
  exact: Alignment | null;
  anchors: Anchor[];
  durationMs: number;
  /** The audiobook tells the book too differently to be kept in step: each keeps its own place. */
  differs?: boolean;
}

const details = async (id: string): Promise<Edition> => getOffline().get(id)?.edition ?? (await getApi().edition(id));

/** The other form of this edition, if the library has one. */
export async function pairFor(work: Work, edition: Edition): Promise<Pair | null> {
  const exact = await alignmentFor(edition.id);
  if (exact) {
    return { bookId: exact.ebookEditionId, audioId: exact.audioEditionId, exact, anchors: [], durationMs: 0 };
  }
  const audio = edition.kind === "audio" ? edition : work.editions.find((each) => each.kind === "audio");
  const book =
    edition.kind !== "audio"
      ? edition
      : (work.editions.find((each) => each.kind === "epub") ?? work.editions.find((each) => each.kind === "pdf"));
  if (!audio || !book) return null;
  if (book.differs_from?.includes(audio.id) || audio.differs_from?.includes(book.id)) return { bookId: book.id, audioId: audio.id, exact: null, anchors: [], durationMs: 0, differs: true };
  const pair: Pair = { bookId: book.id, audioId: audio.id, exact: null, anchors: [], durationMs: audio.duration_ms ?? 0 };
  try {
    const [written, spoken] = await Promise.all([details(book.id), details(audio.id)]);
    pair.durationMs = spoken.duration_ms ?? pair.durationMs;
    if (book.kind === "epub") pair.anchors = anchorsOf(written, spoken);
  } catch {
    // Without the chapters, how far through the whole book still says something.
  }
  return pair.durationMs > 0 ? pair : null;
}

export function usePair(work: Work | null, edition: Edition | null): Pair | null {
  const [pair, setPair] = useState<Pair | null>(null);
  useEffect(() => {
    let alive = true;
    setPair(null);
    if (work && edition) void pairFor(work, edition).then((found) => alive && setPair(found), () => {});
    return () => {
      alive = false;
    };
    // The work's own details may be refreshed while it is open; the pair is the same.
  }, [work?.id, edition?.id]);
  return pair;
}

export interface ReadingPlace {
  href: string;
  /** How far through the chapter's text, 0 to 1. */
  progression: number;
  /** The same for the foot of the page, when a page is what is being looked at. */
  until?: number;
  /** How far through the book. */
  percent: number;
}

/** When the audiobook says what is on this page, or null when it leaves this part out. */
export function audioPlace(pair: Pair, place: ReadingPlace): number | null {
  if (pair.exact) {
    const { map } = pair.exact;
    const onPage = place.until === undefined ? null : firstOnPage(map, place.href, place.progression, place.until);
    return onPage ?? (isPaged(map) ? nearAudio : toAudio)(map, place.href, place.progression);
  }
  return roughAudio(pair.anchors, place.href, place.progression, place.percent, pair.durationMs);
}

/** The page of the book with what the audiobook is saying, or null when it is not in the book. */
export function bookPlace(pair: Pair, ms: number): Handover | null {
  if (!pair.exact) return roughBook(pair.anchors, ms, pair.durationMs);
  const place = toBook(pair.exact.map, ms);
  if (!place) return isPaged(pair.exact.map) ? nearBook(pair.exact.map, ms) : null;
  const sentence = sentenceAt(pair.exact.map, ms);
  return sentence?.href === place.href ? { ...place, offset: sentence.from } : place;
}

/** Says so when the place is not exact. `found`: whether the very words were matched. */
function sayAbout(pair: Pair, found: boolean) {
  if (pair.exact && found) return;
  showToast(
    {
      title: "About here",
      detail: pair.exact
        ? "The audiobook does not say these very words, so the place is a close guess."
        : "This book and its audiobook have not been lined up yet, so the place is a close guess.",
    },
    { key: "about-here", seconds: 6 },
  );
}

function sayDiffers(opened: string) {
  showToast(
    { title: "A different version", detail: `This audiobook tells the book too differently to follow it, so ${opened} opens where you left it.` },
    { key: "about-here", seconds: 8 },
  );
}

/** From the page to the player, at the same words, playing: where listening was left if that is on this page, else its first sentence. */
export function switchToListening(pair: Pair, place: ReadingPlace) {
  if (pair.differs) {
    sayDiffers("it");
    return navigate({ name: "listen", editionId: pair.audioId }, { replace: true });
  }
  const left = getSync().get(pair.audioId);
  const heard = left && !left.finished ? (left.locator as { position_ms?: unknown }).position_ms : null;
  const goOn =
    pair.exact && typeof heard === "number" && place.until !== undefined &&
    heardOnPage(pair.exact.map, heard, place.href, place.progression, place.until);
  const ms = goOn ? (heard as number) : audioPlace(pair, place);
  if (ms === null) {
    showToast({ title: "No audio for this part", detail: "This part of the book is not in the audiobook." });
    return;
  }
  void listenFrom(pair.audioId, ms);
  sayAbout(pair, !pair.exact || !isPaged(pair.exact.map) || firstOnPage(pair.exact.map, place.href, place.progression, place.until ?? 1) !== null);
  // In place of the book: going back leads to the library from either.
  navigate({ name: "listen", editionId: pair.audioId }, { replace: true });
}

/** From the player to the page being read out. */
export function switchToReading(pair: Pair, ms: number) {
  if (pair.differs) {
    pause();
    sayDiffers("the book");
    return navigate({ name: "read", editionId: pair.bookId }, { replace: true });
  }
  const place = bookPlace(pair, ms);
  if (!place) {
    showToast({ title: "No text for this part", detail: "This part of the audiobook is not in the book." });
    return;
  }
  pause();
  openBookAt(pair.bookId, place);
  sayAbout(pair, !pair.exact || toBook(pair.exact.map, ms) !== null);
  navigate({ name: "read", editionId: pair.bookId }, { replace: true });
}

/** From the player to the page where the last few minutes began, with what was said since marked. */
export function showMissed(pair: Pair, ms: number, minutes: number) {
  const startMs = Math.max(0, ms - minutes * 60_000);
  const first = pair.exact && heardBetween(pair.exact.map, startMs, ms)[0];
  if (!first) {
    showToast({ title: "No text for this part", detail: "What was just said is not in the book." });
    return;
  }
  pause();
  const place = bookPlace(pair, startMs);
  openBookAt(pair.bookId, {
    href: first.href,
    offset: first.from,
    progression: place?.href === first.href ? place.progression : 0,
    percent: place?.percent,
    missed: { startMs, endMs: ms },
  });
  navigate({ name: "read", editionId: pair.bookId }, { replace: true });
}

/** How much later the other form must have been used to count as further along. */
const LATER_MS = 30_000;

/** A PDF's place is its page, which is what a PDF's map counts in; null for anything else. */
export function pdfPage(locator: unknown): string | null {
  const { type, locations } = locator as { type?: unknown; locations?: { fragments?: unknown; position?: unknown } };
  const fragments = Array.isArray(locations?.fragments) ? locations.fragments : [];
  const page = fragments.map((each) => /page=\d+/.exec(String(each))?.[0]).find(Boolean);
  return page ?? (type === "application/pdf" && typeof locations?.position === "number" ? `page=${locations.position}` : null);
}

function placeOf(row: ProgressRow): ReadingPlace {
  const page = pdfPage(row.locator);
  if (page) return { href: page, progression: 0, until: 1, percent: row.percent };
  const locator = row.locator as { href?: unknown; locations?: { progression?: unknown } };
  return {
    href: typeof locator.href === "string" ? locator.href.split("#")[0]! : "",
    progression: typeof locator.locations?.progression === "number" ? locator.locations.progression : 0,
    percent: row.percent,
  };
}

/** The answer if it comes in time; opening a book does not wait for a slow server. */
const soon = <T>(answer: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([answer.catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);

/** The other file of the same book, its PDF or its EPUB, when that was read since this one was. */
export function readSince(work: Work, edition: Edition, rowOf: (id: string) => ProgressRow | undefined): { edition: Edition; row: ProgressRow } | null {
  if (edition.kind === "audio") return null;
  let last: { edition: Edition; row: ProgressRow } | null = null;
  for (const other of work.editions) {
    const row = other.kind !== "audio" && other.id !== edition.id ? rowOf(other.id) : undefined;
    if (row && row.updated_at > (last?.row.updated_at ?? 0)) last = { edition: other, row };
  }
  if (!last || last.row.finished || last.row.percent <= 0.001) return null;
  return last.row.updated_at > (rowOf(edition.id)?.updated_at ?? 0) + LATER_MS ? last : null;
}

/** The place in one file of a book of a place in another; as far through the book when the server cannot say. */
async function samePlace(edition: Edition, left: { edition: Edition; row: ProgressRow }): Promise<{ place: Handover; exact: boolean }> {
  const { textOffset } = (left.row.locator as { locations?: { textOffset?: unknown } }).locations ?? {};
  const place = { ...placeOf(left.row), offset: typeof textOffset === "number" ? textOffset : undefined };
  const found = await soon(getApi().samePlace(edition.id, left.edition.id, place), 8000);
  return found ? { place: found, exact: found.exact } : { place: { percent: left.row.percent }, exact: false };
}

/**
 * Opens an edition from the library. When another form of it was used more
 * recently, it opens where that one was left: they are one book.
 */
export async function carryOn(work: Work, edition: Edition): Promise<void> {
  const audio = edition.kind === "audio";
  const open = () => navigate({ name: audio ? "listen" : "read", editionId: edition.id });
  const rowOf = (id: string) => getSync().get(id);
  const say = (title: string, exact: boolean) => showToast({ title, detail: exact ? undefined : "The place is a close guess." }, { key: "about-here", seconds: 5 });

  const last = readSince(work, edition, rowOf);
  const heard = Math.max(0, ...work.editions.filter((each) => each.kind === "audio" && !edition.differs_from?.includes(each.id)).map((each) => rowOf(each.id)?.updated_at ?? 0));
  if (last && last.row.updated_at >= heard) {
    const found = await samePlace(edition, last);
    openBookAt(edition.id, found.place);
    say(`Carrying on from the page you were reading in the ${last.edition.kind === "pdf" ? "PDF" : "book"}`, found.exact);
    return open();
  }
  const twins = work.editions.some((each) => (each.kind === "audio") !== audio) || (edition.aligned_with?.length ?? 0) > 0;
  if (!twins) return open();
  const pair = await soon(pairFor(work, edition), 1500);
  // The audiobook goes with one file of the book; the other, if that was read last, is a step further.
  const book = audio && pair && !pair.differs && edition.id === pair.audioId ? work.editions.find((each) => each.id === pair.bookId) : undefined;
  const since = book && readSince(work, book, rowOf);
  if (pair && book && since && since.row.updated_at > (rowOf(edition.id)?.updated_at ?? 0) + LATER_MS) {
    const { place, exact } = await samePlace(book, since);
    const ms = audioPlace(pair, { href: place.href ?? "", progression: place.progression ?? 0, percent: place.percent ?? 0 });
    if (ms === null) return open();
    void loadAudiobook(edition.id, false, true).then(() => seek(ms));
    say("Carrying on from the page you were reading", exact && pair.exact !== null);
    return open();
  }
  const mine = getSync().get(edition.id);
  const other = pair && getSync().get(audio ? pair.bookId : pair.audioId);
  if (!pair || pair.differs || !other || other.finished || other.percent <= 0 || other.updated_at < (mine?.updated_at ?? 0) + LATER_MS) return open();
  if (audio) {
    const ms = audioPlace(pair, placeOf(other));
    if (ms === null || edition.id !== pair.audioId) return open();
    void loadAudiobook(edition.id, false, true).then(() => seek(ms));
  } else {
    const ms = (other.locator as { position_ms?: unknown }).position_ms;
    const place = typeof ms === "number" ? bookPlace(pair, ms) : null;
    if (!place || edition.id !== pair.bookId) return open();
    openBookAt(edition.id, place);
  }
  say(audio ? "Carrying on from the page you were reading" : "Carrying on from where you were listening", pair.exact !== null);
  open();
}
