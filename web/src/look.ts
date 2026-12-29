import { useEffect } from "react";
import { useAppearance } from "./appearance";
import { colourProps, useBookColours } from "./library/bookColours";
import { findEdition, latestProgress, useLibrary } from "./library/data";
import type { Work } from "./api/types";
import type { Route } from "./router";
import { useAllProgress } from "./sync";

/** The book the app is about just now: the one that is open, else the one read last. */
function useBookInHand(route: Route): Work | null {
  const { works } = useLibrary();
  const progress = useAllProgress();
  if (route.name === "work") {
    const work = works.find((each) => each.id === route.workId);
    if (work) return work;
  }
  if (route.name === "read" || route.name === "listen") {
    const found = findEdition(works, route.editionId);
    if (found) return found.work;
  }
  let last: { work: Work; at: number } | null = null;
  for (const work of works) {
    const row = latestProgress(work, progress);
    if (row && row.percent > 0 && !row.finished && row.updated_at > (last?.at ?? 0)) last = { work, at: row.updated_at };
  }
  return last?.work ?? null;
}

/** Dresses the app in the colours of that book, which it returns. */
export function useBookLook(route: Route): Work | null {
  const work = useBookInHand(route);
  const colours = useBookColours(work);
  useEffect(() => {
    const { style } = document.documentElement;
    if (!colours) return;
    for (const [name, value] of Object.entries(colourProps(colours))) style.setProperty(name, value);
  }, [colours]);
  return work;
}

/** For a part of a screen that is in the book's colours whatever is around it, unless plain light or dark was chosen. */
export function useBookPart(): { "data-look"?: "book" } {
  return useAppearance() === "book" ? { "data-look": "book" } : {};
}
