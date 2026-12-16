import { describe, expect, it } from "vitest";
import { rewriteHtml } from "./rewrite";

const chapter = `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title><style>body{overflow:hidden}</style></head><body><p>one</p></body></html>`;
const none = () => undefined;

describe("style repairs", () => {
  it("go last in the head of a reflowable chapter, after the book's own styles", () => {
    const out = rewriteHtml(chapter, "c.xhtml", "application/xhtml+xml", none, true);
    const doc = new DOMParser().parseFromString(out, "application/xhtml+xml");
    expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
    const styles = [...doc.querySelectorAll("head style")];
    expect(styles).toHaveLength(2);
    expect(styles[1]!.hasAttribute("data-books-repair")).toBe(true);
    expect(styles[1]!.textContent).toContain("overflow:visible!important");
    expect(styles[1]!.textContent).toContain("max-inline-size:100%!important");
  });

  it("are left out unless asked for, as for a fixed-layout page", () => {
    expect(rewriteHtml(chapter, "c.xhtml", "application/xhtml+xml", none)).not.toContain("data-books-repair");
  });

  it("make a head for a chapter that has none", () => {
    const out = rewriteHtml('<html><body style="overflow:hidden"><p>one</p></body></html>', "c.html", "text/html", none, true);
    expect(out).toMatch(/<head>.*data-books-repair.*<\/head>/s);
  });

  it("stay out of a chapter with no styles, which Readium then styles itself", () => {
    const out = rewriteHtml("<html><head><title>c</title></head><body><p>one</p></body></html>", "c.html", "text/html", none, true);
    expect(out).not.toContain("data-books-repair");
  });
});
