import { useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";
import { getApi, getSession } from "../session";
import { CloseIcon } from "../ui/icons";
import { useDialogFocus } from "../ui/dialog";
import { ACCEPT, planUploads, type Picked } from "./import";
import { refreshLibrary } from "./data";

type Line = { name: string; path: string; size: number; sent: number; state: "waiting" | "sending" | "done" | "there" | "failed"; why?: string };

const megabytes = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(0.1, bytes / 1e6).toFixed(1)} MB`);

/** Every file in what was dropped, folders walked through. */
export async function droppedFiles(transfer: DataTransfer): Promise<Picked<File>[]> {
  type Entry = { isFile: boolean; isDirectory: boolean; fullPath: string; file(ok: (file: File) => void, no: (error: unknown) => void): void; createReader(): { readEntries(ok: (entries: Entry[]) => void, no: (error: unknown) => void): void } };
  const entries: Entry[] = [];
  for (const item of transfer.items) {
    const entry = (item as unknown as { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry?.();
    if (entry) entries.push(entry as Entry);
  }
  if (entries.length === 0) return [...transfer.files].map((file) => ({ file, name: file.name }));
  const found: Picked<File>[] = [];
  const walk = async (entry: Entry): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((ok, no) => entry.file(ok, no));
      found.push({ file, name: file.name, relativePath: entry.fullPath.replace(/^\//, "") });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        // A folder is read in batches until an empty one comes back.
        const batch = await new Promise<Entry[]>((ok, no) => reader.readEntries(ok, no));
        if (batch.length === 0) break;
        for (const child of batch) await walk(child);
      }
    }
  };
  for (const entry of entries) await walk(entry);
  return found;
}

/** Adds books to the server's library from this device. */
export function ImportSheet({ first, onClose }: { first: Picked<File>[]; onClose: () => void }) {
  const box = useDialogFocus<HTMLDivElement>();
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [picked, setPicked] = useState<Picked<File>[]>(first);
  const [audiobook, setAudiobook] = useState("");
  const [lines, setLines] = useState<Line[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const stop = useRef<AbortController | null>(null);
  const admin = getSession()?.user.is_admin ?? false;

  useEffect(() => {
    let alive = true;
    getApi()
      .info()
      .then((info) => alive && setAllowed(info.uploads === true))
      .catch(() => alive && setAllowed(false));
    return () => {
      alive = false;
      stop.current?.abort();
    };
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const plan = planUploads(picked, audiobook);
  const add = (more: Picked<File>[]) => {
    setLines(null);
    setPicked((now) => [...now, ...more]);
  };

  const send = async () => {
    const todo: Line[] = plan.uploads.map((each) => ({ name: each.name, path: each.path, size: each.file.size, sent: 0, state: "waiting" }));
    setLines(todo);
    setBusy(true);
    const control = new AbortController();
    stop.current = control;
    const change = (index: number, patch: Partial<Line>) =>
      setLines((now) => now && now.map((line, at) => (at === index ? { ...line, ...patch } : line)));
    for (const [index, each] of plan.uploads.entries()) {
      if (control.signal.aborted) break;
      change(index, { state: "sending" });
      try {
        await getApi().upload(each.path, each.file, (sent) => change(index, { sent }), control.signal);
        change(index, { state: "done", sent: each.file.size });
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          change(index, { state: "failed", why: "Stopped" });
          break;
        }
        if (error instanceof ApiError && error.status === 409) change(index, { state: "there" });
        else change(index, { state: "failed", why: error instanceof Error ? error.message : "It could not be sent." });
      }
    }
    setBusy(false);
    setPicked([]);
    // The server reads new files a moment after they land.
    window.setTimeout(() => void refreshLibrary(), 4000);
    window.setTimeout(() => void refreshLibrary(), 15000);
  };

  const done = lines?.filter((line) => line.state === "done").length ?? 0;
  let body;
  if (!admin) {
    body = <p className="import-note">Only an administrator of this server can add books. Ask whoever runs it, or put the files in its library folder.</p>;
  } else if (allowed === null) {
    body = <p className="import-note">Checking the server…</p>;
  } else if (!allowed) {
    body = (
      <div className="import-note">
        <p>
          <strong>This server does not accept uploads yet.</strong>
        </p>
        <p>
          Whoever runs it can turn them on by setting <code>UPLOADS_ENABLED=true</code> for the server and starting it again. Until
          then, books are added by copying them into the server's library folder.
        </p>
      </div>
    );
  } else {
    body = (
      <>
        <div
          className="import-drop"
          data-over={over}
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setOver(false);
            void droppedFiles(event.dataTransfer).then(add);
          }}
        >
          <p>Drop EPUB, PDF or audiobook files here, or a whole folder.</p>
          <div className="import-pick">
            <label className="button">
              Choose files
              <input
                className="visually-hidden"
                type="file"
                multiple
                accept={ACCEPT}
                disabled={busy}
                onChange={(event) => {
                  add([...(event.target.files ?? [])].map((file) => ({ file, name: file.name })));
                  event.target.value = "";
                }}
              />
            </label>
            <label className="button import-folder">
              Choose a folder
              <input
                className="visually-hidden"
                type="file"
                multiple
                disabled={busy}
                // Not yet in React's types; every current browser has it.
                {...({ webkitdirectory: "" } as object)}
                onChange={(event) => {
                  add([...(event.target.files ?? [])].map((file) => ({ file, name: file.name, relativePath: file.webkitRelativePath || undefined })));
                  event.target.value = "";
                }}
              />
            </label>
          </div>
        </div>

        {!lines && plan.looseAudio > 1 && (
          <label className="import-name">
            <span>These {plan.looseAudio} audio files are the parts of one audiobook called</span>
            <input
              type="text"
              value={audiobook}
              placeholder={plan.suggested}
              onChange={(event) => setAudiobook(event.target.value)}
            />
          </label>
        )}

        {!lines && plan.uploads.length > 0 && (
          <ul className="import-list" aria-label="Files to add">
            {plan.uploads.map((each) => (
              <li key={each.path}>
                <span>{each.path}</span>
                <small>{megabytes(each.file.size)}</small>
              </li>
            ))}
          </ul>
        )}
        {!lines && plan.skipped.length > 0 && (
          <p className="import-note">
            Left out, as the library does not take {plan.skipped.length === 1 ? "this kind of file" : "these kinds of file"}:{" "}
            {plan.skipped.slice(0, 6).join(", ")}
            {plan.skipped.length > 6 ? ` and ${plan.skipped.length - 6} more` : ""}.
          </p>
        )}

        {lines && (
          <ul className="import-list" aria-label="Progress">
            {lines.map((line) => (
              <li key={line.path} data-state={line.state}>
                <span>{line.path}</span>
                <small>
                  {line.state === "waiting" && "Waiting"}
                  {line.state === "sending" && `${Math.round((line.sent / Math.max(1, line.size)) * 100)}%`}
                  {line.state === "done" && "Added"}
                  {line.state === "there" && "Already in the library"}
                  {line.state === "failed" && (line.why ?? "Failed")}
                </small>
                {line.state === "sending" && (
                  <span className="meter" aria-hidden="true">
                    <i style={{ width: `${(line.sent / Math.max(1, line.size)) * 100}%` }} />
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="import-note" role="status">
          {lines && !busy
            ? done > 0
              ? `${done} ${done === 1 ? "file" : "files"} added. ${done === 1 ? "It appears" : "They appear"} in the library once the server has read ${done === 1 ? "it" : "them"}, usually within a minute.`
              : "Nothing new was added."
            : ""}
        </p>

        <div className="import-actions">
          {busy ? (
            <button className="button" onClick={() => stop.current?.abort()}>
              Stop
            </button>
          ) : lines ? (
            <button className="button primary" onClick={onClose}>
              Done
            </button>
          ) : (
            <button className="button primary" disabled={plan.uploads.length === 0} onClick={() => void send()}>
              {plan.uploads.length > 0 ? `Add ${plan.uploads.length} ${plan.uploads.length === 1 ? "file" : "files"}` : "Add to the library"}
            </button>
          )}
        </div>
      </>
    );
  }

  return (
    <div className="scrim" onClick={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <div className="sheet glass import-sheet" role="dialog" aria-modal="true" aria-label="Add books" ref={box}>
        <button className="icon-button close" aria-label="Close" disabled={busy} onClick={onClose}>
          <CloseIcon />
        </button>
        <h2>Add books</h2>
        {body}
      </div>
    </div>
  );
}
