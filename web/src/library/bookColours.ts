import { useEffect, useMemo } from "react";
import type { Work } from "../api/types";
import { getApi } from "../session";
import { persistentStore, useStore } from "../store";
import { coverColour } from "./Cover";
import { coverColours, plainColours, type CoverColours } from "./coverColours";

/** The colours, and how light the cover is as a whole, 0 to 1. */
type Kept = CoverColours & { light: number };

// Worked out once for each cover and kept, so that a page has its colours at once.
const kept = persistentStore<Record<string, Kept>>("books.cover-colours", {});
const MOST = 400;
const asked = new Set<string>();

const keyOf = (work: Work) => `${work.id} ${work.cover_edition_id ?? ""} ${work.cover_version ?? ""}`;

/** Reads the cover's dots off a small drawing of it; null when it cannot be had. */
async function look(address: string): Promise<Kept | null> {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = address;
  try {
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 48;
    const pen = canvas.getContext("2d", { willReadFrequently: true })!;
    pen.drawImage(image, 0, 0, 32, 48);
    const dots = pen.getImageData(0, 0, 32, 48).data;
    let light = 0;
    for (let at = 0; at < dots.length; at += 4) light += 0.3 * dots[at]! + 0.59 * dots[at + 1]! + 0.11 * dots[at + 2]!;
    return { ...coverColours(dots), light: light / 255 / (32 * 48) };
  } catch {
    return null;
  }
}

/** The colours of a book's cover, or while they are not known those it is bound in. */
export function useBookColours(work: Work | null | undefined): CoverColours | null {
  const all = useStore(kept);
  const key = work ? keyOf(work) : "";
  useEffect(() => {
    if (!work || kept.get()[key] || asked.has(key)) return;
    const address = getApi().coverUrl(work, true);
    if (!address) return;
    asked.add(key);
    void look(address).then((found) => {
      // Out of reach now, it may be there the next time.
      if (!found) return void asked.delete(key);
      kept.set((before) => Object.fromEntries([...Object.entries(before), [key, found] as const].slice(-MOST)));
    });
  }, [work, key]);
  const found = all[key];
  // The same object while nothing changes: the reader lays its pages out again when these do.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the key says which work it is
  return useMemo(() => (work ? (found ?? plainColours(coverColour(work))) : null), [key, found]);
}

/** How light a book's cover is, 0 to 1, or 0 while that is not known. */
export function useCoverLight(work: Work | null | undefined): number {
  const all = useStore(kept);
  return (work && all[keyOf(work)]?.light) || 0;
}

/** As custom properties for a part of the page that is in a book's colours. */
export function colourProps(colours: CoverColours): Record<string, string> {
  return { "--book-ground": colours.ground, "--book-accent": colours.accent, "--book-on-accent": colours.onAccent, "--book-heading": colours.heading };
}
