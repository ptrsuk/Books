import { dismissToastsWithKey, showToast } from "../ui/toasts";

// When another device moves a book that is open here, the reader is asked
// whether to follow. Asked carelessly this nags: someone reading along on a
// second device moves every half minute, and a "no" that is asked again at
// the next page turn is not being listened to. The rules:
//
// - "Stay here" is remembered for that device for a quarter of an hour.
// - While an offer is up, later moves do not announce themselves again; the
//   offer's button goes to the newest place.
// - A move that arrives while the page is out of sight is asked about when
//   the page is looked at again, not shown to nobody and timed out.

export const QUIET_AFTER_NO_MS = 15 * 60_000;
/** How long an offer stays up, and so how long newer moves ride on it. */
export const OFFER_SECONDS = 20;

export interface Offer {
  title: string;
  detail: string;
  jump: () => void;
}

/** Why a move by another device is, or is not, put to the reader now. */
export type Verdict = "ask" | "declined" | "riding" | "hidden";

export class OfferGate {
  private declined = new Map<string, number>();
  private shownAt = -Infinity;
  private newest: Offer | null = null;
  private held: { device: string; offer: Offer } | null = null;
  private readonly onShow = () => {
    if (document.hidden || !this.held) return;
    const { device, offer } = this.held;
    this.held = null;
    this.offer(device, offer);
  };

  constructor(
    /** Toasts with the same key replace each other: one per open book. */
    private readonly key: string,
    private readonly now: () => number = () => Date.now(),
  ) {
    document.addEventListener("visibilitychange", this.onShow);
  }

  /** What would happen to a move by `device` right now. */
  verdict(device: string): Verdict {
    const no = this.declined.get(device);
    if (no !== undefined && this.now() - no < QUIET_AFTER_NO_MS) return "declined";
    if (document.hidden) return "hidden";
    if (this.newest && this.now() - this.shownAt < OFFER_SECONDS * 1000) return "riding";
    return "ask";
  }

  /** Puts a move by `device` to the reader, if the rules above allow. */
  offer(device: string | null | undefined, offer: Offer): Verdict {
    const from = device ?? "";
    const verdict = this.verdict(from);
    if (verdict === "hidden") this.held = { device: from, offer };
    if (verdict === "riding") this.newest = offer;
    if (verdict !== "ask") return verdict;
    this.newest = offer;
    this.shownAt = this.now();
    showToast(
      {
        title: offer.title,
        detail: offer.detail,
        action: {
          label: "Jump",
          run: () => {
            const latest = this.newest ?? offer;
            this.newest = null;
            latest.jump();
          },
        },
        dismissLabel: "Stay here",
        onDismiss: () => {
          this.newest = null;
          this.declined.set(from, this.now());
        },
      },
      { key: this.key, seconds: OFFER_SECONDS },
    );
    return verdict;
  }

  /** The reader went to that place some other way, or the book was closed. */
  close() {
    document.removeEventListener("visibilitychange", this.onShow);
    this.held = null;
    this.newest = null;
    dismissToastsWithKey(this.key);
  }
}

/** Says which way the other device went, so "jump" is not a leap in the dark. */
export function offerDetail(ahead: boolean, verb: "read" | "listened"): string {
  return ahead ? `You ${verb} further on another device.` : "Another device is at an earlier place.";
}
