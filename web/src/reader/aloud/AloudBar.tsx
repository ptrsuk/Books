import { useEffect, useReducer, useRef } from "react";
import type { Sentence } from "../../align";
import { useStore } from "../../store";
import { CloseIcon, PauseIcon, PlayIcon } from "../../ui/icons";
import { showToast } from "../../ui/toasts";
import { canSpeak, voicePrefs, voicesFor, type Speaker } from "./speaker";

const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5];

interface Props {
  speaker: Speaker;
  language: string;
  following: boolean;
  /** As with an audiobook over the book (`VoiceBar`). */
  onVoice: (sentence: Sentence | null, through: number) => void;
  onReturn: () => void;
  onWord?: (word: { href: string; at: number } | null) => void;
}

/** The device's own voice reading the open book out: its controls, and the way back to its page. */
export function AloudBar({ speaker, language, following, onVoice, onReturn, onWord }: Props) {
  const { status, href, phrase, word, problem } = useStore(speaker.state);
  const { rate, voices } = useStore(voicePrefs);
  const [, listed] = useReducer((count: number) => count + 1, 0);
  const tell = useRef({ onVoice, onWord });
  tell.current = { onVoice, onWord };
  const marksWords = Boolean(onWord);

  useEffect(() => {
    if (status === "off" || !phrase) {
      tell.current.onVoice(null, 0);
      return;
    }
    const through = word === null ? 0 : (word - phrase.from) / Math.max(1, phrase.to - phrase.from);
    tell.current.onVoice({ href, from: phrase.from, to: phrase.to, startMs: 0, endMs: 0 }, through);
    if (marksWords) tell.current.onWord?.(word === null ? null : { href, at: word });
  }, [status, href, phrase, word, marksWords]);
  useEffect(() => () => tell.current.onWord?.(null), [marksWords, status === "off"]);
  useEffect(() => {
    if (problem) showToast({ title: "Reading aloud stopped", detail: problem });
  }, [problem]);
  // Browsers fetch their list of voices only when it is first asked for.
  useEffect(() => {
    if (!canSpeak()) return;
    speechSynthesis.addEventListener?.("voiceschanged", listed);
    return () => speechSynthesis.removeEventListener?.("voiceschanged", listed);
  }, []);
  useEffect(() => () => speaker.stop(), [speaker]);

  if (status === "off") return null;
  const choices = voicesFor(language);
  const key = language.toLowerCase().split(/[-_]/)[0]!;
  return (
    <div className="voice-bar aloud-bar glass" role="region" aria-label="Reading aloud">
      <button className="icon-button" aria-label="Sentence before" onClick={() => speaker.step(-1)}>
        <span className="chevron back" />
      </button>
      <button className="icon-button voice-play" aria-label={status === "playing" ? "Pause reading aloud" : "Go on reading aloud"} onClick={speaker.toggle}>
        {status === "playing" ? <PauseIcon /> : <PlayIcon />}
      </button>
      <button className="icon-button" aria-label="Next sentence" onClick={() => speaker.step(1)}>
        <span className="chevron" />
      </button>
      {!following && status === "playing" ? (
        <button className="button small voice-return" onClick={onReturn}>
          Back to the voice
        </button>
      ) : (
        <>
          <select
            aria-label="Speed"
            value={rate}
            onChange={(event) => {
              voicePrefs.set((prefs) => ({ ...prefs, rate: Number(event.target.value) }));
              speaker.retune();
            }}
          >
            {RATES.map((each) => (
              <option key={each} value={each}>
                {each}×
              </option>
            ))}
          </select>
          {choices.length > 1 && (
            <select
              className="voices"
              aria-label="Voice"
              value={voices[key] ?? ""}
              onChange={(event) => {
                voicePrefs.set((prefs) => ({ ...prefs, voices: { ...prefs.voices, [key]: event.target.value } }));
                speaker.retune();
              }}
            >
              <option value="">Usual voice</option>
              {choices.map((voice) => (
                <option key={voice.voiceURI} value={voice.voiceURI}>
                  {voice.name}
                </option>
              ))}
            </select>
          )}
        </>
      )}
      <button className="icon-button" aria-label="Stop reading aloud" onClick={() => speaker.stop()}>
        <CloseIcon width={18} height={18} />
      </button>
    </div>
  );
}
