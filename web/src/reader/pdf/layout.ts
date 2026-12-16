// How PDF pages are laid out on the screen: how big, and one or two across.

export interface PageSize {
  width: number;
  height: number;
}

/** CSS pixels per PDF point at 100%. */
export const POINT = 96 / 72;
/** Space between two pages side by side, in pixels. */
export const GUTTER = 10;
/** Space kept clear at each side of the pages. */
const EDGE = 12;

export type Zoom = "fit" | "page" | number;
export type Spread = "auto" | "single" | "double";

/**
 * Whether pages go two across. Left to itself, that is on a screen wide
 * enough to show two upright pages at a readable size: a laptop or a tablet
 * on its side, not a phone turned sideways.
 */
export function twoAcross(spread: Spread, total: number, first: PageSize | undefined, width: number, height: number): boolean {
  if (total < 3 || !first) return false;
  if (spread !== "auto") return spread === "double";
  const upright = first.height >= first.width;
  return upright && width >= 1000 && height >= 520 && width > height * 1.15;
}

/**
 * The pages in rows. Two across, the first page stands alone as a book's
 * cover does, so that the pages after it pair as they do in print.
 */
export function rowsOf(total: number, two: boolean): number[][] {
  if (!two) return Array.from({ length: total }, (_, index) => [index + 1]);
  const rows: number[][] = total > 0 ? [[1]] : [];
  for (let page = 2; page <= total; page += 2) rows.push(page + 1 <= total ? [page, page + 1] : [page]);
  return rows;
}

/** The scale, in pixels per point, for a zoom setting on this screen. */
export function scaleFor(zoom: Zoom, first: PageSize | undefined, width: number, height: number, two: boolean): number {
  if (!first || !width) return POINT;
  if (typeof zoom === "number") return zoom * POINT;
  const across = two ? first.width * 2 : first.width;
  // One page is not stretched across a very wide window; two may use it all.
  const room = (two ? width : Math.min(width, 1200)) - EDGE * 2 - (two ? GUTTER : 0);
  const byWidth = room / across;
  // "Fit page" shows a whole page, top to bottom, between the bars' edges.
  const byHeight = zoom === "page" && height > 0 ? (height - EDGE * 2) / first.height : Infinity;
  return Math.min(2.5, Math.max(0.2, Math.min(byWidth, byHeight)));
}
