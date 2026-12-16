import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shown: { title: string; action: { run: () => void }; onDismiss: () => void }[] = [];
vi.mock("../ui/toasts", () => ({
  showToast: (toast: (typeof shown)[number]) => shown.push(toast),
  dismissToastsWithKey: () => {},
}));

import { OFFER_SECONDS, OfferGate, QUIET_AFTER_NO_MS, offerDetail } from "./offers";

let now = 0;
let hidden = false;
let gate: OfferGate;
const offer = (title: string, jump = () => {}) => ({ title, detail: "", jump });

beforeEach(() => {
  shown.length = 0;
  now = 1_000_000;
  hidden = false;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  gate = new OfferGate("remote-book", () => now);
});
afterEach(() => gate.close());

describe("OfferGate", () => {
  it("asks when another device moves", () => {
    expect(gate.offer("phone", offer("Jump to 70%?"))).toBe("ask");
    expect(shown.map((toast) => toast.title)).toEqual(["Jump to 70%?"]);
  });

  it("does not ask again at every page the other device turns, and jumps to the newest place", () => {
    const went: string[] = [];
    gate.offer("phone", offer("Jump to 70%?", () => went.push("70")));
    now += 5_000;
    expect(gate.offer("phone", offer("Jump to 71%?", () => went.push("71")))).toBe("riding");
    expect(shown).toHaveLength(1);
    shown[0]!.action.run();
    expect(went).toEqual(["71"]);
    // Once that offer has gone, a new move is news again.
    now += OFFER_SECONDS * 1000 + 1;
    expect(gate.offer("phone", offer("Jump to 80%?"))).toBe("ask");
  });

  it("takes no for an answer for a quarter of an hour, from that device only", () => {
    gate.offer("phone", offer("Jump to 70%?"));
    shown[0]!.onDismiss();
    now += 60_000;
    expect(gate.offer("phone", offer("Jump to 72%?"))).toBe("declined");
    expect(gate.offer("tablet", offer("Jump to 20%?"))).toBe("ask");
    now += QUIET_AFTER_NO_MS;
    expect(gate.offer("phone", offer("Jump to 90%?"))).toBe("ask");
    expect(shown.map((toast) => toast.title)).toEqual(["Jump to 70%?", "Jump to 20%?", "Jump to 90%?"]);
  });

  it("keeps a move that came while the page was out of sight until it is looked at", () => {
    hidden = true;
    expect(gate.offer("phone", offer("Jump to 40%?"))).toBe("hidden");
    expect(gate.offer("phone", offer("Jump to 45%?"))).toBe("hidden");
    expect(shown).toHaveLength(0);
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(shown.map((toast) => toast.title)).toEqual(["Jump to 45%?"]);
  });

  it("forgets a held move when the book is closed", () => {
    hidden = true;
    gate.offer("phone", offer("Jump to 40%?"));
    gate.close();
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(shown).toHaveLength(0);
  });
});

describe("offerDetail", () => {
  it("says which way the other device went", () => {
    expect(offerDetail(true, "read")).toBe("You read further on another device.");
    expect(offerDetail(true, "listened")).toBe("You listened further on another device.");
    expect(offerDetail(false, "read")).toBe("Another device is at an earlier place.");
  });
});
