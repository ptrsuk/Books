import { persistentStore, Store } from "../../store";
import { phrasesOf, type Phrase } from "./phrases";

// Reads a book out with the voices the device has, for books that have no
// audiobook. The browser is given a sentence at a time, so the page can mark it
// and go along, and stopping and going on work alike in every browser: their
// own pause is unreliable, so a pause here ends the sentence and going on
// begins again at the word it was at.

export interface Source {
  /** The chapters, or a PDF's pages, in reading order. */
  hrefs: string[];
  /** The text of one, a character for each place in it (`phrasesOf`). */
  text: (href: string) => string | Promise<string>;
  language: string;
}

export interface Speaking {
  status: "off" | "playing" | "paused";
  href: string;
  phrase: Phrase | null;
  /** Where the word being said is, once the voice has told. */
  word: number | null;
  /** Said when the device could not speak. */
  problem: string | null;
}

const OFF: Speaking = { status: "off", href: "", phrase: null, word: null, problem: null };

/** How fast, and which voice for which language. */
export const voicePrefs = persistentStore<{ rate: number; voices: Record<string, string> }>("books.aloud", { rate: 1, voices: {} });

export const canSpeak = (): boolean => typeof speechSynthesis !== "undefined" && typeof SpeechSynthesisUtterance !== "undefined";

const base = (language: string) => language.toLowerCase().split(/[-_]/)[0]!;

/** The voices for a language, the ones on the device first. */
export function voicesFor(language: string): SpeechSynthesisVoice[] {
  if (!canSpeak()) return [];
  return speechSynthesis
    .getVoices()
    .filter((voice) => base(voice.lang) === base(language))
    .sort((a, b) => Number(b.localService) - Number(a.localService) || a.name.localeCompare(b.name));
}

export class Speaker {
  readonly state = new Store<Speaking>(OFF);
  private phrases: Phrase[] = [];
  private index = 0;
  /** Kept, as some browsers forget a sentence nothing points to and never say it has ended. */
  protected saying: SpeechSynthesisUtterance | null = null;
  /** Goes up with every order given, so that what an earlier one comes back with is ignored. */
  private turn = 0;

  constructor(private source: Source) {}

  /** Starts with the sentence at a place. */
  async start(href: string, offset: number): Promise<void> {
    const turn = this.hush();
    this.state.set({ ...OFF, status: "playing", href });
    let at = this.source.hrefs.indexOf(href);
    let from = offset;
    for (; at >= 0 && at < this.source.hrefs.length; at += 1, from = 0) {
      const chapter = this.source.hrefs[at]!;
      const text = await this.source.text(chapter);
      if (turn !== this.turn) return;
      const phrases = phrasesOf(text, this.source.language);
      const first = phrases.findIndex((phrase) => phrase.to > from);
      if (first < 0) continue;
      this.phrases = phrases;
      this.index = first;
      this.state.set({ ...this.state.get(), href: chapter });
      return this.say();
    }
    // The end of the book.
    this.stop();
  }

  pause(): void {
    if (this.state.get().status !== "playing") return;
    this.hush();
    this.state.set({ ...this.state.get(), status: "paused" });
  }

  resume(): void {
    const { status, word } = this.state.get();
    if (status !== "paused") return;
    this.hush();
    this.state.set({ ...this.state.get(), status: "playing" });
    this.say(word);
  }

  toggle = (): void => (this.state.get().status === "playing" ? this.pause() : this.resume());

  /** To the sentence before or after. */
  step(way: 1 | -1): void {
    const { href, status } = this.state.get();
    if (status === "off") return;
    const next = this.index + way;
    if (next >= 0 && next < this.phrases.length) {
      this.hush();
      this.index = next;
      this.state.set({ ...this.state.get(), status: "playing" });
      return this.say();
    }
    const chapter = this.source.hrefs[this.source.hrefs.indexOf(href) + way];
    if (chapter) void this.start(chapter, 0);
  }

  stop(): void {
    this.hush();
    this.state.set({ ...OFF, problem: this.state.get().problem });
  }

  /** The speed or the voice was changed: say the rest of the sentence that way. */
  retune(): void {
    if (this.state.get().status !== "playing") return;
    this.hush();
    this.say(this.state.get().word);
  }

  private hush(): number {
    this.turn += 1;
    this.saying = null;
    if (canSpeak()) speechSynthesis.cancel();
    return this.turn;
  }

  private say(fromWord: number | null = null): void {
    const phrase = this.phrases[this.index];
    if (!phrase) return this.stop();
    const turn = this.turn;
    const skipped = fromWord === null ? 0 : Math.max(0, phrase.at.findIndex((at) => at >= fromWord));
    this.state.set({ ...this.state.get(), phrase, word: skipped > 0 ? fromWord : null, problem: null });
    const { rate, voices } = voicePrefs.get();
    const saying = new SpeechSynthesisUtterance(phrase.say.slice(skipped));
    const wanted = voices[base(this.source.language)];
    const voice = speechSynthesis.getVoices().find((each) => each.voiceURI === wanted);
    if (voice) saying.voice = voice;
    saying.lang = voice?.lang ?? this.source.language;
    saying.rate = rate;
    saying.onboundary = (event) => {
      if (turn !== this.turn || (event.name && event.name !== "word")) return;
      const word = phrase.at[skipped + event.charIndex];
      if (word !== undefined) this.state.set({ ...this.state.get(), word });
    };
    saying.onend = () => {
      if (turn !== this.turn) return;
      if (this.index + 1 < this.phrases.length) {
        this.index += 1;
        return this.say();
      }
      const { href } = this.state.get();
      const next = this.source.hrefs[this.source.hrefs.indexOf(href) + 1];
      if (next) void this.start(next, 0);
      else this.stop();
    };
    saying.onerror = (event) => {
      if (turn !== this.turn || event.error === "interrupted" || event.error === "canceled") return;
      this.state.set({ ...this.state.get(), problem: "This device could not read it out. Try another voice." });
      this.stop();
    };
    this.saying = saying;
    speechSynthesis.speak(saying);
  }
}
