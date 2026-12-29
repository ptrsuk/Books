import { useEffect, useMemo } from "react";
import type { Work } from "../api/types";
import { getApi } from "../session";
import { persistentStore, useStore } from "../store";
import { coverColour } from "./Cover";
import { coverColours, plainColours, type CoverColours } from "./coverColours";

// Worked out once for each cover and kept, so that a page has its colours at once.
const kept = persistentStore<Record<string, CoverColours>>("books.colours", {});
const MOST = 400;
const asked = new Set<string>();

const keyOf = (work: Work) => `${work.id} ${work.cover_edition_id ?? ""} ${work.cover_version ?? ""}`;

/** Reads the cover's dots off a small drawing of it; null when it cannot be had. */
async function look(address: string): Promise<CoverColours | null> {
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
    return coverColours(pen.getImageData(0, 0, 32, 48).data);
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

/** As custom properties for a part of the page that is in a book's colours. */
export function colourProps(colours: CoverColours): Record<string, string> {
  return { "--book-ground": colours.ground, "--book-accent": colours.accent, "--book-on-accent": colours.onAccent, "--book-heading": colours.heading };
}
