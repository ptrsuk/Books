import { useEffect, useRef, useState, type FormEvent } from "react";
import { Api, ApiError, NetworkError, normalizeServerUrl, ownServerUrl } from "../api/client";
import type { ServerInfo } from "../api/types";
import { lastServerUrl, startSession } from "../session";
import { startOidc, takeOidcReturn } from "./oidc";

type Found = { url: string; info: ServerInfo };

/** Asks a URL whether an Earmark server lives there. */
async function probe(url: string, signal?: AbortSignal): Promise<Found> {
  // Ten seconds is plenty for a server that is there; a wrong address on a home network just hangs.
  const info = await new Api(url).request<ServerInfo>("GET", "/info", undefined, { signal, timeoutMs: 10_000 });
  if (info.name !== "books-server") throw new Error("not an Earmark server");
  return { url, info };
}

function explain(error: unknown, url: string): string {
  if (error instanceof ApiError) {
    if (error.code === "bad_credentials") return "That user name and password do not match.";
    if (error.code === "too_many_requests") return "Too many attempts. Wait a few minutes and try again.";
    return error.message;
  }
  if (error instanceof NetworkError) {
    if (error.timedOut) {
      return "Nothing answered at that address in time. Check the address and port, that the server is running, and that this device is on the same network as it (or on your VPN).";
    }
    if (window.location.protocol === "https:" && url.startsWith("http://")) {
      return "This page is on HTTPS, so the browser will not let it talk to a server on plain HTTP. Use the server's HTTPS address, or open the reader from the server itself.";
    }
    if (new URL(url).origin !== window.location.origin) {
      return "No answer from that address. Check it, and if the reader is hosted somewhere other than the server, add this site to the server's CORS_ORIGINS setting.";
    }
    return "No answer from the server. Check the address and that the server is running.";
  }
  return "No Earmark server answered at that address.";
}

export function SignIn() {
  const [found, setFound] = useState<Found | null>(null);
  const [looking, setLooking] = useState(true);
  const [address, setAddress] = useState(lastServerUrl());
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const userField = useRef<HTMLInputElement>(null);

  // First try the server that served this page, then the last one used.
  useEffect(() => {
    const abort = new AbortController();
    (async () => {
      // Back from single sign-on: finish it before anything else.
      const back = takeOidcReturn();
      if (back.kind === "code") {
        try {
          const result = await new Api(back.serverUrl).oidcToken(back.code, back.verifier);
          startSession({ serverUrl: back.serverUrl, token: result.token, deviceId: result.device_id, user: result.user });
          return;
        } catch (problem) {
          if (abort.signal.aborted) return;
          setError(explain(problem, back.serverUrl));
        }
      } else if (back.kind === "error") {
        setError(back.message);
      }
      for (const url of [lastServerUrl(), ownServerUrl()].filter(Boolean)) {
        try {
          const result = await probe(url, abort.signal);
          setFound(result);
          void tryProxySignIn(result);
          break;
        } catch {
          // Try the next candidate.
        }
      }
      if (!abort.signal.aborted) setLooking(false);
    })();
    return () => abort.abort();
  }, []);

  useEffect(() => {
    if (found) userField.current?.focus();
  }, [found]);

  /** A proxy in front of the server may already know who this is. */
  async function tryProxySignIn(target: Found) {
    if (!target.info.auth.trusted_header || target.info.needs_setup) return;
    try {
      const result = await new Api(target.url).login({});
      startSession({ serverUrl: target.url, token: result.token, deviceId: result.device_id, user: result.user });
    } catch {
      // The proxy did not vouch for anyone: ask for a password as usual.
    }
  }

  async function connect(event: FormEvent) {
    event.preventDefault();
    const url = normalizeServerUrl(address);
    if (!url) {
      setError("Enter the server's address, such as http://nas.local:8080.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await probe(url);
      setFound(result);
      void tryProxySignIn(result);
    } catch (problem) {
      setError(explain(problem, url));
    } finally {
      setBusy(false);
    }
  }

  async function signIn(event: FormEvent) {
    event.preventDefault();
    if (!found) return;
    setBusy(true);
    setError(null);
    const api = new Api(found.url);
    try {
      if (found.info.needs_setup) await api.setup(username.trim(), password);
      const result = await api.login({ username: username.trim(), password });
      startSession({ serverUrl: found.url, token: result.token, deviceId: result.device_id, user: result.user });
    } catch (problem) {
      setError(explain(problem, found.url));
    } finally {
      setBusy(false);
    }
  }

  async function singleSignOn() {
    if (!found) return;
    setBusy(true);
    setError(null);
    try {
      await startOidc(found.url);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Single sign-on could not start.");
      setBusy(false);
    }
  }

  const setup = found?.info.needs_setup ?? false;
  const provider = setup ? null : (found?.info.auth.oidc ?? null);

  return (
    <main className="signin">
      <div className="signin-card glass">
        <header>
          <img src="./icon.svg" alt="" />
          <h1>Earmark</h1>
          <p>
            {looking
              ? "Looking for your server…"
              : !found
                ? "Connect to your Earmark server."
                : setup
                  ? "Welcome. Create the administrator account to get started."
                  : "Sign in to your library."}
          </p>
        </header>

        {looking ? (
          <div style={{ display: "grid", placeItems: "center", padding: 12 }}>
            <div className="spinner" role="progressbar" aria-label="Looking for your server" />
          </div>
        ) : !found ? (
          <form onSubmit={connect}>
            <label className="field">
              <span>Server address</span>
              <input
                className="input"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="http://nas.local:8080"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                inputMode="url"
                autoFocus
              />
            </label>
            {error && <div className="notice" role="alert">{error}</div>}
            <button className="button primary" disabled={busy}>
              {busy ? "Connecting…" : "Continue"}
            </button>
          </form>
        ) : (
          <form onSubmit={signIn}>
            <div className="signin-server">
              <span>
                Server <b>{found.url.replace(/^https?:\/\//, "")}</b>
              </span>
              <button
                type="button"
                className="button small"
                onClick={() => {
                  setAddress(found.url);
                  setFound(null);
                  setError(null);
                }}
              >
                Change
              </button>
            </div>
            <label className="field">
              <span>User name</span>
              <input
                ref={userField}
                className="input"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                required
              />
            </label>
            <label className="field">
              <span>Password</span>
              <input
                className="input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={setup ? "new-password" : "current-password"}
                minLength={setup ? 8 : undefined}
                required
              />
            </label>
            {setup && <p className="hint">At least 8 characters. This account manages the server.</p>}
            {error && <div className="notice" role="alert">{error}</div>}
            <button className="button primary" disabled={busy}>
              {busy ? "Signing in…" : setup ? "Create account" : "Sign in"}
            </button>
            {provider && (
              <>
                <p className="or" aria-hidden="true">
                  or
                </p>
                <button type="button" className="button" disabled={busy} onClick={() => void singleSignOn()}>
                  Sign in with {provider.name}
                </button>
              </>
            )}
          </form>
        )}
      </div>
    </main>
  );
}
