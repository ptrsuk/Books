import { describe, expect, it } from "vitest";
import { Api, describeBrowser, normalizeServerUrl } from "./client";

describe("normalizeServerUrl", () => {
  it("accepts what people type", () => {
    expect(normalizeServerUrl("nas:8080")).toBe("http://nas:8080");
    expect(normalizeServerUrl(" https://example.org/books/ ")).toBe("https://example.org/books");
    expect(normalizeServerUrl("http://10.0.0.2:8080/api")).toBe("http://10.0.0.2:8080");
    expect(normalizeServerUrl("https://example.org/books/api/")).toBe("https://example.org/books");
  });

  it("refuses what cannot be a server", () => {
    expect(normalizeServerUrl("")).toBe("");
    expect(normalizeServerUrl("ftp://example.org")).toBe("");
    expect(normalizeServerUrl("http://")).toBe("");
  });
});

describe("Api", () => {
  it("builds URLs under the server's base path", () => {
    const api = new Api("https://example.org/books", "bks_a+b");
    expect(api.url("/works")).toBe("https://example.org/books/api/works");
    expect(api.mediaUrl("/works/1/cover?size=thumb")).toBe(
      "https://example.org/books/api/works/1/cover?size=thumb&access_token=bks_a%2Bb",
    );
    expect(api.authHeaders).toEqual({ Authorization: "Bearer bks_a+b" });
    expect(new Api("http://nas:8080").mediaUrl("/info")).toBe("http://nas:8080/api/info");
  });
});

describe("describeBrowser", () => {
  it("names the browser and the system", () => {
    expect(
      describeBrowser("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15"),
    ).toBe("Safari on Mac");
    expect(
      describeBrowser("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"),
    ).toBe("Chrome on Windows");
  });
});
