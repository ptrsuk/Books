import { ApiError } from "../api/client";
import { getApi } from "../session";
import { FORMAT, isMap, type AlignmentMap } from "./map";

export { boxesOf, type Box, firstOnPage, isPaged, nearAudio, nearBook, heardBetween, heardOnPage, sentenceAt, toAudio, toBook, wordAt, type AlignmentMap, type Passage, type Sentence } from "./map";

export interface Alignment {
  ebookEditionId: string;
  audioEditionId: string;
  map: AlignmentMap;
}

interface Listed {
  ebook_edition_id: string;
  audio_edition_id: string;
  format: string;
}

const found = new Map<string, Promise<Alignment | null>>();

/**
 * The map that lets this edition switch to its other form, if one has been
 * made. Asked once per edition per visit; null when there is none, or the
 * server cannot be reached.
 */
export function alignmentFor(editionId: string): Promise<Alignment | null> {
  let pending = found.get(editionId);
  if (!pending) {
    pending = load(editionId).catch((error) => {
      // Offline or a passing failure: ask again next time.
      if (!(error instanceof ApiError)) found.delete(editionId);
      return null;
    });
    found.set(editionId, pending);
  }
  return pending;
}

async function load(editionId: string): Promise<Alignment | null> {
  const api = getApi();
  const listed = await api.request<Listed[]>("GET", `/editions/${editionId}/alignments`);
  const entry = listed.find((each) => each.format === FORMAT);
  if (!entry) return null;
  const stored = await api.request<{ map: unknown }>(
    "GET",
    `/alignments/${entry.ebook_edition_id}/${entry.audio_edition_id}`,
  );
  if (!isMap(stored.map)) return null;
  const alignment: Alignment = {
    ebookEditionId: entry.ebook_edition_id,
    audioEditionId: entry.audio_edition_id,
    map: stored.map,
  };
  // The same map answers for the other edition too.
  found.set(entry.ebook_edition_id, Promise.resolve(alignment));
  found.set(entry.audio_edition_id, Promise.resolve(alignment));
  return alignment;
}

/** A place in a book: exact when `offset` is there, near it otherwise. */
export interface Handover {
  /** Missing when all that is known is how far through the book it is. */
  href?: string;
  /** How far through the chapter's text, 0 to 1. */
  progression?: number;
  /** Characters into the chapter's text (reader/epub/sentence.ts). */
  offset?: number;
  /** How far through the book, 0 to 1. */
  percent?: number;
  /** Set when the listener asked what they missed: the stretch of audio to mark. */
  missed?: { startMs: number; endMs: number };
  /** Set when it was found by searching the library: the words, to be marked on the page. */
  found?: { before: string; match: string; after: string };
}

/**
 * A place to open a book at, handed from the player to the reader when the
 * listener switches to reading. Taken once.
 */
let handover: { editionId: string; place: Handover } | null = null;

export function openBookAt(editionId: string, place: Handover) {
  handover = { editionId, place };
}

export function takeHandover(editionId: string): Handover | null {
  if (handover?.editionId !== editionId) return null;
  const { place } = handover;
  handover = null;
  return place;
}
