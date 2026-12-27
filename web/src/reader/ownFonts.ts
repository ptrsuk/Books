import type { OwnFont } from "../api/types";
import { accountKey, getApi, getSession } from "../session";
import { persistentStore } from "../store";

// Fonts people brought themselves. The server keeps the files, so they are
// there on every device; the list is remembered here for when it is away.

const known = persistentStore<{ account: string; fonts: OwnFont[] }>("books.fonts", { account: "", fonts: [] });

const account = () => {
  const session = getSession();
  return session ? accountKey(session) : "";
};

/** This person's fonts; nobody else's who used this browser. */
export const ownFonts = (): OwnFont[] => (known.get().account === account() ? known.get().fonts : []);
export const ownFontsStore = known;

/** Asks the server again. Quiet when it cannot be reached or is too old to have them. */
export async function refreshFonts(): Promise<void> {
  try {
    const { fonts } = await getApi().fonts();
    if (JSON.stringify({ account: account(), fonts }) !== JSON.stringify(known.get())) known.set({ account: account(), fonts });
  } catch {
    // The list from last time stands.
  }
}

/** The families among the files, by name. */
export function familiesOf(fonts: OwnFont[]): string[] {
  return [...new Set(fonts.map((font) => font.family))].sort((a, b) => a.localeCompare(b));
}

const KEY = "own:";
export const ownKey = (family: string) => KEY + family;
export const ownFamily = (key: string): string | null => (key.startsWith(KEY) ? key.slice(KEY.length) : null);
/** With a common book font behind it, for the letters it lacks and for where it is not to be had. */
export const ownStack = (family: string) => `"${family.replace(/["\\]/g, "")}", Georgia, "Noto Serif", serif`;

const SHELF = "earmark-fonts";

/** A font's file, from this browser's own shelf where it was put before. */
export async function fontBlob(font: OwnFont): Promise<Blob> {
  const address = new URL(`fonts/${font.id}`, document.baseURI).href;
  // Browsers offer the shelf only on secure pages.
  const shelf = "caches" in window ? await caches.open(SHELF).catch(() => null) : null;
  const kept = await shelf?.match(address).catch(() => undefined);
  if (kept) return kept.blob();
  const bytes = await getApi().download(`/fonts/${font.id}`);
  const blob = new Blob([bytes as BlobPart], { type: `font/${font.format}` });
  await shelf?.put(address, new Response(blob)).catch(() => {});
  return blob;
}
