import { describe, expect, it } from "vitest";
import { cautions, isFull, isTooLarge, tooBig, type Surroundings } from "./space";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const IPHONE_CHROME = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1";
const MAC_SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const on = (userAgent: string, more: Partial<Surroundings> = {}): Surroundings => ({
  secure: true,
  standalone: false,
  userAgent,
  touchPoints: /iPhone|Android/.test(userAgent) ? 5 : 0,
  ...more,
});
const keys = (env: Surroundings, persisted: boolean | null = null) => cautions(env, persisted).map((each) => each.key);

describe("cautions", () => {
  it("says nothing on HTTPS in a browser that keeps what it stores", () => {
    expect(keys(on(CHROME), true)).toEqual([]);
    expect(keys(on(ANDROID), null)).toEqual([]);
  });

  it("explains plain HTTP first, on any browser", () => {
    expect(keys(on(CHROME, { secure: false }))).toEqual(["no-offline-app"]);
    expect(keys(on(IPHONE, { secure: false }))).toEqual(["no-offline-app", "week"]);
    expect(cautions(on(CHROME, { secure: false }), null)[0]!.detail).toMatch(/HTTPS/);
  });

  it("warns of Safari's week on iPhone, iPad and Mac, in every browser on iOS, until Earmark is installed", () => {
    expect(keys(on(IPHONE))).toEqual(["week"]);
    expect(keys(on(IPHONE_CHROME))).toEqual(["week"]);
    expect(keys(on(MAC_SAFARI))).toEqual(["week"]);
    // An iPad says it is a Mac.
    expect(cautions(on(MAC_SAFARI, { touchPoints: 5 }), null)[0]!.detail).toMatch(/Home Screen/);
    expect(cautions(on(MAC_SAFARI), null)[0]!.detail).toMatch(/Dock/);
    expect(keys(on(IPHONE, { standalone: true }), true)).toEqual([]);
  });

  it("says so when the browser has refused to keep downloads for good", () => {
    expect(keys(on(CHROME), false)).toEqual(["may-clear"]);
    expect(keys(on(IPHONE, { standalone: true }), false)).toEqual(["may-clear"]);
  });
});

describe("room", () => {
  it("lets a download through when it fits or the browser will not say", () => {
    expect(tooBig(500e6, { used: 1e9, allowed: 10e9 })).toBeNull();
    expect(tooBig(500e6, null)).toBeNull();
  });

  it("says how much is needed and how much there is when it will not fit", () => {
    const message = tooBig(1.2e9, { used: 9.5e9, allowed: 10e9 })!;
    expect(message).toContain("1.2 GB");
    expect(message).toContain("500 MB");
  });

  it("knows a full disk and a file too big for memory however the browser words them", () => {
    expect(isFull(new DOMException("The quota has been exceeded.", "QuotaExceededError"))).toBe(true);
    expect(isFull(new Error("Storage is full or unavailable."))).toBe(true);
    expect(isFull(new Error("The server answered 500."))).toBe(false);
    expect(isTooLarge(new RangeError("Array buffer allocation failed"))).toBe(true);
    expect(isTooLarge(new Error("The server answered 500."))).toBe(false);
  });
});
