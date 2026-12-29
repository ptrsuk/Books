import { fetchNotes, useAi } from "../ai/data";
import { ReadAhead } from "../ai/ReadAhead";
import { openSeries } from "./series";
import { useDialogFocus } from "../ui/dialog";
import { lazy, Suspense, useEffect, useState } from "react";
import type { Edition, Work, WorkStats } from "../api/types";
import { getOffline, OfflineStore, useDownloading, useKept } from "../offline";
import { cautions, surroundings } from "../offline/space";
import { carryOn } from "../align/switching";
import { navigate } from "../router";
import { getApi, getSession } from "../session";
import { formatTime } from "../stats";
import { getSync, useAllProgress } from "../sync";
import { BookIcon, CheckIcon, CloseIcon, DownloadIcon, HeadphonesIcon } from "../ui/icons";
import { showToast } from "../ui/toasts";
import { Cover } from "./Cover";
import { formatDuration, formatSize, kindLabel, sharedProgress } from "./data";
import { WorkPairing } from "./Pairs";
import { WorkShelves } from "./Shelves";
import { WorkStanding } from "./Standing";

/**
 * Said once, after the first download on an address where it will not do
 * what the reader expects: Settings has the rest.
 */
function downloadedNote(editionId: string) {
  if (!getOffline().get(editionId)) return;
  const first = cautions(surroundings(), null)[0];
  if (!first || first.key === "may-clear") return;
  try {
    if (localStorage.getItem("books.download-note") === first.key) return;
    localStorage.setItem("books.download-note", first.key);
  } catch {
    // No storage: say it each time.
  }
  showToast(
    {
      title: first.title,
      detail: first.detail,
      ...(first.guide ? { action: { label: "Show me how", run: () => void (window.location.hash = first.guide!.url) } } : {}),
    },
    { key: "download-note", seconds: 25 },
  );
}

const EditDetails = lazy(() => import("./EditDetails").then((module) => ({ default: module.EditDetails })));

/** A full cast is named by its first two, so that a dozen names do not take over. */
export function someOf(names: string[]): string {
  return names.length <= 3 ? names.join(", ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} others`;
}

/** The server could not read the file at all. A damaged audiobook can still be tried. */
const unusable = (edition: Edition) => edition.problem === "unreadable";

function describe(edition: Edition): string {
  const parts: string[] = [];
  if (edition.kind === "audio") {
    if (edition.duration_ms) parts.push(formatDuration(edition.duration_ms));
    if (edition.narrators.length) parts.push(`Read by ${someOf(edition.narrators)}`);
  } else {
    parts.push(edition.kind.toUpperCase());
    parts.push(formatSize(edition.size));
  }
  if (edition.publisher) parts.push(edition.publisher);
  if (edition.published) parts.push(edition.published.slice(0, 4));
  return parts.join(" · ");
}

/** A work's details and its editions, shown over the library. */
export function WorkSheet({ work }: { work: Work }) {
  const progress = useAllProgress();
  const kept = useKept();
  const downloading = useDownloading();
  const sheet = useDialogFocus<HTMLDivElement>();
  const close = () => navigate({ name: "library" }, { replace: true });
  const admin = getSession()?.user.is_admin ?? false;
  const ai = useAi();
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, []);

  const order = { epub: 0, pdf: 1, audio: 2 } as const;
  const editions = [...work.editions].sort((a, b) => order[a.kind] - order[b.kind]);
  // The EPUB is the one to read, as its text fits any screen. Its PDF is the same book at the same place.
  const book =
    editions.find((edition) => edition.kind !== "audio" && !unusable(edition)) ?? editions.find((edition) => edition.kind !== "audio");
  const others = editions.filter((edition) => edition.kind !== "audio" && edition !== book);
  const [showOthers, setShowOthers] = useState(false);
  const listed = [...editions.filter((edition) => !others.includes(edition)), ...(showOthers ? others : [])];

  return (
    <div className="scrim" onClick={(event) => event.target === event.currentTarget && close()}>
      <div
        className="sheet glass"
        role="dialog"
        aria-modal="true"
        aria-label={work.title}
        tabIndex={-1}
        ref={sheet}
      >
        <button className="icon-button close" aria-label="Close" onClick={close}>
          <CloseIcon />
        </button>
        {editing ? (
          <Suspense fallback={<div className="spinner" role="progressbar" aria-label="Loading" />}>
            <EditDetails work={work} onDone={() => setEditing(false)} />
          </Suspense>
        ) : (
          <div className="work-body">
        <div className="work-head">
          <Cover work={work} large />
          <div>
            {work.series && (
              <p className="series">
                <button
                  title="Show this series"
                  onClick={() => {
                    openSeries.set(work.series);
                    close();
                  }}
                >
                  {work.series}
                </button>
                {work.series_index != null ? ` · Book ${work.series_index}` : ""}
              </p>
            )}
            <h2>{work.title}</h2>
            {work.authors.length > 0 && <p className="byline">{work.authors.join(", ")}</p>}
            <div className="editions">
              {listed.map((edition) => {
                const row = sharedProgress(work, edition, progress);
                const started = row && row.percent > 0 && !row.finished;
                const audio = edition.kind === "audio";
                return (
                  <div className="edition" key={edition.id}>
                    <div className="what">
                      <b>
                        {audio ? <HeadphonesIcon /> : <BookIcon />}
                        {kindLabel[edition.kind]}
                        {row?.finished ? " · Finished" : started ? ` · ${Math.round(row.percent * 100)}%` : ""}
                      </b>
                      <small title={edition.narrators.length > 3 ? `Read by ${edition.narrators.join(", ")}` : undefined}>{describe(edition)}</small>
                      {edition.problem && (
                        <small className="edition-problem">
                          {edition.locked
                            ? "Copy-protected (DRM), so it can only be opened in the app of the shop that sold it."
                            : unusable(edition)
                              ? "The server can't read this file. It may be damaged."
                              : "Part of this file is damaged. Some of it may not play."}
                        </small>
                      )}
                      {started && (
                        <span className="meter">
                          <i style={{ width: `${row.percent * 100}%` }} />
                        </span>
                      )}
                    </div>
                    {row && !row.finished && row.percent > 0.02 && (
                      <button
                        className="button small"
                        onClick={() => getSync().setProgress(row.edition_id, row.locator, row.percent, true)}
                      >
                        Mark finished
                      </button>
                    )}
                    {OfflineStore.supported &&
                      !unusable(edition) &&
                      (edition.id in downloading ? (
                        <button
                          className="button small keep"
                          aria-label={`Downloading, ${Math.round(downloading[edition.id]! * 100)}%. Cancel`}
                          title="Cancel the download"
                          onClick={() => getOffline().cancel(edition.id)}
                        >
                          {Math.round(downloading[edition.id]! * 100)}%
                        </button>
                      ) : edition.id in kept ? (
                        <button
                          className="icon-button keep"
                          aria-label="Downloaded. Remove from this device"
                          title="Downloaded. Remove from this device"
                          aria-pressed="true"
                          onClick={() => void getOffline().remove(edition.id).catch(() => showToast({ title: "It could not be removed", detail: "The browser's storage did not answer. Try again." }))}
                        >
                          <CheckIcon />
                        </button>
                      ) : (
                        <button
                          className="icon-button keep"
                          aria-label={`Download to this device, ${formatSize(edition.size)}`}
                          title="Download to this device"
                          onClick={() =>
                            void getOffline()
                              .download(work, edition.id)
                              .then(() => {
                                downloadedNote(edition.id);
                                // Who is who comes along, for reading without a connection.
                                if (ai.on) void fetchNotes(edition.id).catch(() => {});
                              })
                              .catch((error) =>
                                showToast({
                                  title: "The download did not finish",
                                  detail: error instanceof Error ? error.message : undefined,
                                }),
                              )
                          }
                        >
                          <DownloadIcon />
                        </button>
                      ))}
                    {!unusable(edition) && (
                      <button className="button small primary" onClick={() => void carryOn(work, edition)}>
                        {audio ? (started ? "Resume" : "Listen") : started ? "Continue" : "Read"}
                      </button>
                    )}
                  </div>
                );
              })}
              {others.length > 0 && (
                <button className="other-versions" aria-expanded={showOthers} onClick={() => setShowOthers((shown) => !shown)}>
                  <span>
                    <b>{showOthers ? "Hide other versions" : "Other versions"}</b>
                    <small>{[...new Set(others.map((edition) => edition.kind.toUpperCase()))].join(", ")}, at the same place in the book</small>
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
        <WorkStanding work={work} />
        {work.description && <p className="description">{stripTags(work.description)}</p>}
        <TimeSpent workId={work.id} />
        {ai.on && ai.allowed && book && <ReadAhead key={book.id} editionId={book.id} ai={ai} />}
        <WorkShelves work={work} />
        {admin && <WorkPairing key={work.id} work={work} />}
        {admin && (
          <button className="button small edit-open" onClick={() => setEditing(true)}>
            Edit details
          </button>
        )}
          </div>
        )}
      </div>
    </div>
  );
}

/** How long the user has spent on this book, once they have spent any. */
function TimeSpent({ workId }: { workId: string }) {
  const [stats, setStats] = useState<WorkStats | null>(null);
  useEffect(() => {
    let alive = true;
    setStats(null);
    getApi()
      .workStats(workId)
      .then(
        (found) => alive && setStats(found),
        () => {},
      );
    return () => {
      alive = false;
    };
  }, [workId]);
  if (!stats || stats.read_ms + stats.listen_ms < 60_000) return null;
  const parts = [
    stats.read_ms >= 60_000 && `read for ${formatTime(stats.read_ms)}`,
    stats.listen_ms >= 60_000 && `listened for ${formatTime(stats.listen_ms)}`,
  ].filter(Boolean);
  return <p className="time-spent">You have {parts.join(" and ")}.</p>;
}

/** Book descriptions often arrive as HTML; show their text only. */
function stripTags(html: string): string {
  if (!/<[a-z][^>]*>/i.test(html)) return html;
  const doc = new DOMParser().parseFromString(
    html.replace(/<\/(p|div|li|h\d)>/gi, "$&\n\n").replace(/<br\s*\/?>/gi, "\n"),
    "text/html",
  );
  return (doc.body.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}
