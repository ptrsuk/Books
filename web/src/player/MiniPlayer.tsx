import { Cover } from "../library/Cover";
import { navigate } from "../router";
import { CloseIcon, PauseIcon, PlayIcon, SkipIcon } from "../ui/icons";
import { currentChapterIndex, skip, stopPlayer, togglePlay, usePlayer, usePlayerPrefs } from "./playback";

/** The audiobook in progress, floating over the library. */
export function MiniPlayer() {
  const player = usePlayer();
  const prefs = usePlayerPrefs();
  if (player.status !== "ready" || !player.work || !player.edition) return null;
  const chapter = player.chapters[currentChapterIndex(player)];
  const fraction = player.durationMs ? player.positionMs / player.durationMs : 0;

  return (
    <div className="mini-player glass" role="region" aria-label="Now playing">
      <button
        className="mini-open"
        onClick={() => navigate({ name: "listen", editionId: player.edition!.id })}
        aria-label={`Open the player for ${player.work.title}`}
      >
        <Cover work={player.work} square />
        <span className="mini-text">
          <b>{player.work.title}</b>
          <small>{chapter?.title ?? player.work.authors.join(", ")}</small>
        </span>
      </button>
      <button className="icon-button" aria-label={`Back ${prefs.back} seconds`} onClick={() => skip(-prefs.back)}>
        <SkipIcon seconds={prefs.back} back width={26} height={26} />
      </button>
      <button className="icon-button" aria-label={player.playing ? "Pause" : "Play"} onClick={togglePlay}>
        {player.playing ? <PauseIcon width={26} height={26} /> : <PlayIcon width={26} height={26} />}
      </button>
      <button className="icon-button mini-close" aria-label="Stop and close the player" onClick={stopPlayer}>
        <CloseIcon width={18} height={18} />
      </button>
      <span className="mini-meter">
        <i style={{ width: `${fraction * 100}%` }} />
      </span>
    </div>
  );
}
