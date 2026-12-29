import { LibraryCard, UsersCard } from "./Admin";
import { AiCard } from "./Ai";
import { AlignCard } from "./Align";
import { ReadingCard } from "./Reading";
import { ConnectCard } from "./Connect";
import { useEffect, useState, type FormEvent } from "react";
import { ApiError } from "../api/client";
import type { Device } from "../api/types";
import { APPEARANCES, setAppearance, useAppearance } from "../appearance";
import { forgetNotes } from "../ai/data";
import { goBack } from "../router";
import { formatSize } from "../library/data";
import { closeOffline, getOffline, useKept } from "../offline";
import { cautions, checkKept, HTTPS_GUIDE, room, surroundings, usePersisted, type Room } from "../offline/space";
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
  const [allDevices, setAllDevices] = useState(false);

  const loadDevices = () =>
    getApi()
      .devices()
      .then(setDevices, () => setDevices([]));

  useEffect(() => {
    void loadDevices();
  }, []);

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
              <div className="label">
                Theme
                <small>&ldquo;From the book&rdquo; takes its colours from the cover of the book you are reading. The page itself has its own colour, under Reading.</small>
              </div>
              <div className="segmented" role="group" aria-label="Theme">
                {APPEARANCES.map(({ value, label }) => (
                  <button key={value} aria-pressed={appearance === value} onClick={() => setAppearance(value)}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <ReadingCard />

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
                  void forgetNotes();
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
              (allDevices ? devices : devices.slice(0, 5)).map((device) => (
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
            {devices && devices.length > 5 && (
              <div className="row">
                <div className="label">
                  {allDevices ? `${devices.length} devices` : `And ${devices.length - 5} more`}
                  <small>Every browser and app that signed in and has not signed out.</small>
                </div>
                <button className="button small" onClick={() => setAllDevices((shown) => !shown)}>
                  {allDevices ? "Show fewer" : "Show all"}
                </button>
              </div>
            )}
          </section>

          <ConnectCard />

          <LibraryCard />

          <AlignCard />

          <AiCard />

          <UsersCard />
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
    ios: window.isSecureContext
      ? "In Safari, tap Share, then Add to Home Screen."
      : "In Safari, tap Share, then Add to Home Screen. This address is plain HTTP, so it will open in Safari and need the server in reach; from an HTTPS address it opens in its own window and works offline.",
    "mac-safari": "In Safari, choose File, then Add to Dock.",
    insecure:
      "Browsers only install apps from an HTTPS address, and this one is plain HTTP. Open the reader through HTTPS to add it to your home screen and use it offline.",
  };
  return (
    <section className="card">
      <h3>Install</h3>
      <div className="row">
        <div className="label">
          Use Earmark like an app
          <small>
            {how[state.kind]}
            {!window.isSecureContext && (
              <>
                {" "}
                <a href={HTTPS_GUIDE}>
                  How to get an HTTPS address
                </a>
              </>
            )}
          </small>
        </div>
        {state.kind === "ready" && (
          <button className="button small" onClick={() => void install().catch(() => {})}>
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
  const persisted = usePersisted();
  const [space, setSpace] = useState<Room | null>(null);
  useEffect(() => {
    void checkKept();
    void room().then(setSpace);
  }, [bytes]);
  const warnings = cautions(surroundings(), persisted);
  return (
    <section className="card" aria-label="Downloads">
      <h3>Downloads</h3>
      <div className="row">
        <div className="label">
          {kept.length === 0
            ? "Nothing downloaded"
            : `${kept.length} ${kept.length === 1 ? "title" : "titles"} · ${formatSize(bytes)}`}
          <small>
            Download a book or audiobook from its page in the library to open it without a connection. Your place and
            highlights sync when you are back online.
            {space && space.allowed > 0 && ` The browser allows Earmark about ${formatSize(Math.max(0, space.allowed - space.used))} more on this device.`}
            {persisted === true && " It has agreed to keep downloads until you remove them."}
          </small>
        </div>
        {kept.length > 0 && (
          <button className="button small danger" onClick={() => void getOffline().removeAll().catch(() => showToast({ title: "It could not be removed", detail: "The browser's storage did not answer. Try again." }))}>
            Remove all
          </button>
        )}
      </div>
      {warnings.map((warning) => (
        <div className="row caution" key={warning.key} role="note">
          <div className="label">
            {warning.title}
            <small>
              {warning.detail}
              {warning.guide && (
                <>
                  {" "}
                  <a href={warning.guide.url}>
                    {warning.guide.label}
                  </a>
                </>
              )}
            </small>
          </div>
        </div>
      ))}
    </section>
  );
}
