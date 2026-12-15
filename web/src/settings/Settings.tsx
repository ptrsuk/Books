import { useEffect, useState, type FormEvent } from "react";
import { ApiError } from "../api/client";
import type { Device, ScanStatus } from "../api/types";
import { setAppearance, useAppearance, type Appearance } from "../appearance";
import { goBack } from "../router";
import { formatSize } from "../library/data";
import { closeOffline, getOffline, useKept } from "../offline";
import { getApi, signOut, useSession } from "../session";
import { install, useInstallState } from "./install";
import { BackIcon } from "../ui/icons";
import { showToast } from "../ui/toasts";

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function Settings() {
  const session = useSession()!;
  const appearance = useAppearance();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [scan, setScan] = useState<ScanStatus | null>(null);

  const loadDevices = () =>
    getApi()
      .devices()
      .then(setDevices, () => setDevices([]));
  const loadScan = () =>
    getApi()
      .scanStatus()
      .then(setScan, () => {});

  useEffect(() => {
    void loadDevices();
    void loadScan();
  }, []);

  // While a scan runs, watch it finish.
  useEffect(() => {
    if (!scan?.running) return;
    const timer = window.setInterval(loadScan, 2000);
    return () => window.clearInterval(timer);
  }, [scan?.running]);

  return (
    <>
      <header className="topbar glass" style={{ paddingLeft: 8 }}>
        <button className="icon-button" aria-label="Back to the library" onClick={goBack}>
          <BackIcon />
        </button>
        <h1>Settings</h1>
      </header>
      <main className="page">
        <div className="settings">
          <section className="card">
            <h3>Appearance</h3>
            <div className="row">
              <div className="label">Theme</div>
              <div className="segmented" role="group" aria-label="Theme">
                {(["auto", "light", "dark"] as Appearance[]).map((value) => (
                  <button key={value} aria-pressed={appearance === value} onClick={() => setAppearance(value)}>
                    {value === "auto" ? "Automatic" : value === "light" ? "Light" : "Dark"}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section className="card">
            <h3>Account</h3>
            <div className="row">
              <div className="label">
                {session.user.display_name || session.user.username}
                <small>
                  {session.user.username}
                  {session.user.is_admin ? " · Administrator" : ""}
                </small>
              </div>
              <button
                className="button small danger"
                onClick={() => {
                  // Books kept here belong to this account: they go with it.
                  void getOffline()
                    .removeAll()
                    .catch(() => {})
                    .then(() => {
                      closeOffline();
                      return signOut();
                    });
                }}
              >
                Sign out
              </button>
            </div>
            <div className="row">
              <div className="label">
                Server
                <small>{session.serverUrl}</small>
              </div>
            </div>
            <div className="row">
              <PasswordForm />
            </div>
          </section>

          <InstallCard />

          <Downloads />

          <section className="card">
            <h3>Signed-in devices</h3>
            {devices === null ? (
              <div className="row">
                <div className="spinner" />
              </div>
            ) : (
              devices.map((device) => (
                <div className="row" key={device.id}>
                  <div className="label">
                    {device.name || "Unnamed device"}
                    {device.current ? " (this browser)" : ""}
                    <small>Last used {when(device.last_seen_at)}</small>
                  </div>
                  {!device.current && (
                    <button
                      className="button small danger"
                      onClick={async () => {
                        await getApi().removeDevice(device.id).catch(() => {});
                        void loadDevices();
                      }}
                    >
                      Sign out
                    </button>
                  )}
                </div>
              ))
            )}
          </section>

          {scan && (
            <section className="card">
              <h3>Library</h3>
              <div className="row">
                <div className="label">
                  {scan.running ? "Scanning the library…" : "Library scan"}
                  <small>
                    {scan.last_error
                      ? `Last scan failed: ${scan.last_error}`
                      : scan.last_finished_at
                        ? `Last finished ${when(scan.last_finished_at)}`
                        : "Not scanned yet"}
                  </small>
                </div>
                {session.user.is_admin && (
                  <button
                    className="button small"
                    disabled={scan.running}
                    onClick={async () => {
                      await getApi().startScan().catch(() => {});
                      setScan({ ...scan, running: true });
                    }}
                  >
                    Scan now
                  </button>
                )}
              </div>
            </section>
          )}
        </div>
      </main>
    </>
  );
}

function PasswordForm() {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open) {
    return (
      <>
        <div className="label">Password</div>
        <button className="button small" onClick={() => setOpen(true)}>
          Change
        </button>
      </>
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await getApi().changePassword(current, next);
      setOpen(false);
      setCurrent("");
      setNext("");
      showToast({ title: "Password changed", detail: "Your other devices were signed out." });
    } catch (problem) {
      setError(
        problem instanceof ApiError && problem.code === "bad_credentials"
          ? "The current password is not right."
          : problem instanceof Error
            ? problem.message
            : "The password could not be changed.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <label className="field">
        <span>Current password</span>
        <input
          className="input"
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          required
        />
      </label>
      <label className="field">
        <span>New password</span>
        <input
          className="input"
          type="password"
          autoComplete="new-password"
          minLength={8}
          value={next}
          onChange={(e) => setNext(e.target.value)}
          required
        />
      </label>
      {error && <div className="notice" role="alert">{error}</div>}
      <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
        <button type="button" className="button small" onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button className="button small primary" disabled={busy}>
          Change password
        </button>
      </div>
    </form>
  );
}

/** What is kept on this device for reading with no connection. */
/** How to put the reader on the home screen or in the dock, where the browser can. */
function InstallCard() {
  const state = useInstallState();
  if (state.kind === "installed" || state.kind === "unavailable") return null;
  const how: Record<typeof state.kind, string> = {
    ready: "Opens in its own window, from your home screen, dock or start menu.",
    ios: "In Safari, tap Share, then Add to Home Screen.",
    "mac-safari": "In Safari, choose File, then Add to Dock.",
    insecure:
      "Browsers only install apps from an HTTPS address. Open the reader through one (see the server's install guide) to add it to your home screen.",
  };
  return (
    <section className="card">
      <h3>Install</h3>
      <div className="row">
        <div className="label">
          Use Books like an app
          <small>{how[state.kind]}</small>
        </div>
        {state.kind === "ready" && (
          <button className="button small" onClick={() => void install()}>
            Install
          </button>
        )}
      </div>
    </section>
  );
}

function Downloads() {
  const kept = Object.values(useKept());
  const bytes = kept.reduce((sum, each) => sum + each.bytes, 0);
  return (
    <section className="card">
      <h3>Downloads</h3>
      <div className="row">
        <div className="label">
          {kept.length === 0
            ? "Nothing downloaded"
            : `${kept.length} ${kept.length === 1 ? "title" : "titles"} · ${formatSize(bytes)}`}
          <small>
            Download a book or audiobook from its page in the library to open it without a connection. Your place and
            highlights sync when you are back online.
          </small>
        </div>
        {kept.length > 0 && (
          <button className="button small danger" onClick={() => void getOffline().removeAll()}>
            Remove all
          </button>
        )}
      </div>
    </section>
  );
}
