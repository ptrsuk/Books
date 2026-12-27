// What is done to the sound of an audiobook: skip silence, and voice boost.
//
// Skip silence: while the sound stays under a whisper for a moment, the
// audiobook runs fast, and drops back to the chosen speed when the voice
// returns. The browser gives no other way: sound cannot be cut out of a
// stream, but it can be hurried through.
//
// Listening in on the sound needs Web Audio, which only hears files from
// this site (or kept on this device). Routed through Web Audio, playback may
// also stop on some phones when the screen locks, so nothing is wired up
// until the setting is turned on.

/** Below this level (root mean square of the wave, 0 to 1) counts as silence. */
export const QUIET = 0.008;
/** Above this the voice is back; a gap between the two keeps the speed from fluttering. */
export const LOUD = 0.014;
/** Silence must last this long before it is hurried. */
export const PATIENCE_MS = 350;
/** How fast silence is passed. Browsers keep sound going up to 4×. */
export const HURRY = 3.5;

export interface Hearing {
  /** How long the sound has been quiet, in ms. */
  quietMs: number;
  hurrying: boolean;
}

/** One step of the rule: what follows from a level heard for `elapsedMs`. */
export function hear(before: Hearing, level: number, elapsedMs: number): Hearing {
  if (level >= LOUD) return { quietMs: 0, hurrying: false };
  if (level < QUIET) {
    const quietMs = before.quietMs + elapsedMs;
    return { quietMs, hurrying: quietMs >= PATIENCE_MS };
  }
  // In between: carry on as before.
  return before;
}

/** Whether Web Audio can hear this address: this site's own files and kept copies. */
export function audible(source: string, page: string = window.location.href): boolean {
  if (!source) return true;
  try {
    const url = new URL(source, page);
    return url.protocol === "blob:" || url.protocol === "data:" || url.origin === new URL(page).origin;
  } catch {
    return false;
  }
}

export const supported = () =>
  typeof window !== "undefined" && ("AudioContext" in window || "webkitAudioContext" in window);

export class SilenceSkipper {
  private context: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private wave: Float32Array<ArrayBuffer> | null = null;
  private timer = 0;
  private last = 0;
  private hearing: Hearing = { quietMs: 0, hurrying: false };
  /** Milliseconds of the book passed at the hurried speed since this began. */
  savedMs = 0;

  constructor(
    private readonly audio: HTMLAudioElement,
    private readonly wanted: () => number,
  ) {}

  get on() {
    return this.timer !== 0;
  }

  private boosting = false;
  private levels: DynamicsCompressorNode | null = null;
  /** Lifts the quiet parts of a voice, and holds the loud ones where they are. */
  setBoost(on: boolean): boolean {
    if (on === this.boosting) return true;
    if (on && !this.wire()) return false;
    this.boosting = on;
    const { context, analyser } = this;
    if (!context || !analyser) return true;
    if (!this.levels) {
      // The node also raises everything by what it would take off the loudest sound.
      const levels = context.createDynamicsCompressor();
      levels.threshold.value = -34;
      levels.knee.value = 14;
      levels.ratio.value = 5;
      levels.attack.value = 0.005;
      levels.release.value = 0.3;
      levels.connect(context.destination);
      this.levels = levels;
    }
    analyser.disconnect();
    analyser.connect(on ? this.levels : context.destination);
    return true;
  }

  /** Call from a tap or key press, which browsers require before sound is processed. */
  start(): boolean {
    if (this.on) return true;
    if (!this.wire()) return false;
    this.last = performance.now();
    this.timer = window.setInterval(() => this.listen(), 50);
    return true;
  }

  /** Leads the sound past us. Left in place from then on: an element can only be led away once. */
  private wire(): boolean {
    if (!supported() || !audible(this.audio.currentSrc || this.audio.src)) return false;
    try {
      if (!this.context) {
        const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const context = new Context();
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        // From here on the element's sound reaches the speakers through this chain.
        context.createMediaElementSource(this.audio).connect(analyser);
        analyser.connect(context.destination);
        this.context = context;
        this.analyser = analyser;
        this.wave = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      }
    } catch {
      return false;
    }
    void this.context.resume().catch(() => {});
    return true;
  }

  stop() {
    window.clearInterval(this.timer);
    this.timer = 0;
    if (this.hearing.hurrying) this.audio.playbackRate = this.wanted();
    this.hearing = { quietMs: 0, hurrying: false };
  }

  /** The element is playing again (after a pause the browser may have put the chain to sleep). */
  wake() {
    if (this.context?.state === "suspended") void this.context.resume().catch(() => {});
  }

  private listen() {
    const now = performance.now();
    const elapsed = now - this.last;
    this.last = now;
    if (!this.analyser || !this.wave || this.audio.paused || this.audio.seeking || this.audio.readyState < 3) return;
    // A file Web Audio may not hear would read as endless silence: leave the speed alone.
    if (!audible(this.audio.currentSrc)) {
      if (this.hearing.hurrying) this.audio.playbackRate = this.wanted();
      this.hearing = { quietMs: 0, hurrying: false };
      return;
    }
    this.analyser.getFloatTimeDomainData(this.wave);
    let sum = 0;
    for (const sample of this.wave) sum += sample * sample;
    const level = Math.sqrt(sum / this.wave.length);
    const next = hear(this.hearing, level, elapsed);
    const base = this.wanted();
    if (next.hurrying) this.savedMs += elapsed * (Math.max(HURRY, base) - base);
    if (next.hurrying !== this.hearing.hurrying) this.audio.playbackRate = next.hurrying ? Math.max(HURRY, base) : base;
    this.hearing = next;
  }
}
