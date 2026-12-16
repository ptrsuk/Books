import { Store, useStore } from "../store";

// What a browser does with downloads behind the page's back, and how much
// room it gives. None of this shows in a test on a laptop: it bites on a
// phone, on a home server reached over plain HTTP.

export interface Surroundings {
  /** HTTPS, or the device itself: where browsers allow a service worker. */
  secure: boolean;
  /** Running from the home screen or dock, in its own window. */
  standalone: boolean;
  userAgent: string;
  touchPoints: number;
}

export const surroundings = (): Surroundings => ({
  secure: window.isSecureContext,
  standalone:
    window.matchMedia?.("(display-mode: standalone)").matches === true || (navigator as { standalone?: boolean }).standalone === true,
  userAgent: navigator.userAgent,
  touchPoints: navigator.maxTouchPoints,
});

/** Safari, on anything: the browser that clears a site's storage after a week away. */
const isSafari = (env: Surroundings) =>
  /Safari\//.test(env.userAgent) && !/Chrome|Chromium|Edg\/|CriOS|FxiOS|EdgiOS|Android/.test(env.userAgent);
const isIos = (env: Surroundings) =>
  /iPhone|iPad|iPod/.test(env.userAgent) || (/Macintosh/.test(env.userAgent) && env.touchPoints > 1);

/** The step-by-step guide to an HTTPS address, in the project's documentation. */
export const HTTPS_GUIDE = "https://github.com/ptrsuk/Books/blob/main/docs/https.md";

export interface Caution {
  key: "no-offline-app" | "week" | "may-clear";
  title: string;
  detail: string;
  /** Where to read how to put it right. */
  guide?: { label: string; url: string };
}

/**
 * What the reader should know about downloads kept in this browser, most
 * serious first. `persisted` is the browser's answer to being asked to keep
 * them (null when it has not said).
 */
export function cautions(env: Surroundings, persisted: boolean | null): Caution[] {
  const found: Caution[] = [];
  if (!env.secure) {
    found.push({
      key: "no-offline-app",
      title: "Downloads need the server to be in reach here",
      detail:
        "This address is plain HTTP, and browsers only keep an app for offline use from HTTPS. Downloaded books open without the server only while this page stays open. To read with no connection at all, and to install Books as an app, open it through an HTTPS address: Tailscale Serve, or a reverse proxy.",
      guide: { label: "How to get an HTTPS address", url: HTTPS_GUIDE },
    });
  }
  // Every browser on an iPhone or iPad is Safari underneath, and follows its rule.
  if ((isIos(env) || isSafari(env)) && !env.standalone) {
    found.push({
      key: "week",
      title: "Safari clears downloads after a week away",
      detail: isIos(env)
        ? "If Books is not opened for seven days, Safari deletes what it kept, the sign-in included. Adding Books to the Home Screen (Share, then Add to Home Screen) stops that."
        : "If Books is not opened for seven days, Safari deletes what it kept, the sign-in included. Adding Books to the Dock (File, then Add to Dock) stops that.",
    });
  } else if (persisted === false) {
    found.push({
      key: "may-clear",
      title: "The browser may clear downloads when space runs short",
      detail: "It has not agreed to keep them for good. Installing Books as an app, or using it often, usually changes that.",
    });
  }
  return found;
}

/** Whether the browser has agreed to keep what is stored: null until asked. */
const persisted = new Store<boolean | null>(null);
export const usePersisted = () => useStore(persisted);

/** Asks the browser not to clear downloads under storage pressure. It may say no. */
export async function askToKeep(): Promise<boolean | null> {
  try {
    const storage = navigator.storage;
    if (!storage?.persist) return null;
    const answer = (await storage.persisted?.()) || (await storage.persist());
    persisted.set(answer);
    return answer;
  } catch {
    return null;
  }
}

/** Finds out, without asking for anything, whether storage is already kept for good. */
export async function checkKept(): Promise<void> {
  try {
    const answer = await navigator.storage?.persisted?.();
    if (typeof answer === "boolean") persisted.set(answer);
  } catch {
    // Not offered here.
  }
}

export interface Room {
  /** Bytes this site has stored. */
  used: number;
  /** Bytes the browser will let it store in all. */
  allowed: number;
}

/** How much room the browser gives this site, where it will say. */
export async function room(): Promise<Room | null> {
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (!estimate || typeof estimate.quota !== "number") return null;
    return { used: estimate.usage ?? 0, allowed: estimate.quota };
  } catch {
    return null;
  }
}

const gigabytes = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);

/** The message for a download that will not fit, or null when it will (or the browser will not say). */
export function tooBig(size: number, space: Room | null): string | null {
  if (!space) return null;
  const free = Math.max(0, space.allowed - space.used);
  // A little slack: the browser's figures are estimates.
  if (size * 1.05 < free) return null;
  return `This needs ${gigabytes(size)} and the browser allows Books about ${gigabytes(free)} more on this device. Remove other downloads in Settings, or free some space on the device.`;
}

/** Whether an error from storage means "full". Browsers word it differently. */
export function isFull(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name ?? "";
  const message = (error as { message?: string } | null)?.message ?? "";
  return name === "QuotaExceededError" || /quota|storage is full|not enough (space|storage)/i.test(message);
}

export const FULL_MESSAGE =
  "This device has no room left for it. Remove other downloads in Settings, or free some space on the device, and try again.";

/** A file too big to hold in memory while it is saved shows up as one of these. */
export function isTooLarge(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name ?? "";
  const message = (error as { message?: string } | null)?.message ?? "";
  return name === "RangeError" || /array buffer allocation|invalid array length|out of memory/i.test(message);
}

export const TOO_LARGE_MESSAGE =
  "One of its files is too big for this browser to download in one piece. It still plays from the server.";
