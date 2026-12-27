import { useEffect, useRef, useState } from "react";
import { sentenceAt, wordAt, type Sentence } from "../align";
import type { Pair } from "../align/switching";
import { formatClock } from "../library/data";
import { pause, positionNow, skip, togglePlay, usePlayer, usePlayerPrefs } from "../player/playback";
import { CloseIcon, PauseIcon, PlayIcon, SkipIcon } from "../ui/icons";

interface Props {
  pair: Pair;
  /** False once the reader has turned away from the page being read out. */
  following: boolean;
  /** Told of every step of the voice, with how far into the sentence it is; null when it stops. */
  onVoice: (sentence: Sentence | null, through: number) => void;
  onReturn: () => void;
  /** Told where the word being said starts, or null when that is not known. */
  onWord?: (word: { href: string; at: number } | null) => void;
}

/** The audiobook playing over the open book: its controls, and the way back to the page it is on. */
export function VoiceBar({ pair, following, onVoice, onReturn, onWord }: Props) {
  const player = usePlayer();
  const prefs = usePlayerPrefs();
  const [open, setOpen] = useState(false);
  const mine = player.status === "ready" && player.edition?.id === pair.audioId;
  const playing = mine && player.playing;
  const tell = useRef(onVoice);
  tell.current = onVoice;

  useEffect(() => {
    if (playing) setOpen(true);
  }, [playing]);
  useEffect(() => {
    if (!open || !mine) return tell.current(null, 0);
    const sentence = pair.exact && sentenceAt(pair.exact.map, player.positionMs);
    if (!sentence) return tell.current(null, 0);
    const length = Math.max(1, sentence.endMs - sentence.startMs);
    tell.current(sentence, Math.min(1, (player.positionMs - sentence.startMs) / length));
  }, [open, mine, pair, player.positionMs]);

  const word = useRef(onWord);
  word.current = onWord;
  const map = pair.exact?.map;
  const markWords = open && mine && Boolean(onWord && map?.words);
  useEffect(() => {
    if (!markWords || !map) return;
    let last = "";
    const look = () => {
      const now = wordAt(map, positionNow());
      const key = now ? `${now.href} ${now.at}` : "";
      if (key === last) return;
      last = key;
      word.current?.(now);
    };
    look();
    const timer = playing ? window.setInterval(look, 80) : 0;
    return () => window.clearInterval(timer);
  }, [markWords, map, playing, player.playing ? 0 : player.positionMs]);
  useEffect(() => (markWords ? () => word.current?.(null) : undefined), [markWords]);

  if (!open || !mine) return null;
  return (
    <div className="voice-bar glass" role="region" aria-label="Audiobook">
      <button className="icon-button" aria-label={`Back ${prefs.back} seconds`} onClick={() => skip(-prefs.back)}>
        <SkipIcon seconds={prefs.back} back />
      </button>
      <button className="icon-button voice-play" aria-label={playing ? "Pause the audiobook" : "Play the audiobook"} onClick={togglePlay}>
        {playing ? <PauseIcon /> : <PlayIcon />}
      </button>
      {pair.exact && !following && playing ? (
        <button className="button small voice-return" onClick={onReturn}>
          Back to the voice
        </button>
      ) : (
        <span className="voice-time">{formatClock(player.positionMs)}</span>
      )}
      <button
        className="icon-button"
        aria-label="Stop reading aloud"
        onClick={() => {
          pause();
          setOpen(false);
        }}
      >
        <CloseIcon width={18} height={18} />
      </button>
    </div>
  );
}
