import { ApiError } from "../api/client";
import { getApi } from "../session";
import { FORMAT, isMap, type AlignmentMap } from "./map";

export { toAudio, toBook, type AlignmentMap } from "./map";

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

/**
 * A place to open a book at, handed from the player to the reader when the
 * listener switches to reading. Taken once.
 */
let handover: { editionId: string; href: string; progression: number } | null = null;

export function openBookAt(editionId: string, href: string, progression: number) {
  handover = { editionId, href, progression };
}

export function takeHandover(editionId: string): { href: string; progression: number } | null {
  if (handover?.editionId !== editionId) return null;
  const taken = handover;
  handover = null;
  return taken;
}
