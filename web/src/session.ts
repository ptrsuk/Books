import { Api } from "./api/client";
import type { User } from "./api/types";
import { persistentStore, useStore } from "./store";

export interface Session {
  serverUrl: string;
  token: string;
  deviceId: string;
  user: User;
}

interface Saved {
  session: Session | null;
  /** The last server address used, offered again after signing out. */
  lastServerUrl: string;
}

const saved = persistentStore<Saved>("books.session", { session: null, lastServerUrl: "" });

export const useSession = () => useStore(saved).session;
export const getSession = () => saved.get().session;
export const lastServerUrl = () => saved.get().lastServerUrl;

let api: Api | null = null;

/** The API client for the signed-in session. */
export function getApi(): Api {
  const session = getSession();
  if (!session) throw new Error("not signed in");
  if (!api || api.baseUrl !== session.serverUrl || api.token !== session.token) {
    api = new Api(session.serverUrl, session.token);
    // A revoked or expired token: forget it and show the sign-in page.
    api.onUnauthorized = () => forgetSession();
  }
  return api;
}

export function startSession(session: Session) {
  saved.set({ session, lastServerUrl: session.serverUrl });
}

export function forgetSession() {
  api = null;
  saved.set((previous) => ({ ...previous, session: null }));
}

export async function signOut() {
  const current = getSession();
  if (current) {
    try {
      await getApi().logout();
    } catch {
      // Offline or already revoked: forgetting the token is what matters here.
    }
  }
  forgetSession();
}

/** Prefix for per-account saved data, so two accounts never share a cache. */
export function accountKey(session: Session): string {
  return `${session.serverUrl}|${session.user.id}`;
}
