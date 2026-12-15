import type { LocatorJson, ProgressRow } from "../../api/types";

// A PDF position as a Readium Locator: the page is carried three ways
// (fragment, position, progression) so any app can read it back.

export function pdfLocator(page: number, total: number): LocatorJson {
  return {
    href: "publication.pdf",
    type: "application/pdf",
    locations: {
      fragments: [`page=${page}`],
      position: page,
      progression: total > 0 ? (page - 1) / total : 0,
      totalProgression: total > 0 ? (page - 1) / total : 0,
    },
  };
}

/** The 1-based page a saved position points at, or null if it has none. */
export function pageFromLocator(row: ProgressRow | undefined, total: number): number | null {
  if (!row || row.finished) return null;
  const locations = (row.locator as { locations?: Record<string, unknown> }).locations ?? {};
  const fragments = Array.isArray(locations.fragments) ? locations.fragments : [];
  for (const fragment of fragments) {
    const match = /page=(\d+)/.exec(String(fragment));
    if (match) return Math.max(1, Number(match[1]));
  }
  if (typeof locations.position === "number" && locations.position >= 1) return Math.round(locations.position);
  const fraction =
    typeof locations.totalProgression === "number" ? locations.totalProgression : row.percent;
  if (total > 0 && fraction > 0) return Math.min(total, Math.floor(fraction * total) + 1);
  return null;
}
