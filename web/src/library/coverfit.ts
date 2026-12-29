/**
 * Every cover in a list stands in the same 2:3 frame. A picture near that
 * shape fills it and loses a sliver at its edges; one that would lose more than
 * an eighth is shown whole, on a blurred copy of itself.
 */
export const FRAME = 2 / 3;
const MOST_LOST = 0.125;

export function coverFit(width: number, height: number): "fill" | "whole" {
  if (!(width > 0) || !(height > 0)) return "fill";
  const ratio = width / height;
  const lost = 1 - Math.min(ratio / FRAME, FRAME / ratio);
  return lost > MOST_LOST ? "whole" : "fill";
}
