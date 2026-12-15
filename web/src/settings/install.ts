import { Store, useStore } from "../store";

// Putting the reader on the home screen or in the dock, so it opens in its
// own window like an app. Browsers differ: Chrome and Edge hand over a
// prompt to show when the user asks; Safari has no prompt, only its Share
// menu; Firefox on a computer cannot install at all.

/** Chrome's event that carries the install prompt. */
interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export type InstallState =
  /** Already running in its own window. */
  | { kind: "installed" }
  /** The browser will show its prompt when asked. */
  | { kind: "ready" }
  /** Safari on iPhone or iPad: the user adds it from the Share menu. */
  | { kind: "ios" }
  /** Safari on a Mac: File menu, Add to Dock. */
  | { kind: "mac-safari" }
  /** Browsers only install from HTTPS (or this computer itself). */
  | { kind: "insecure" }
  | { kind: "unavailable" };

let prompt: InstallPrompt | null = null;

export function installState(
  env: { standalone: boolean; secure: boolean; userAgent: string; touchPoints: number; hasPrompt: boolean } = {
    standalone:
      window.matchMedia?.("(display-mode: standalone)").matches === true ||
      (navigator as { standalone?: boolean }).standalone === true,
    secure: window.isSecureContext,
    userAgent: navigator.userAgent,
    touchPoints: navigator.maxTouchPoints,
    hasPrompt: prompt !== null,
  },
): InstallState {
  if (env.standalone) return { kind: "installed" };
  if (env.hasPrompt) return { kind: "ready" };
  const agent = env.userAgent;
  // An iPad says it is a Mac; only the touch screen gives it away.
  const ios = /iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && env.touchPoints > 1);
  // Adding to the home screen works on any address there, but it only opens
  // in its own window, and offline, from HTTPS.
  if (ios) return { kind: "ios" };
  if (!env.secure) return { kind: "insecure" };
  if (/Macintosh/.test(agent) && /Safari\//.test(agent) && !/Chrome|Chromium|Edg\//.test(agent)) return { kind: "mac-safari" };
  return { kind: "unavailable" };
}

const state = new Store<InstallState>(installState());
const refresh = () => state.set(installState());

window.addEventListener("beforeinstallprompt", (event) => {
  // Keep the prompt for the button in Settings instead of the browser's own banner.
  event.preventDefault();
  prompt = event as InstallPrompt;
  refresh();
});
window.addEventListener("appinstalled", () => {
  prompt = null;
  state.set({ kind: "installed" });
});
window.matchMedia?.("(display-mode: standalone)").addEventListener?.("change", refresh);

export const useInstallState = () => useStore(state);

/** Shows the browser's install prompt. */
export async function install(): Promise<void> {
  const asked = prompt;
  if (!asked) return;
  await asked.prompt();
  await asked.userChoice.catch(() => {});
  // A prompt can be shown once.
  prompt = null;
  refresh();
}
