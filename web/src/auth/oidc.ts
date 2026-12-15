import { Api } from "../api/client";

// Single sign-on (docs/api.md, "Single sign-on"): the browser goes to the
// server, on to the identity provider, and comes back to this page with a
// one-time code that is swapped for a device token.

const KEY = "books.oidc";

interface Pending {
  state: string;
  serverUrl: string;
  /** Only when the reader is hosted away from the server (PKCE). */
  verifier?: string;
}

function random(bytes: number): string {
  // Not crypto.randomUUID: that is missing on plain HTTP.
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function base64url(bytes: ArrayBuffer): string {
  let text = "";
  for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Where the browser should come back to, and whether that is a page of the server itself. */
export function returnTo(serverUrl: string, page: Location | URL = window.location): { value: string; own: boolean } {
  const own = new URL(serverUrl).origin === page.origin;
  return { value: own ? page.pathname : page.origin + page.pathname, own };
}

/** Leaves this page for the sign-in. Rejects only if it cannot start. */
export async function startOidc(serverUrl: string): Promise<void> {
  const pending: Pending = { state: random(16), serverUrl };
  const target = returnTo(serverUrl);
  const query = new URLSearchParams({ return_to: target.value, state: pending.state });
  if (!target.own) {
    // A reader hosted elsewhere must prove it is the one that started this.
    if (!crypto.subtle) {
      throw new Error("Single sign-on from this address needs HTTPS. Open the reader from the server itself, or over HTTPS.");
    }
    pending.verifier = random(32);
    query.set("code_challenge", base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pending.verifier))));
  }
  sessionStorage.setItem(KEY, JSON.stringify(pending));
  window.location.assign(`${new Api(serverUrl).url("/auth/oidc/start")}?${query}`);
}

export type OidcReturn =
  | { kind: "none" }
  | { kind: "error"; message: string }
  | { kind: "code"; serverUrl: string; code: string; verifier?: string };

/**
 * Reads what the sign-in came back with, once: the answer is taken out of the
 * address bar and the saved state is forgotten.
 */
export function takeOidcReturn(): OidcReturn {
  const query = new URLSearchParams(window.location.search);
  const state = query.get("state");
  const code = query.get("code");
  const error = query.get("error");
  if (!state || (!code && !error)) return { kind: "none" };
  const description = query.get("error_description");

  let pending: Pending | null = null;
  try {
    pending = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Pending | null;
  } catch {
    pending = null;
  }
  sessionStorage.removeItem(KEY);
  for (const name of ["code", "state", "error", "error_description"]) query.delete(name);
  const rest = query.toString();
  window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : "") + window.location.hash);

  if (!pending || pending.state !== state) {
    return { kind: "error", message: "That sign-in was not started from this browser tab. Try again." };
  }
  if (error || !code) return { kind: "error", message: description || "The sign-in did not work. Try again." };
  return { kind: "code", serverUrl: pending.serverUrl, code, verifier: pending.verifier };
}
