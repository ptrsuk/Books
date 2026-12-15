// Readium's web navigator counts how far through a chapter the reader is by
// how far the chapter has been scrolled, out of how far it can scroll: 0 on
// the first page and 1 on the last. A place that comes from elsewhere (the
// audiobook's position, say) is a fraction of the chapter's text instead.
// Given as is, it would open a page or two early; in a two-page chapter,
// anything short of the very end would open on the first page.

/**
 * The progression to give Readium so that the page holding `fraction` of the
 * chapter's text is shown. `total` is the laid-out length of the chapter and
 * `view` the length of one page (widths when paged, heights when scrolling).
 */
export function progressionFor(fraction: number, total: number, view: number, paged: boolean): number {
  const part = Math.min(1, Math.max(0, fraction));
  const scrollable = total - view;
  if (!(scrollable > 0) || !(view > 0)) return 0;
  if (!paged) return Math.min(1, (part * total) / scrollable);
  const pages = Math.max(1, Math.round(total / view));
  const page = Math.min(pages - 1, Math.floor(part * pages));
  return Math.min(1, (page * view) / scrollable);
}

/**
 * The other way round: the fraction of the chapter's text at the top of the
 * page Readium reports as `progression`.
 */
export function fractionFor(progression: number, total: number, view: number): number {
  const part = Math.min(1, Math.max(0, progression));
  const scrollable = total - view;
  if (!(scrollable > 0) || !(total > 0)) return 0;
  return (part * scrollable) / total;
}
