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

/** A box on a page: x, y, width and height as fractions of the upright page, from its top-left. */
export type Rect = [x: number, y: number, width: number, height: number];

/**
 * Joins the many small boxes a text selection is made of into one per line,
 * so a highlight is a few clean bars and not a patchwork.
 */
export function mergeRects(rects: Rect[]): Rect[] {
  const sorted = rects
    .filter(([, , width, height]) => width > 0 && height > 0)
    .sort((a, b) => a[1] + a[3] / 2 - (b[1] + b[3] / 2) || a[0] - b[0]);
  const lines: Rect[] = [];
  for (const [x, y, width, height] of sorted) {
    const line = lines.find(([lx, ly, lw, lh]) => {
      const overlap = Math.min(ly + lh, y + height) - Math.max(ly, y);
      const sameLine = overlap > Math.min(lh, height) * 0.5;
      const gap = Math.max(lx, x) - Math.min(lx + lw, x + width);
      return sameLine && gap < Math.max(lh, height) * 0.6;
    });
    if (!line) {
      lines.push([x, y, width, height]);
      continue;
    }
    const right = Math.max(line[0] + line[2], x + width);
    const bottom = Math.max(line[1] + line[3], y + height);
    line[0] = Math.min(line[0], x);
    line[1] = Math.min(line[1], y);
    line[2] = right - line[0];
    line[3] = bottom - line[1];
  }
  const round = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 10000) / 10000;
  return lines.map(([x, y, width, height]) => [round(x), round(y), round(width), round(height)]);
}

/** A page's size in PDF points, upright. */
export interface PageSize {
  width: number;
  height: number;
}

/**
 * The locator of a highlight on a PDF page (docs/api.md, "Annotation").
 * The boxes are written both ways the apps read them: `rects` as fractions
 * of the page from its top-left, and `locations.rects` in PDF points from
 * the page's bottom-left.
 */
export function pdfHighlightLocator(
  page: number,
  total: number,
  text: string,
  rects: Rect[],
  size: PageSize,
): LocatorJson {
  const base = pdfLocator(page, total) as { locations: Record<string, unknown> };
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    ...base,
    locations: {
      ...base.locations,
      rects: rects.map(([x, y, width, height]) => [
        round(x * size.width),
        round((1 - y - height) * size.height),
        round(width * size.width),
        round(height * size.height),
      ]),
    },
    title: `Page ${page}`,
    text: { highlight: text },
    rects,
  };
}

function boxes(value: unknown): Rect[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (rect): rect is Rect =>
      Array.isArray(rect) && rect.length === 4 && rect.every((each) => typeof each === "number" && Number.isFinite(each)),
  );
}

/**
 * The boxes of a stored PDF highlight as fractions of the page from its
 * top-left, whichever way the app that made it wrote them. Anything
 * malformed is left out.
 */
export function rectsOf(locator: LocatorJson, size?: PageSize): Rect[] {
  const fractions = boxes((locator as { rects?: unknown }).rects);
  if (fractions.length > 0) return fractions;
  const points = boxes((locator as { locations?: { rects?: unknown } }).locations?.rects);
  if (!size || size.width <= 0 || size.height <= 0) return [];
  return points.map(([x, y, width, height]) => [
    x / size.width,
    1 - (y + height) / size.height,
    width / size.width,
    height / size.height,
  ]);
}
