import { useDialogFocus } from "../ui/dialog";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { alignmentFor, openBookAt, toBook, type Alignment } from "../align";
import { Cover, coverColour } from "../library/Cover";
import { formatClock, formatDuration } from "../library/data";
import { goBack, navigate } from "../router";
import { getApi } from "../session";
import { showToast } from "../ui/toasts";
import { getSync, useAnnotations } from "../sync";
import { deleteAnnotation } from "../reader/annotations";
import type { Annotation } from "../api/types";
import {
  BookIcon,
  BookmarkIcon,
  TrashIcon,
  ChevronDownIcon,
  ListIcon,
  MoonIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PreviousIcon,
  SkipIcon,
  SpeakerIcon,
} from "../ui/icons";
import {
  bookmarkHere,
  currentChapterIndex,
  loadAudiobook,
  nextChapter,
  pause,
  previousChapter,
  seek,
  setRate,
  setRewind,
  canSkipSilence,
  setSkipSilence,
  setSleepTimer,
  setVolume,
  skip,
  togglePlay,
  usePlayer,
  usePlayerPrefs,
} from "./player";

const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const SLEEP_MINUTES = [5, 15, 30, 45, 60];

export default function Player({ editionId }: { editionId: string }) {
  const player = usePlayer();
  const prefs = usePlayerPrefs();
  const [panel, setPanel] = useState<"chapters" | "speed" | "sleep" | null>(null);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  /** The map to this audiobook's text, when one has been made. */
  const [alignment, setAlignment] = useState<Alignment | null>(null);
  useEffect(() => {
    let alive = true;
    setAlignment(null);
    void alignmentFor(editionId).then((found) => alive && setAlignment(found));
    return () => {
      alive = false;
    };
  }, [editionId]);
  const readFromHere = () => {
    if (!alignment) return;
    const place = toBook(alignment.map, player.positionMs);
    if (!place) {
      showToast({ title: "No text for this part", detail: "This part of the audiobook is not in the book." });
      return;
    }
    pause();
    openBookAt(alignment.ebookEditionId, place.href, place.progression);
    navigate({ name: "read", editionId: alignment.ebookEditionId });
  };
  const [, tick] = useState(0);

  useEffect(() => {
    void loadAudiobook(editionId);
  }, [editionId]);

  // Keep the sleep timer's countdown fresh.
  useEffect(() => {
    if (player.sleep?.kind !== "time") return;
    const timer = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [player.sleep]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Escape closes a panel wherever the keyboard is in it.
      if (event.key === "Escape") return setPanel(null);
      if ((event.target as HTMLElement).closest("input, select, textarea")) return;
      if (event.key === " ") {
        // On a button, Space presses that button.
        if ((event.target as HTMLElement).closest("button, a, summary")) return;
        event.preventDefault();
        togglePlay();
      } else if (event.key === "ArrowLeft") skip(-prefs.back);
      else if (event.key === "ArrowRight") skip(prefs.forward);
      else if (event.key === "Escape") setPanel(null);
      else if (event.metaKey || event.ctrlKey || event.altKey) return;
      else if (event.key === "[") previousChapter();
      else if (event.key === "]") nextChapter();
      else if (event.key.toLowerCase() === "b") addBookmark();
      else if (event.key.toLowerCase() === "c") setPanel((shown) => (shown === "chapters" ? null : "chapters"));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prefs.back, prefs.forward]);

  if (player.status === "error") {
    return (
      <div className="centered">
        <div className="stack">
          <h2>This audiobook could not be opened</h2>
          <p>{player.error}</p>
          <button className="button" onClick={goBack}>
            Back to the library
          </button>
        </div>
      </div>
    );
  }
  if (player.status !== "ready" || !player.work || player.edition?.id !== editionId) {
    return (
      <div className="centered">
        <div className="spinner" role="progressbar" aria-label="Loading the audiobook" />
      </div>
    );
  }

  const { work, chapters, durationMs } = player;
  const positionMs = scrubMs ?? player.positionMs;
  const chapterIndex = currentChapterIndex({ ...player, positionMs });
  const chapter = chapters[chapterIndex];
  const chapterStart = chapter?.startMs ?? 0;
  const chapterEnd = chapter?.endMs ?? durationMs;
  const chapterLength = Math.max(1, chapterEnd - chapterStart);
  const inChapter = Math.min(chapterLength, Math.max(0, positionMs - chapterStart));
  const remaining = Math.max(0, durationMs - positionMs) / prefs.rate;
  const cover = getApi().coverUrl(work, false);
  const sleepLabel =
    player.sleep?.kind === "time"
      ? formatClock(Math.max(0, player.sleep.endsAt - Date.now()))
      : player.sleep?.kind === "chapter"
        ? "End of chapter"
        : null;

  return (
    <div className="player">
      {/* The screen takes its colour from the cover, or from the cloth of a drawn one. */}
      <div
        className="player-backdrop"
        style={cover ? { backgroundImage: `url("${cover}")` } : { background: coverColour(work) }}
      />
      <header className="player-top">
        <button className="icon-button glass" aria-label="Back to the library" onClick={goBack}>
          <ChevronDownIcon />
        </button>
        {alignment && (
          <button className="button small glass read-here" onClick={readFromHere}>
            <BookIcon />
            Read from here
          </button>
        )}
      </header>

      <main className="player-main">
        <div className={`player-art${player.playing ? " playing" : ""}`}>
          <Cover work={work} large />
        </div>

        <div className="player-panel glass">
          <div className="player-titles">
            <h1>{work.title}</h1>
            <p>{work.authors.join(", ")}</p>
          </div>

          <div className="scrubber">
            <p className="chapter-name" aria-live="polite">
              {chapter?.title ?? ""}
            </p>
            <input
              type="range"
              aria-label="Position in this chapter"
              min={0}
              max={chapterLength}
              step={1000}
              value={inChapter}
              style={{ "--fill": `${(inChapter / chapterLength) * 100}%` } as React.CSSProperties}
              onChange={(event) => setScrubMs(chapterStart + Number(event.target.value))}
              onPointerUp={commitScrub}
              onKeyUp={commitScrub}
              onBlur={commitScrub}
              aria-valuetext={`${formatClock(inChapter)} of ${formatClock(chapterLength)}`}
            />
            <div className="times">
              <span>{formatClock(inChapter)}</span>
              <span className="whole">
                {Math.round((positionMs / Math.max(1, durationMs)) * 100)}% · {formatDuration(remaining)} left
                {prefs.rate !== 1 ? ` at ${prefs.rate}×` : ""}
              </span>
              <span>-{formatClock(chapterLength - inChapter)}</span>
            </div>
          </div>

          <div className="transport">
            <button className="icon-button" aria-label="Previous chapter" onClick={previousChapter}>
              <PreviousIcon />
            </button>
            <button className="icon-button" aria-label={`Back ${prefs.back} seconds`} onClick={() => skip(-prefs.back)}>
              <SkipIcon seconds={prefs.back} back />
            </button>
            <button
              className="play-button"
              aria-label={player.playing ? "Pause" : "Play"}
              onClick={togglePlay}
              data-buffering={player.buffering && player.playing}
            >
              {player.playing ? <PauseIcon /> : <PlayIcon />}
            </button>
            <button
              className="icon-button"
              aria-label={`Forward ${prefs.forward} seconds`}
              onClick={() => skip(prefs.forward)}
            >
              <SkipIcon seconds={prefs.forward} />
            </button>
            <button
              className="icon-button"
              aria-label="Next chapter"
              onClick={nextChapter}
              disabled={chapterIndex >= chapters.length - 1}
            >
              <NextIcon />
            </button>
          </div>

          <div className="player-tools">
            <button
              className="button small"
              aria-expanded={panel === "speed"}
              onClick={() => setPanel(panel === "speed" ? null : "speed")}
            >
              {prefs.rate}× speed
            </button>
            <button
              className={`button small${player.sleep ? " primary" : ""}`}
              aria-expanded={panel === "sleep"}
              onClick={() => setPanel(panel === "sleep" ? null : "sleep")}
            >
              <MoonIcon width={17} height={17} />
              {sleepLabel ?? "Sleep"}
            </button>
            <button
              className="button small"
              aria-expanded={panel === "chapters"}
              onClick={() => setPanel(panel === "chapters" ? null : "chapters")}
            >
              <ListIcon width={17} height={17} />
              Chapters
            </button>
            <button className="button small" aria-label="Bookmark this moment" title="Bookmark this moment" onClick={addBookmark}>
              <BookmarkIcon width={17} height={17} />
            </button>
            <label className="volume">
              <SpeakerIcon width={18} height={18} />
              <span className="visually-hidden">Volume</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={prefs.volume}
                style={{ "--fill": `${prefs.volume * 100}%` } as React.CSSProperties}
                onChange={(event) => setVolume(Number(event.target.value))}
              />
            </label>
          </div>
        </div>
      </main>

      {panel === "speed" && (
        <Panel title="Playback speed" onClose={() => setPanel(null)}>
          <div className="choices">
            {RATES.map((rate) => (
              <button key={rate} className="choice" aria-pressed={prefs.rate === rate} onClick={() => setRate(rate)}>
                {rate}×
              </button>
            ))}
          </div>
          <label className="toggle-row">
            <input
              type="checkbox"
              checked={prefs.skipSilence ?? false}
              disabled={!canSkipSilence()}
              onChange={(event) => {
                if (!setSkipSilence(event.target.checked)) showToast({ title: "Silence cannot be skipped here", detail: "This browser does not let the page listen to this audiobook." });
              }}
            />
            <span>
              Skip silence
              <small>
                {canSkipSilence()
                  ? "Pauses in the reading are passed at speed. On some phones this stops playback when the screen locks."
                  : "Not available for an audiobook played from another address than this page's."}
              </small>
            </span>
          </label>
          <label className="toggle-row">
            <input type="checkbox" checked={prefs.rewind !== false} onChange={(event) => setRewind(event.target.checked)} />
            <span>
              Go back a little after a pause
              <small>Playing again after a minute or more starts 5 to 30 seconds earlier, so you do not lose the thread.</small>
            </span>
          </label>
        </Panel>
      )}
      {panel === "sleep" && (
        <Panel title="Sleep timer" onClose={() => setPanel(null)}>
          <div className="choices">
            <button className="choice" aria-pressed={player.sleep === null} onClick={() => choose(() => setSleepTimer(null))}>
              Off
            </button>
            {SLEEP_MINUTES.map((minutes) => (
              <button key={minutes} className="choice" onClick={() => choose(() => setSleepTimer(minutes))}>
                {minutes} min
              </button>
            ))}
            <button
              className="choice"
              aria-pressed={player.sleep?.kind === "chapter"}
              onClick={() => choose(() => setSleepTimer("chapter"))}
            >
              End of chapter
            </button>
          </div>
        </Panel>
      )}
      {panel === "chapters" && (
        <Panel title="Chapters" onClose={() => setPanel(null)}>
          <BookmarkList
            editionId={editionId}
            onPick={(positionMs) => {
              seek(positionMs);
              setPanel(null);
            }}
          />
          <ChapterList
            current={chapterIndex}
            onPick={(startMs) => {
              seek(startMs);
              setPanel(null);
            }}
          />
        </Panel>
      )}
    </div>
  );

  function commitScrub() {
    if (scrubMs === null) return;
    seek(scrubMs);
    setScrubMs(null);
  }

  function choose(action: () => void) {
    action();
    setPanel(null);
  }
}

function addBookmark() {
  const made = bookmarkHere();
  if (!made) return;
  showToast(
    {
      title: `Bookmarked at ${formatClock(made.positionMs)}`,
      detail: "Bookmarks are listed with the chapters, and with your highlights and notes.",
      dismissLabel: "OK",
      action: {
        label: "Undo",
        run: () => {
          const mark = getSync().annotations.get()[made.id];
          if (mark) deleteAnnotation(mark, true);
        },
      },
    },
    { key: "audio-bookmark", seconds: 6 },
  );
}

const audioPlace = (annotation: Annotation) => {
  const ms = (annotation.locator as { position_ms?: unknown }).position_ms;
  return typeof ms === "number" ? ms : null;
};

/** The moments bookmarked in this audiobook, above its chapters. Nothing when there are none. */
function BookmarkList({ editionId, onPick }: { editionId: string; onPick: (positionMs: number) => void }) {
  const marks = useAnnotations(editionId)
    .filter((annotation) => annotation.kind === "bookmark" && audioPlace(annotation) !== null)
    .sort((a, b) => audioPlace(a)! - audioPlace(b)!);
  if (marks.length === 0) return null;
  return (
    <>
      <h3 className="panel-heading">Bookmarks</h3>
      <ul className="chapter-list bookmark-list">
        {marks.map((mark) => {
          const at = formatClock(audioPlace(mark)!);
          const chapter = (mark.locator as { title?: unknown }).title;
          return (
            <li key={mark.id}>
              <button onClick={() => onPick(audioPlace(mark)!)}>
                <span>
                  <span className="visually-hidden">Bookmark in </span>
                  {typeof chapter === "string" ? chapter : "the audiobook"}
                </span>
                <small>{at}</small>
              </button>
              <button className="icon-button" aria-label={`Remove the bookmark at ${at}`} title="Remove bookmark" onClick={() => deleteAnnotation(mark)}>
                <TrashIcon width={18} height={18} />
              </button>
            </li>
          );
        })}
      </ul>
      <h3 className="panel-heading">Chapters</h3>
    </>
  );
}

function ChapterList({ current, onPick }: { current: number; onPick: (startMs: number) => void }) {
  const { chapters } = usePlayer();
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // In braces: scrollIntoView may return a promise, which must not be
    // mistaken for the effect's clean-up.
    active.current?.scrollIntoView({ block: "center" });
  }, []);
  return (
    <ol className="chapter-list">
      {chapters.map((chapter, index) => (
        <li key={index}>
          <button
            ref={index === current ? active : undefined}
            aria-current={index === current}
            onClick={() => onPick(chapter.startMs)}
          >
            <span>{chapter.title}</span>
            <small>{formatClock(chapter.endMs - chapter.startMs)}</small>
          </button>
        </li>
      ))}
    </ol>
  );
}

export function Panel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const box = useDialogFocus<HTMLDivElement>();
  return (
    <div className="scrim clear" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="sheet glass panel" role="dialog" ref={box} aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}
