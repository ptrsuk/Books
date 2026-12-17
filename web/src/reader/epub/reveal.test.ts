import { describe, expect, it } from "vitest";
import { rangeOf } from "./reveal";

const page = (html: string) => new DOMParser().parseFromString(`<html><body>${html}</body></html>`, "text/html");

describe("finding a search result's words on the page", () => {
  it("finds words that run across elements and line breaks", () => {
    const doc = page("<p>The river\n   ran <em>very</em> slowly</p><p>past the mill.</p>");
    const range = rangeOf(doc, "The river", "ran very slowly past");
    expect(range?.toString().replace(/\s+/g, " ")).toBe("ran very slowlypast");
  });

  it("tells one occurrence from another by the words before it", () => {
    const doc = page("<p>first the heron stood</p><p>later the heron flew</p>");
    const range = rangeOf(doc, "later ", "the heron");
    expect(range?.startContainer.parentElement?.textContent).toBe("later the heron flew");
    expect(range?.toString()).toBe("the heron");
  });

  it("still finds the words when the text before them differs from the page", () => {
    const doc = page("<p>Chapter One</p><p>The otter slept.</p>");
    expect(rangeOf(doc, "something the page never said ", "otter slept")?.toString()).toBe("otter slept");
  });

  it("answers null for words that are not there", () => {
    expect(rangeOf(page("<p>nothing here</p>"), "", "kingfisher")).toBeNull();
    expect(rangeOf(page("<p>nothing here</p>"), "", "  ")).toBeNull();
  });
});
