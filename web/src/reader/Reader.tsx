import { useEffect, useState } from "react";
import { ApiError } from "../api/client";
import type { Edition, ProgressRow, Work } from "../api/types";
import { takeHandover, type Handover } from "../align";
import { cachedWorks, findEdition } from "../library/data";
import { takeTarget } from "../notes";
import { getOffline } from "../offline";
import { goBack } from "../router";
import { getApi } from "../session";
import { useReadingSession } from "../stats";
import { getSync } from "../sync";
import { openEpub, type OpenBook } from "./epub/book";
import { EpubReader } from "./epub/EpubReader";
import { PdfReader } from "./pdf/PdfReader";
import { lookFor } from "./prefs";

type Loaded =
  | {
      kind: "epub";
      work: Work;
      edition: Edition;
      book: OpenBook;
      start: ProgressRow | undefined;
      /** Set when `start` came from the audiobook, or a search. */
      startAt: Handover | undefined;
      left: ProgressRow | undefined;
    }
  | { kind: "pdf"; work: Work; edition: Edition; start: ProgressRow | undefined; startAt: Handover | undefined; left: ProgressRow | undefined; data: ArrayBuffer | undefined };

/** Opens an EPUB or PDF edition at the place the user left it. */
export default function Reader({ editionId }: { editionId: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [fraction, setFraction] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    let book: OpenBook | null = null;
    (async () => {
      try {
        const api = getApi();
        const sync = getSync();
        // Ask for the newest positions first, but do not hold the book up
        // for a slow or absent server.
        const pulled = Promise.race([sync.sync(), new Promise((r) => setTimeout(r, 1500))]);
        // A book kept on this device opens from there, with or without the server.
        const offline = getOffline();
        await offline.ready;
        const kept = offline.get(editionId);
        const file = kept ? (await offline.bytes(editionId).catch(() => undefined))?.bytes : undefined;
        const edition = kept && file ? kept.edition : await api.edition(editionId);
        const work =
          findEdition(cachedWorks(), editionId)?.work ?? (kept && file ? kept.work : await api.work(edition.work_id));
        if (edition.kind === "audio") throw new Error("This is an audiobook. Open it from the library to listen.");
        if (edition.kind === "pdf") {
          await pulled;
          const from = takeHandover(editionId);
          const start = from ? handedOver(editionId, from) : startFor(editionId);
          if (abort.signal.aborted) return;
          lookFor(editionId);
          setLoaded({ kind: "pdf", work, edition, start, startAt: from ?? undefined, left: from?.found && getSync().get(editionId), data: file });
          return;
        }
        const bytes = file
          ? new Uint8Array(file)
          : await api.download(`/editions/${editionId}/file`, setFraction, abort.signal);
        await pulled;
        book = openEpub(bytes);
        if (abort.signal.aborted) return book.close();
        const from = takeHandover(editionId);
        const start = from ? handedOver(editionId, from) : startFor(editionId);
        lookFor(editionId);
        setLoaded({ kind: "epub", work, edition, book, start, startAt: from ?? undefined, left: from?.found && getSync().get(editionId) });
      } catch (problem) {
        if (abort.signal.aborted) return;
        setError(
          problem instanceof ApiError && problem.status === 404
            ? "This book is no longer in the library."
            : problem instanceof Error
              ? problem.message
              : "The book could not be opened.",
        );
      }
    })();
    return () => {
      abort.abort();
      book?.close();
      lookFor(null);
    };
  }, [editionId]);

  if (error) {
    return (
      <div className="centered">
        <div className="stack">
          <h2>This book could not be opened</h2>
          <p>{error}</p>
          <button className="button" onClick={goBack}>
            Back to the library
          </button>
        </div>
      </div>
    );
  }
  if (!loaded) {
    return (
      <div className="centered">
        <div className="stack">
          <div className="spinner" role="progressbar" aria-label="Opening the book" />
          {fraction !== null && fraction < 1 && <p>Downloading… {Math.round(fraction * 100)}%</p>}
        </div>
      </div>
    );
  }
  return (
    <>
      <ReadingClock editionId={editionId} />
      {loaded.kind === "epub" ? (
        <EpubReader
          work={loaded.work}
          edition={loaded.edition}
          book={loaded.book}
          start={loaded.start}
          startAt={loaded.startAt}
          cameFrom={loaded.left}
        />
      ) : (
        <PdfReader work={loaded.work} edition={loaded.edition} start={loaded.start} startAt={loaded.startAt} cameFrom={loaded.left} data={loaded.data} />
      )}
    </>
  );
}

/**
 * Where to open: at the highlight, note or bookmark picked on the
 * "Highlights and notes" screen, or else where the user left the book.
 */
function startFor(editionId: string): ProgressRow | undefined {
  const mark = takeTarget(editionId);
  if (!mark) return getSync().get(editionId);
  return { edition_id: editionId, locator: mark.locator, percent: 0, finished: false, updated_at: Date.now() };
}

/** Coming from the audiobook: where the listener was, as a place to open at. */
function handedOver(editionId: string, place: Handover): ProgressRow {
  return {
    edition_id: editionId,
    locator: place.href?.startsWith("page=")
      ? { href: "publication.pdf", type: "application/pdf", locations: { fragments: [place.href] } }
      : place.href ? { href: place.href, type: "application/xhtml+xml", locations: { progression: place.progression ?? 0 } } : {},
    percent: place.percent ?? 0,
    finished: false,
    updated_at: Date.now(),
  };
}

/** Counts the time the open book is being read, for the reading stats. */
function ReadingClock({ editionId }: { editionId: string }) {
  useReadingSession(editionId);
  return null;
}
