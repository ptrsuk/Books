import { useEffect, useState } from "react";
import { useReaderPrefs } from "./prefs";

/** When pages take on a warmer colour. The app has the same rule in BooksCore/Comfort.swift. */
export type Warmth = "off" | "evenings" | "always";

/** How far along the warmth is, 0 to 1: evenings run from eight until seven, coming and going over an hour. */
export function warmthAt(when: Warmth, date: Date): number {
  if (when !== "evenings") return when === "always" ? 1 : 0;
  const hour = date.getHours() + date.getMinutes() / 60;
  if (hour >= 20) return Math.min(1, hour - 20);
  return hour < 6 ? 1 : Math.max(0, 7 - hour);
}

/** What white becomes. */
export const warmTint = (amount: number) => `rgb(255 ${Math.round(255 * (1 - 0.2 * amount))} ${Math.round(255 * (1 - 0.5 * amount))})`;

/** The colour to lay over the page, multiplied with it; null while pages keep their own. */
export function useWarmTint(): string | null {
  const { warmth, warmthStrength } = useReaderPrefs();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (warmth !== "evenings") return;
    setNow(new Date());
    // It gets later while someone reads.
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, [warmth]);
  const amount = warmthAt(warmth, now) * warmthStrength;
  return amount > 0 ? warmTint(amount) : null;
}
