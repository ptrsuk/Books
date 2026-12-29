import { useEffect, useState } from "react";
import type { ScanStatus } from "../api/types";
import { getApi } from "../session";
import { navigate } from "../router";
import { showToast } from "../ui/toasts";
import { refreshLibrary } from "./data";

/**
 * A library with nothing in it: says where books come from, and for an
 * administrator offers the two ways to bring them in.
 */
export function EmptyLibrary({ admin, onAdd }: { admin: boolean; onAdd: () => void }) {
  const [scan, setScan] = useState<ScanStatus | null>(null);
  useEffect(() => {
    let alive = true;
    const look = () =>
      getApi()
        .scanStatus()
        .then((status) => {
          if (!alive) return;
          setScan((before) => {
            // A scan that has just ended may have found books.
            if (before?.running && !status.running) void refreshLibrary();
            return status;
          });
        })
        .catch(() => {});
    void look();
    const timer = window.setInterval(look, 3000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  if (!admin) {
    return (
      <div className="empty first-run">
        <h2>No books here yet</h2>
        <p>
          The library on this server is empty. Books are added by the person who runs it; once they are, they appear here by
          themselves.
        </p>
      </div>
    );
  }
  const rescan = () =>
    getApi()
      .startScan(false)
      .catch((error) => (error instanceof SyntaxError ? undefined : showToast({ title: "The scan did not start", detail: error instanceof Error ? error.message : undefined })))
      .then(() => setScan((now) => now && { ...now, running: true }));
  return (
    <div className="empty first-run">
      <h2>No books yet</h2>
      <p>There are two ways to fill it, and you can use both.</p>
      <ol>
        <li>
          <b>Add books from here.</b> Choose ebook, PDF, comic or audiobook files (or a whole folder) from this device and they are
          copied to the server.
        </li>
        <li>
          <b>Put files in the server's library folder.</b> One folder per book works best, for example{" "}
          <code>Author/Title/Title.epub</code>, with an audiobook of the same book beside it. The server looks through the folder
          when it starts and when you ask it to.
        </li>
      </ol>
      <div className="first-run-buttons">
        <button className="button primary" onClick={onAdd}>
          Add books
        </button>
        <button className="button" disabled={scan?.running} onClick={() => void rescan()}>
          {scan?.running ? "Looking through the folder…" : "Look in the library folder"}
        </button>
        <button className="button" onClick={() => navigate({ name: "settings" })}>
          Settings
        </button>
      </div>
      {scan?.last_error && <p role="status">The last look through the folder failed: {scan.last_error}</p>}
      {scan && !scan.running && scan.last_finished_at && !scan.last_error && (
        <p role="status">The folder was looked through and no books were found in it.</p>
      )}
    </div>
  );
}

const welcomedKey = (account: string) => `books.welcomed.${account}`;

/** Whether this account has been welcomed in this browser. */
export function welcomed(account: string): boolean {
  try {
    return localStorage.getItem(welcomedKey(account)) !== null;
  } catch {
    return true;
  }
}

/** A few lines for someone who has not opened anything yet. Shown until dismissed, or until they start a book. */
export function Welcome({ name, account, onDone }: { name: string; account: string; onDone: () => void }) {
  const done = () => {
    try {
      localStorage.setItem(welcomedKey(account), "1");
    } catch {
      // Private browsing: it will be shown again next time.
    }
    onDone();
  };
  return (
    <section className="welcome" aria-label="Welcome">
      <h2>Welcome, {name}</h2>
      <ul>
        <li>Pick any title to read or listen. A book with both lets you switch between them.</li>
        <li>Your place, highlights and notes are saved to this server and follow you to every device you sign in on.</li>
        <li>To read with no connection, open a book's page and keep a copy on this device.</li>
      </ul>
      <button className="button small" onClick={done}>
        Got it
      </button>
    </section>
  );
}
