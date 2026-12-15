import { beforeEach, describe, expect, it } from "vitest";
import { returnTo, takeOidcReturn } from "./oidc";

describe("returnTo", () => {
  it("is a path when the server serves this page", () => {
    expect(returnTo("http://nas.local:8080", new URL("http://nas.local:8080/books/#/read/1"))).toEqual({
      value: "/books/",
      own: true,
    });
  });

  it("is the whole address when the reader is hosted elsewhere", () => {
    expect(returnTo("https://books.example.org", new URL("https://reader.example.org/app/"))).toEqual({
      value: "https://reader.example.org/app/",
      own: false,
    });
  });
});

describe("takeOidcReturn", () => {
  const arrive = (search: string) => window.history.replaceState(null, "", `/${search}#/library`);
  const started = (state: string) =>
    sessionStorage.setItem("books.oidc", JSON.stringify({ state, serverUrl: "http://nas.local:8080" }));

  beforeEach(() => {
    sessionStorage.clear();
    arrive("");
  });

  it("is nothing on an ordinary visit", () => {
    expect(takeOidcReturn()).toEqual({ kind: "none" });
  });

  it("hands over the code and tidies the address bar", () => {
    started("abc");
    arrive("?code=xyz&state=abc");
    expect(takeOidcReturn()).toEqual({ kind: "code", serverUrl: "http://nas.local:8080", code: "xyz", verifier: undefined });
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("#/library");
    // Only once.
    expect(takeOidcReturn()).toEqual({ kind: "none" });
  });

  it("refuses a code for a sign-in this tab did not start", () => {
    started("abc");
    arrive("?code=xyz&state=other");
    expect(takeOidcReturn().kind).toBe("error");
    expect(sessionStorage.getItem("books.oidc")).toBeNull();
  });

  it("shows the server's sentence when the sign-in failed", () => {
    started("abc");
    arrive("?error=account_not_found&error_description=No+account+here+matches.&state=abc");
    expect(takeOidcReturn()).toEqual({ kind: "error", message: "No account here matches." });
  });
});
