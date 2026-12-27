import { useCallback, useEffect, useMemo, useState } from "react";
import type { AlignmentJobs, Edition, PairSuggestion, Work } from "../api/types";
import { navigate } from "../router";
import { getApi, getSession } from "../session";
import { alignerOf, describeState, pairsOf, stateOf } from "../settings/alignment";
import { Store, useStore } from "../store";
import { showToast } from "../ui/toasts";
import { Cover } from "./Cover";
import { kindLabel, refreshLibrary, useLibrary } from "./data";
import { choicesFor, isEbook, linkable } from "./pairing";
import "./pairs.css";

const failed = (title: string) => (error: unknown) => showToast({ title, detail: error instanceof Error ? error.message : undefined });

/** What the server thinks belongs together, for administrators. */
const suggestions = new Store<PairSuggestion[]>([]);

function useSuggestions(): PairSuggestion[] {
  const library = useLibrary();
  const admin = getSession()?.user.is_admin ?? false;
  useEffect(() => {
    if (!admin || library.version === -1) return;
    let alive = true;
    getApi()
      .pairSuggestions()
      .then(
        (found) => alive && suggestions.set(found.suggestions),
        // Offline, or a server from before suggestions: nothing to ask about.
        () => alive && suggestions.set([]),
      );
    return () => {
      alive = false;
    };
  }, [admin, library.version]);
  return useStore(suggestions);
}

const isPdf = (pair: PairSuggestion) => pair.form === "pdf";

/** Make a book and its audiobook, or its PDF, one title. The book's own title and details stand. */
async function link(ebook: Work, audiobook: Work): Promise<boolean> {
  try {
    await getApi().mergeWorks(ebook.id, [audiobook.id]);
  } catch (error) {
    failed("They were not linked")(error);
    return false;
  }
  suggestions.set((list) => list.filter((each) => each.audiobook.id !== audiobook.id && each.ebook.id !== ebook.id));
  await refreshLibrary();
  showToast({
    title: "Linked",
    detail: audiobook.editions.some((edition) => edition.kind === "audio") ? `“${ebook.title}” now has its audiobook.` : "The two are one book now, at one place.",
  });
  return true;
}

async function refuse(suggestion: PairSuggestion) {
  try {
    await getApi().refusePair(suggestion.ebook.id, suggestion.audiobook.id);
  } catch (error) {
    return failed("That could not be saved")(error);
  }
  suggestions.set((list) => list.filter((each) => each !== suggestion));
}

/** On the library page: is this audiobook that book? One question at a time. */
export function PairPrompt() {
  const list = useSuggestions();
  const [later, setLater] = useState(false);
  const [busy, setBusy] = useState(false);
  const first = list[0];
  if (!first || later) return null;
  const { ebook, audiobook } = first;
  const act = (work: () => Promise<unknown>) => {
    setBusy(true);
    void work().finally(() => setBusy(false));
  };
  return (
    <section className="pair-prompt" aria-label={isPdf(first) ? "Link a book and its PDF" : "Link a book and its audiobook"}>
      <div className="pair-covers" aria-hidden="true">
        <Cover work={ebook} square={false} />
        <Cover work={audiobook} square={isPdf(first) ? false : undefined} />
      </div>
      <div className="pair-ask">
        <h2>Are these the same book?</h2>
        <p>
          <b>{ebook.title}</b>
          {ebook.authors.length > 0 && ` by ${ebook.authors.join(", ")}`} <span className="pair-and">and the {isPdf(first) ? "PDF" : "audiobook"}</span>{" "}
          <b>{audiobook.title}</b>
          {audiobook.authors.length > 0 && ` by ${audiobook.authors.join(", ")}`}
        </p>
        <small>
          {first.reason}.{list.length > 1 && ` ${list.length - 1} more to look at.`}
        </small>
        <div className="pair-buttons">
          <button className="button small primary" disabled={busy} onClick={() => act(() => link(ebook, audiobook))}>
            Yes, link them
          </button>
          <button className="button small" disabled={busy} onClick={() => act(() => refuse(first))}>
            No
          </button>
          <button className="button small" disabled={busy} onClick={() => setLater(true)}>
            Later
          </button>
        </div>
      </div>
    </section>
  );
}

/**
 * On a book's page, for administrators: link its audiobook (or the book to an
 * audiobook), see whether the two are lined up, and take them apart again.
 */
export function WorkPairing({ work }: { work: Work }) {
  const both = work.editions.some(isEbook) && work.editions.some((edition) => edition.kind === "audio");
  return (
    <>
      <SameBook work={work} />
      {both ? <Linked work={work} /> : <Unlinked work={work} />}
    </>
  );
}

/** An EPUB and a PDF that look like one book. */
function SameBook({ work }: { work: Work }) {
  const pairs = useStore(suggestions).filter((each) => isPdf(each) && (each.ebook.id === work.id || each.audiobook.id === work.id));
  const [busy, setBusy] = useState(false);
  if (pairs.length === 0) return null;
  const act = (what: () => Promise<unknown>) => {
    setBusy(true);
    void what().finally(() => setBusy(false));
  };
  return (
    <section className="pairing" aria-label="The same book">
      <h3>Is this the same book?</h3>
      <ul className="edit-rows">
        {pairs.map((pair) => {
          const other = pair.ebook.id === work.id ? pair.audiobook : pair.ebook;
          return (
            <li key={other.id}>
              <span>
                {other.title}
                <small>
                  {pair.ebook.id === work.id ? "PDF" : "EPUB"} · {pair.reason}.
                </small>
              </span>
              <span className="pair-buttons">
                <button className="button small" disabled={busy} aria-label={`Not the same book: ${other.title}`} onClick={() => act(() => refuse(pair))}>
                  No
                </button>
                <button
                  className="button small primary"
                  disabled={busy}
                  aria-label={`The same book as ${other.title}`}
                  onClick={() =>
                    act(async () => {
                      if (await link(pair.ebook, pair.audiobook)) navigate({ name: "work", workId: pair.ebook.id }, { replace: true });
                    })
                  }
                >
                  Same book
                </button>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Unlinked({ work }: { work: Work }) {
  const library = useLibrary();
  const list = useSuggestions();
  const wantsAudio = work.editions.some(isEbook);
  const [choosing, setChoosing] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const likely = list.filter((each) => !isPdf(each) && (wantsAudio ? each.ebook : each.audiobook).id === work.id);
  const others = useMemo(() => linkable(work, library.works), [work, library.works]);
  const shown = useMemo(() => (choosing ? choicesFor(work, others, query).slice(0, 8) : []), [choosing, others, query, work]);
  if (others.length === 0) return null;

  const join = (other: Work) => {
    setBusy(true);
    const [ebook, audiobook] = wantsAudio ? [work, other] : [other, work];
    void link(ebook, audiobook)
      .then((done) => done && navigate({ name: "work", workId: ebook.id }, { replace: true }))
      .finally(() => setBusy(false));
  };
  const form = wantsAudio ? "audiobook" : "book";
  const row = (other: Work, note: string, suggestion?: PairSuggestion) => (
    <li key={other.id}>
      <span>
        {other.title}
        <small>{note}</small>
      </span>
      <span className="pair-buttons">
        {suggestion && (
          <button className="button small" disabled={busy} aria-label={`Not the same book: ${other.title}`} onClick={() => void refuse(suggestion)}>
            No
          </button>
        )}
        <button className={`button small${suggestion ? " primary" : ""}`} disabled={busy} aria-label={`Link ${other.title}`} onClick={() => join(other)}>
          Link
        </button>
      </span>
    </li>
  );
  return (
    <section className="pairing" aria-label={wantsAudio ? "Its audiobook" : "Its book"}>
      <h3>{likely.length > 0 ? `Is this its ${form}?` : `Have the ${form} too?`}</h3>
      {likely.length > 0 && (
        <ul className="edit-rows">{likely.map((each) => row(wantsAudio ? each.audiobook : each.ebook, `${each.reason}.`, each))}</ul>
      )}
      {choosing ? (
        <>
          <label>
            <span className="visually-hidden">Find the {form}</span>
            <input type="search" autoFocus placeholder={`Find the ${form}`} value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
          <ul className="edit-rows">
            {shown.map((other) => row(other, [other.authors.join(", "), other.editions.map((edition) => kindLabel[edition.kind]).join(" and ")].filter(Boolean).join(" · ")))}
            {shown.length === 0 && <li className="edit-hint">Nothing by that name.</li>}
          </ul>
        </>
      ) : (
        <>
          <p className="edit-hint">Link the two and you can stop reading and carry on listening.</p>
          <button className="button small" onClick={() => setChoosing(true)}>
            {likely.length > 0 ? "Choose another" : `Link its ${form}`}
          </button>
        </>
      )}
    </section>
  );
}

function Linked({ work }: { work: Work }) {
  const [answer, setAnswer] = useState<AlignmentJobs | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const load = useCallback(() => {
    void getApi()
      .alignmentJobs()
      .then(
        (found) => {
          setAnswer(found);
          setNow(Date.now());
        },
        () => setAnswer((held) => held ?? { jobs: [] }),
      );
  }, []);
  useEffect(load, [load]);
  const states = pairsOf([work]).map((pair) => ({ pair, state: stateOf(pair, answer?.jobs ?? [], now) }));
  // The built-in aligner takes a newly linked pair up by itself, within half a minute.
  const active = states.some(({ state }) => state.kind === "waiting" || state.kind === "running" || (state.kind === "none" && !!answer?.aligner));
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(load, 5000);
    return () => {
      window.clearInterval(timer);
      void refreshLibrary();
    };
  }, [active, load]);
  if (answer === null) return null;
  const aligner = alignerOf(answer, now);

  const recordings = work.editions.filter((edition) => edition.kind === "audio");
  const unlink = async (audio: Edition) => {
    setBusy(true);
    try {
      await getApi().moveEdition(audio.id, null);
      await refreshLibrary();
      showToast({ title: "Unlinked", detail: "The audiobook is a title of its own again, and scans leave it that way." });
    } catch (error) {
      failed("They were not unlinked")(error);
    } finally {
      setBusy(false);
      setUnlinking(false);
    }
  };
  return (
    <section className="pairing" aria-label="Reading and listening">
      <h3>Reading and listening</h3>
      <ul className="edit-rows">
        {states.map(({ pair, state }) => (
          <li key={`${pair.ebook.id}:${pair.audio.id}`}>
            <span>
              {describeState(state, aligner)}
              {state.kind === "none" && !aligner.builtIn && aligner.seems !== "working" && (
                <small>The server's Docker image does this by itself, unless that was turned off.</small>
              )}
              {state.kind === "running" && !state.silent && (
                <progress className="align-progress" max={1} value={state.job.progress} aria-label="Lining up" />
              )}
            </span>
            {(state.kind === "none" || state.kind === "failed" || state.kind === "differs") && (
              <button
                className="button small"
                onClick={() =>
                  void getApi()
                    .queueAlignment({ ebook_edition_id: pair.ebook.id, audio_edition_id: pair.audio.id })
                    .then(load, failed("That could not be queued"))
                }
              >
                {state.kind === "failed" ? "Try again" : state.kind === "differs" ? "Check again" : "Line up"}
              </button>
            )}
          </li>
        ))}
      </ul>
      {unlinking ? (
        <div className="pair-buttons" role="group" aria-label="Unlink the audiobook?">
          {recordings.map((audio) => (
            <button key={audio.id} className="button small danger" autoFocus disabled={busy} onClick={() => void unlink(audio)}>
              Yes, unlink{recordings.length > 1 && audio.narrators.length > 0 ? ` (read by ${audio.narrators.join(", ")})` : ""}
            </button>
          ))}
          <button className="button small" disabled={busy} onClick={() => setUnlinking(false)}>
            Keep them together
          </button>
        </div>
      ) : (
        <button className="quiet-link" onClick={() => setUnlinking(true)}>
          Not the same book? Unlink
        </button>
      )}
    </section>
  );
}
