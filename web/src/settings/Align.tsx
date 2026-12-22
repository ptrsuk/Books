import { useCallback, useEffect, useMemo, useState } from "react";
import type { AlignmentJob } from "../api/types";
import { getApi, useSession } from "../session";
import { refreshLibrary, useLibrary } from "../library/data";
import { showToast } from "../ui/toasts";
import { alignerSeems, describeState, pairsOf, stateOf, type Pair } from "./alignment";

const failed = (title: string) => (error: unknown) => showToast({ title, detail: error instanceof Error ? error.message : undefined });

/**
 * Administrators: which books have an audiobook, whether the two are lined up
 * for switching between reading and listening, and the work of lining them up.
 */
export function AlignCard() {
  const admin = useSession()!.user.is_admin;
  const library = useLibrary();
  const [jobs, setJobs] = useState<AlignmentJob[] | null>(null);
  const [seen, setSeen] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const load = useCallback(() => {
    if (!admin) return;
    void getApi()
      .alignmentJobs()
      .then(
        (found) => {
          setJobs(found.jobs);
          setSeen(found.aligner_seen_at ?? null);
          setNow(Date.now());
        },
        // A server from before alignment jobs: the card says nothing can be queued.
        () => setJobs((held) => held ?? []),
      );
  }, [admin]);
  useEffect(load, [load]);

  const pairs = useMemo(() => pairsOf(library.works), [library.works]);
  const busy = (jobs ?? []).some((job) => job.status === "queued" || job.status === "running");
  // While there is work, watch it; a finished map shows in the library's list.
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(load, 5000);
    return () => {
      window.clearInterval(timer);
      void refreshLibrary();
    };
  }, [busy, load]);

  if (!admin || jobs === null) return null;
  const states = pairs.map((pair) => ({ pair, state: stateOf(pair, jobs, now) }));
  const undone = states.filter(({ state }) => state.kind === "none" || state.kind === "failed").length;
  const aligner = alignerSeems(jobs, now, seen);

  const queue = (pair: Pair) =>
    getApi()
      .queueAlignment({ ebook_edition_id: pair.ebook.id, audio_edition_id: pair.audio.id })
      .then(load, failed("That could not be queued"));
  const queueAll = () =>
    getApi()
      .queueAlignment({ missing: true })
      .then((made) => {
        if (made.jobs.length === 0) showToast({ title: "Nothing to line up", detail: "Every pair is ready or already waiting." });
        load();
      }, failed("That could not be queued"));
  const cancel = (job: AlignmentJob) => getApi().removeAlignmentJob(job.id).then(load, failed("That could not be cancelled"));

  return (
    <section className="card" aria-label="Read and listen">
      <h3>Read and listen</h3>
      <div className="row">
        <div className="label">
          {pairs.length === 0
            ? "No book here has both an EPUB and an audiobook"
            : `${pairs.length} ${pairs.length === 1 ? "book has" : "books have"} an audiobook, ${states.filter(({ state }) => state.kind === "ready").length} lined up`}
          <small>
            {pairs.length === 0
              ? "When a title has both, the two can be lined up so that you can stop reading and carry on listening from the same sentence. If a book and its audiobook show as two titles, link them from the book's page."
              : "Lining up is done once per book by the aligner, a separate program beside the server. It finds new pairs by itself and takes about a tenth of the audiobook's length."}
          </small>
        </div>
        {undone > 0 && (
          <div className="row-buttons">
            <button className="button small" onClick={() => void queueAll()}>
              Line up all that are not
            </button>
          </div>
        )}
      </div>
      {aligner === "missing" && (
        <div className="row" role="status">
          <div className="label">
            The aligner does not seem to be running
            <small>
              Work has been waiting for more than a minute and nothing has asked for it. The aligner is optional and is started
              separately: with Docker Compose, fill in an administrator's name and password under <code>aligner</code> and run{" "}
              <code>docker compose --profile align up -d</code>; on Unraid, add the books-aligner container. The first start
              downloads a speech model of about 200 MB before any work begins. Queued work waits until then.
            </small>
          </div>
        </div>
      )}
      {states.map(({ pair, state }) => (
        <div className="row" key={`${pair.ebook.id}:${pair.audio.id}`}>
          <div className="label">
            {pair.work.title}
            <small>{describeState(state)}</small>
            {state.kind === "running" && !state.silent && (
              <progress className="align-progress" max={1} value={state.job.progress} aria-label={`Lining up ${pair.work.title}`} />
            )}
          </div>
          <div className="row-buttons">
            {(state.kind === "none" || state.kind === "failed") && (
              <button className="button small" aria-label={`${state.kind === "failed" ? "Try again" : "Line up"}: ${pair.work.title}`} onClick={() => void queue(pair)}>
                {state.kind === "failed" ? "Try again" : "Line up"}
              </button>
            )}
            {(state.kind === "waiting" || state.kind === "running") && (
              <button className="button small" aria-label={`Cancel: ${pair.work.title}`} onClick={() => void cancel(state.job)}>
                Cancel
              </button>
            )}
          </div>
        </div>
      ))}
    </section>
  );
}
