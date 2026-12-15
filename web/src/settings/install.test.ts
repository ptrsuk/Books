import { describe, expect, it } from "vitest";
import { installState } from "./install";

const chrome = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const macSafari = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const base = { standalone: false, secure: true, touchPoints: 0, hasPrompt: false };

describe("installState", () => {
  it("knows when it is already running as an app", () => {
    expect(installState({ ...base, userAgent: chrome, standalone: true }).kind).toBe("installed");
  });
  it("offers the browser's prompt when there is one", () => {
    expect(installState({ ...base, userAgent: chrome, hasPrompt: true }).kind).toBe("ready");
  });
  it("tells iPhone and iPad users about the Share menu, an iPad dressed as a Mac included", () => {
    expect(installState({ ...base, userAgent: iphone, touchPoints: 5 }).kind).toBe("ios");
    expect(installState({ ...base, userAgent: macSafari, touchPoints: 5 }).kind).toBe("ios");
  });
  it("tells Safari on a Mac about Add to Dock", () => {
    expect(installState({ ...base, userAgent: macSafari }).kind).toBe("mac-safari");
  });
  it("says why a plain HTTP address cannot be installed", () => {
    expect(installState({ ...base, userAgent: chrome, secure: false }).kind).toBe("insecure");
  });
  it("says nothing where there is nothing to offer", () => {
    expect(installState({ ...base, userAgent: chrome }).kind).toBe("unavailable");
  });
});
