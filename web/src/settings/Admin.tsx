import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { LibraryProblem, ScanStatus, UserRow } from "../api/types";
import { getApi, useSession } from "../session";
import { navigate } from "../router";
import { showToast } from "../ui/toasts";
import { kindLabel } from "../library/data";

const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const failed = (title: string) => (error: unknown) => showToast({ title, detail: error instanceof Error ? error.message : undefined });

/** What a scan did, as a sentence: "3 added, 1 changed". */
export function summary(counts: Record<string, number> | null): string {
  if (!counts) return "";
  return Object.entries(counts)
    // How long it took is not something that was done.
    .filter(([what, count]) => typeof count === "number" && count > 0 && !/(^|_)(ms|duration|seconds)(_|$)/.test(what))
    .map(([what, count]) => `${count} ${what.replace(/_/g, " ")}`)
    .join(", ");
}

/** What is wrong with a book that cannot be used, as a sentence. */
export function problemWords(problem: Pick<LibraryProblem, "problem" | "locked">): string {
  if (problem.locked) return "Copy-protected (DRM) by the shop that sold it, so it cannot be opened here.";
  if (problem.problem === "damaged") return "Some of its parts cannot be played.";
  return "The file cannot be read. It may be damaged.";
}

/** The library's scan, for everyone to see and for administrators to start. */
export function LibraryCard() {
  const admin = useSession()!.user.is_admin;
  const [scan, setScan] = useState<ScanStatus | null>(null);
  const [problems, setProblems] = useState<LibraryProblem[]>([]);
  const load = useCallback(() => {
    void getApi()
      .scanStatus()
      .then(setScan, () => {});
    if (admin)
      void getApi()
        .problems()
        .then((found) => setProblems(found.problems), () => {});
  }, [admin]);
  useEffect(load, [load]);
  // While a scan runs, watch it finish.
  useEffect(() => {
    if (!scan?.running) return;
    const timer = window.setInterval(load, 2000);
    return () => window.clearInterval(timer);
  }, [scan?.running, load]);

  if (!scan) return null;
  const start = (force: boolean) =>
    getApi()
      .startScan(force)
      // The answer has no body; only a refusal matters.
      .catch((error) => (error instanceof SyntaxError ? undefined : failed("The scan did not start")(error)))
      .then(() => setScan((now) => now && { ...now, running: true }));
  const did = summary(scan.last_summary);
  return (
    <section className="card" aria-label="Library">
      <h3>Library</h3>
      <div className="row">
        <div className="label">
          {scan.running ? "Scanning the library…" : "Library scan"}
          <small>
            {scan.last_error
              ? `Last scan failed: ${scan.last_error}`
              : scan.last_finished_at
                ? `Last finished ${when(scan.last_finished_at)}${did ? `: ${did}` : ""}`
                : "Not scanned yet"}
          </small>
        </div>
        {admin && (
          <div className="row-buttons">
            <button className="button small" disabled={scan.running} onClick={() => void start(false)}>
              Scan now
            </button>
            <button
              className="button small"
              disabled={scan.running}
              title="Reads every file again, also those that have not changed"
              onClick={() => void start(true)}
            >
              Read everything again
            </button>
          </div>
        )}
      </div>
      {admin &&
        problems.map((problem) => (
          <div className="row" key={problem.edition_id}>
            <div className="label">
              {problem.title} <span className="tag">{kindLabel[problem.kind] ?? problem.kind}</span>
              <small>
                {problemWords(problem)} <span className="path">{problem.path}</span>
              </small>
            </div>
            <button className="button small" onClick={() => navigate({ name: "work", workId: problem.work_id })}>
              Open
            </button>
          </div>
        ))}
      {admin && problems.length === 0 && !scan.running && scan.last_finished_at && (
        <div className="row">
          <div className="label">
            No problems
            <small>Every book in the library can be opened.</small>
          </div>
        </div>
      )}
    </section>
  );
}

/** Administrators: who may sign in to this server. */
export function UsersCard() {
  const session = useSession()!;
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [problem, setProblem] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const load = useCallback(() => void getApi().users().then(setUsers, () => setUsers([])), []);
  useEffect(load, [load]);
  if (!session.user.is_admin) return null;

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setProblem("");
    if (password.length < 8) return setProblem("A password needs at least 8 characters.");
    try {
      await getApi().addUser(name.trim(), password, isAdmin);
      showToast({ title: "Account made", detail: `${name.trim()} can sign in now.` });
      setAdding(false);
      setName("");
      setPassword("");
      setIsAdmin(false);
      load();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "The account was not made.");
    }
  };

  return (
    <section className="card" aria-label="People">
      <h3>People</h3>
      {users === null ? (
        <div className="row">
          <div className="spinner" />
        </div>
      ) : (
        users.map((user) => (
          <div className="row" key={user.id}>
            <div className="label">
              {user.display_name || user.username}
              {user.id === session.user.id ? " (you)" : ""}
              <small>
                {user.username}
                {user.is_admin ? " · Administrator" : ""}
              </small>
            </div>
            {user.id !== session.user.id &&
              (removing === user.id ? (
                <div className="row-buttons">
                  <button className="button small" onClick={() => setRemoving(null)}>
                    Keep
                  </button>
                  <button
                    className="button small danger"
                    onClick={() =>
                      void getApi()
                        .removeUser(user.id)
                        .then(() => showToast({ title: "Account deleted", detail: user.username }), failed("The account was not deleted"))
                        .then(() => {
                          setRemoving(null);
                          load();
                        })
                    }
                  >
                    Delete {user.username} and their reading history
                  </button>
                </div>
              ) : (
                <button className="button small danger" aria-label={`Delete ${user.username}`} onClick={() => setRemoving(user.id)}>
                  Delete
                </button>
              ))}
          </div>
        ))
      )}
      <div className="row">
        {adding ? (
          <form className="user-form" onSubmit={(event) => void add(event)}>
            <label>
              <span>User name</span>
              <input type="text" autoComplete="off" autoCapitalize="none" value={name} onChange={(event) => setName(event.target.value)} required autoFocus />
            </label>
            <label>
              <span>Password, at least 8 characters</span>
              <input type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} required />
            </label>
            <label className="check">
              <input type="checkbox" checked={isAdmin} onChange={(event) => setIsAdmin(event.target.checked)} />
              <span>Administrator: may add and edit books and manage people</span>
            </label>
            <p className="edit-problem" role="alert">
              {problem}
            </p>
            <div className="row-buttons">
              <button type="button" className="button small" onClick={() => setAdding(false)}>
                Cancel
              </button>
              <button type="submit" className="button small primary">
                Make the account
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="label">
              Someone new
              <small>Each person gets their own places, highlights and lists.</small>
            </div>
            <button className="button small" onClick={() => setAdding(true)}>
              Add a person
            </button>
          </>
        )}
      </div>
    </section>
  );
}
