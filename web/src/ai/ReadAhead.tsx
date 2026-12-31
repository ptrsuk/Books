import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../api/client";
import { getApi, getSession } from "../session";
import { showToast } from "../ui/toasts";
import { messageOf } from "./data";
import type { AiAbout, AiBookAbout } from "./types";
import { amount, charged, estimateLine } from "./usage";
import "./ai.css";

/** Has the server read a book ahead, for who is who and the story so far; and how far it is. */
export function ReadAhead({ editionId, ai, onChange }: { editionId: string; ai: AiAbout; onChange?: () => void }) {
  const [found, setFound] = useState<AiBookAbout | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    () =>
      getApi()
        .aiBook(editionId)
        .then(
          (about) => {
            setFound(about);
            setProblem(null);
          },
          (error) => setProblem(error instanceof ApiError ? error.message : null),
        ),
    [editionId],
  );
  useEffect(() => void load(), [load]);
  const book = found?.book ?? null;
  const working = book?.state === "queued" || book?.state === "running";
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(() => void load(), 5000);
    return () => {
      window.clearInterval(timer);
      onChange?.();
    };
  }, [working, load]);

  if (!found) return problem ? <p className="drawer-empty">{problem.replace(/^./, (first) => first.toUpperCase())}.</p> : null;

  const prepare = () => {
    setBusy(true);
    getApi()
      .prepareBook(editionId)
      .then(
        (about) => {
          setFound(about);
          onChange?.();
        },
        (error) => showToast({ title: "That could not be started", detail: messageOf(error) }),
      )
      .finally(() => setBusy(false));
  };
  const forget = () => {
    if (!window.confirm(working ? "Stop, and forget what was found so far?" : "Forget the people and the story of this book?")) return;
    getApi()
      .forgetBook(editionId)
      .then(
        () => {
          void load();
          onChange?.();
        },
        (error) => showToast({ title: "That could not be removed", detail: messageOf(error) }),
      );
  };

  return (
    <section className="read-ahead" aria-label="People and story">
      {!book && (
        <>
          <p>
            <b>People and story</b>
            <small>
              {ai.model} can read this book ahead and note who is who and what happens. You only ever see what you have read up to.
              {found.estimate ? ` ${estimateLine(ai.plan, found.estimate)}` : ""} The book's text is sent to {ai.host}.
            </small>
          </p>
          <button className="button small primary" disabled={busy} onClick={prepare}>
            Prepare
          </button>
        </>
      )}
      {book && working && (
        <>
          <p role="status">
            <b>Reading ahead</b>
            <small>
              {book.problem
                ? `Waiting: ${book.problem}. It goes on by itself.`
                : book.state === "queued" && book.done === 0
                  ? "Waiting for its turn."
                  : `${book.done} of ${book.total} parts. What is found already shows, as far as you have read.`}
            </small>
            <progress className="align-progress" max={Math.max(1, book.total)} value={book.done} aria-label="Reading ahead" />
          </p>
          <button className="button small" onClick={forget}>
            Stop
          </button>
        </>
      )}
      {book?.state === "failed" && (
        <>
          <p role="status">
            <b>Reading ahead stopped</b>
            <small>{book.problem ?? "Something went wrong."}</small>
          </p>
          <button className="button small primary" disabled={busy} onClick={prepare}>
            Try again
          </button>
        </>
      )}
      {book?.state === "done" && (
        <>
          <p>
            <b>People and story</b>
            <small>Ready. In the book, use the people button, or select a name and choose “Who's this?”.
              {book.requests ? ` It took ${amount({ requests: book.requests, tokens_in: book.tokens_in ?? 0, tokens_out: book.tokens_out ?? 0 })} · ${charged(book.plan, book.cost)}.` : ""}
            </small>
          </p>
          {getSession()?.user.is_admin && (
            <button className="button small" onClick={forget}>
              Remove
            </button>
          )}
        </>
      )}
    </section>
  );
}
