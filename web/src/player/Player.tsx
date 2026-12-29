import type { Here } from "../ai/Companion";
import { useCompanion } from "../ai/useCompanion";
import { useDialogFocus } from "../ui/dialog";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { audioPlace as audioFor, pdfPage, showMissed, switchToReading, usePair, type Pair } from "../align/switching";
import { Cover, coverColour } from "../library/Cover";
import { formatClock, formatDuration } from "../library/data";
import { goBack } from "../router";
import { getApi } from "../session";
import { showToast } from "../ui/toasts";
import { getSync, useAnnotations } from "../sync";
import { deleteAnnotation, quoteOf } from "../reader/annotations";
import { BookmarkName } from "../reader/Chrome";
import { ModeSwitch } from "../reader/ModeSwitch";
import type { Annotation } from "../api/types";
import {
  BookmarkIcon,
  TrashIcon,
  ChevronDownIcon,
  CloseIcon,
  ListIcon,
  MoonIcon,
  NextIcon,
  PeopleIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PreviousIcon,
  RewindTextIcon,
  SkipIcon,
  SpeakerIcon,
} from "../ui/icons";
import {
  bookmarkHere,
  currentChapterIndex,
  loadAudiobook,
  nextChapter,
  previousChapter,
  seek,
  setRate,
  setRewind,
  canSkipSilence,
  setSkipSilence,
  setVoiceBoost,
  setSleepTimer,
  setVolume,
  skip,
  togglePlay,
  usePlayer,
  usePlayerPrefs,
  wakeUp,
} from "./playback";
import { waysBack } from "./slept";

/** The bars where the place in the chapter is shown. They are for the eye: not the sound itself. */
const BARS = Array.from({ length: 47 }, (_, i) => Math.round(18 + Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.53)) * 80));

const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const SLEEP_MINUTES = [5, 15, 30, 45, 60];
const MISSED_MINUTES = [1, 2, 5, 10, 20];

export default function Player({ editionId }: { editionId: string }) {
  const player = usePlayer();
  const prefs = usePlayerPrefs();
  const [panel, setPanel] = useState<"chapters" | "speed" | "sleep" | "missed" | null>(null);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  /** The book this audiobook is of, when the library has it. */
  const here = player.status === "ready" && player.edition?.id === editionId;
  const pair = usePair(here ? player.work : null, here ? player.edition : null);
  const readKey = useRef(() => {});
  readKey.current = () => pair && switchToReading(pair, player.positionMs);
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
      else if (event.key.toLowerCase() === "r") readKey.current();
      else if (event.key.toLowerCase() === "c") setPanel((shown) => (shown === "chapters" ? null : "chapters"));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prefs.back, prefs.forward]);

  // Who is who and what happened, as far as has been heard. Asked of the text, so only when that is lined up.
  const heardMs = Math.floor(player.positionMs / 1000) * 1000;
  const heardFrom = here ? (player.chapters[currentChapterIndex(player)]?.startMs ?? 0) : 0;
  const heard = useMemo(
    (): Here | null => (here && pair?.exact ? { page: { audio_ms: heardMs }, end: { audio_ms: heardMs }, chapter: { audio_ms: heardFrom } } : null),
    [here, pair?.exact, heardMs, heardFrom],
  );
  const companion = useCompanion({
    work: here ? player.work : null,
    editionId,
    here: heard,
    label: (spot) => (spot.audioMs === undefined ? null : formatClock(spot.audioMs)),
    onGo: (spot) => spot.audioMs !== undefined && seek(spot.audioMs),
  });

  if (player.status === "error") {
    return (
      <div className="centered">
        <div className="stack">
          <h2>This audiobook can't be played right now</h2>
          <p>{player.error}</p>
          <button className="button primary" onClick={() => void loadAudiobook(editionId, true)}>
            Try again
          </button>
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
        {pair && <ModeSwitch mode="listen" onSwitch={() => readKey.current()} />}
        {/* As wide as the button on the other side, so the switch sits in the middle. */}
        <span className="player-top-end" />
      </header>

      <main className="player-main">
        <div className={`player-art${player.playing ? " playing" : ""}`}>
          <Cover work={work} large />
        </div>

        <div className="player-panel glass">
          <div className="player-titles">
            <h1 data-long={(chapter?.title ?? work.title).length > 30} aria-live="polite">
              {chapter?.title ?? work.title}
            </h1>
            <p>{chapter?.title ? work.title : work.authors.join(", ")}</p>
          </div>

          <div className="scrubber">
            <div className="bars" aria-hidden="true">
              {BARS.map((height, i) => (
                <i key={i} className={(i + 0.5) / BARS.length <= inChapter / chapterLength ? "past" : undefined} style={{ height: `${height}%` }} />
              ))}
            </div>
            <input
              type="range"
              aria-label="Position in this chapter"
              min={0}
              max={chapterLength}
              step={1000}
              value={inChapter}
              onChange={(event) => setScrubMs(chapterStart + Number(event.target.value))}
              onPointerUp={commitScrub}
              onKeyUp={commitScrub}
              onBlur={commitScrub}
              aria-valuetext={`${formatClock(inChapter)} of ${formatClock(chapterLength)}`}
            />
            <div className="times">
              <span>{formatClock(inChapter)}</span>
              {/* Said, not shown: two figures are enough to look at. */}
              <span className="whole visually-hidden">
                {Math.round((positionMs / Math.max(1, durationMs)) * 100)}% · {formatDuration(remaining)} left
                {prefs.rate !== 1 ? ` at ${prefs.rate}×` : ""}
              </span>
              <span>{formatClock(chapterLength - inChapter)} left</span>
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

          {player.slept && (
            <div className="slept" role="region" aria-label="After the sleep timer">
              <p>
                <MoonIcon /> Did you fall asleep? Go back to:
                <button className="icon-button" aria-label="Stay here" onClick={() => wakeUp(null)}>
                  <CloseIcon width={18} height={18} />
                </button>
              </p>
              <div className="choices">
                {waysBack(player.slept).map((way) => (
                  <button key={way.positionMs} className="choice" onClick={() => wakeUp(way.positionMs)}>
                    {way.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="player-tools">
            <button
              className="tool"
              aria-expanded={panel === "speed"}
              onClick={() => setPanel(panel === "speed" ? null : "speed")}
            >
              <b>{prefs.rate}×</b>
              <span>speed</span>
            </button>
            <button
              className={`tool${player.sleep ? " on" : ""}`}
              aria-expanded={panel === "sleep"}
              onClick={() => setPanel(panel === "sleep" ? null : "sleep")}
            >
              <MoonIcon />
              <span>{sleepLabel ?? "Sleep"}</span>
            </button>
            <button
              className="tool"
              aria-expanded={panel === "chapters"}
              onClick={() => setPanel(panel === "chapters" ? null : "chapters")}
            >
              <ListIcon />
              <span>Chapters</span>
            </button>
            <button className="tool" aria-label="Bookmark this moment" title="Bookmark this moment" onClick={addBookmark}>
              <BookmarkIcon />
              <span>Bookmark</span>
            </button>
            {pair?.exact && (
              <button className="tool" aria-expanded={panel === "missed"} onClick={() => setPanel(panel === "missed" ? null : "missed")}>
                <RewindTextIcon />
                <span>Missed it?</span>
              </button>
            )}
            {companion.available && (
              <button className="tool" aria-label="People, story and questions" onClick={() => companion.open()}>
                <PeopleIcon />
                <span>People</span>
              </button>
            )}
          </div>
          <div className="player-volume">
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

      {companion.layer}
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
            <input
              type="checkbox"
              checked={prefs.voiceBoost ?? false}
              disabled={!canSkipSilence()}
              onChange={(event) => {
                if (!setVoiceBoost(event.target.checked)) showToast({ title: "The voice cannot be boosted here", detail: "This browser does not let the page change the sound of this audiobook." });
              }}
            />
            <span>
              Voice boost
              <small>Lifts a quiet narrator and evens out loud and soft, without distortion.</small>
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
      {panel === "missed" && pair && (
        <Panel title="What did I miss?" onClose={() => setPanel(null)}>
          <p className="panel-hint">Opens the book with everything said in the last few minutes marked. Listening waits where it is.</p>
          <div className="choices">
            {MISSED_MINUTES.map((minutes) => (
              <button key={minutes} className="choice" onClick={() => showMissed(pair, player.positionMs, minutes)}>
                {minutes} min
              </button>
            ))}
          </div>
        </Panel>
      )}
      {panel === "chapters" && (
        <Panel title="Chapters" onClose={() => setPanel(null)}>
          <BookmarkList
            editionId={editionId}
            pair={pair}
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

/**
 * The moments bookmarked in this audiobook, and the pages bookmarked in its
 * book, above its chapters. Nothing when there are none.
 */
function BookmarkList({ editionId, pair, onPick }: { editionId: string; pair: Pair | null; onPick: (positionMs: number) => void }) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const own = useAnnotations(editionId).flatMap((mark) => {
    const ms = mark.kind === "bookmark" ? audioPlace(mark) : null;
    return ms === null ? [] : [{ mark, ms, own: true }];
  });
  const inBook = useAnnotations(pair?.exact ? pair.bookId : "").flatMap((mark) => {
    if (mark.kind !== "bookmark" || !pair) return [];
    const page = pdfPage(mark.locator);
    const at = (page ? { href: page } : mark.locator) as { href?: string; locations?: { textOffset?: number; progression?: number } };
    const href = at.href?.split("#")[0] ?? "";
    const chars = pair.exact?.map.resources.find((each) => each.href === href)?.chars;
    const offset = at.locations?.textOffset;
    const progression = typeof offset === "number" && chars ? offset / chars : (at.locations?.progression ?? 0);
    const ms = audioFor(pair, { href, progression, percent: 0 });
    return ms === null ? [] : [{ mark, ms, own: false }];
  });
  const marks = [...own, ...inBook].sort((a, b) => a.ms - b.ms);
  if (marks.length === 0) return null;
  return (
    <>
      <h3 className="panel-heading">Bookmarks</h3>
      <ul className="chapter-list bookmark-list">
        {marks.map(({ mark, ms, own }) => {
          const at = formatClock(ms);
          const chapter = (mark.locator as { title?: unknown }).title;
          if (renaming === mark.id) {
            return (
              <li key={mark.id}>
                <BookmarkName annotation={mark} onDone={() => setRenaming(null)} />
              </li>
            );
          }
          return (
            <li key={mark.id}>
              <button onClick={() => onPick(ms)}>
                <span>
                  <span className="visually-hidden">Bookmark in </span>
                  {mark.text || (typeof chapter === "string" ? chapter : "the audiobook")}
                  {!own && <em>{quoteOf(mark) || "In the book"}</em>}
                </span>
                <small>{at}</small>
              </button>
              {own && (
                <>
                  <button className="icon-button" aria-label={`Name the bookmark at ${at}`} title="Name this bookmark" onClick={() => setRenaming(mark.id)}>
                    <PencilIcon width={18} height={18} />
                  </button>
                  <button className="icon-button" aria-label={`Remove the bookmark at ${at}`} title="Remove bookmark" onClick={() => deleteAnnotation(mark)}>
                    <TrashIcon width={18} height={18} />
                  </button>
                </>
              )}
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
