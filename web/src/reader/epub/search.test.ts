import { describe, expect, it } from "vitest";
import { chapterText } from "./book";
import { findAll, pattern } from "./search";

describe("search", () => {
  it("ignores case and treats any white space alike", () => {
    const text = "Call me Ishmael. Some years ago,\n  never mind how long. call  ME again.";
    const found = findAll(text, pattern("call me")!, 10);
    expect(found.map((each) => text.slice(each.index, each.index + each.length))).toEqual(["Call me", "call  ME"]);
  });

  it("takes punctuation literally", () => {
    expect(findAll("a.b a+b (a.b)", pattern("a.b")!, 10)).toHaveLength(2);
    expect(findAll("what? what", pattern("what?")!, 10)).toHaveLength(1);
  });

  it("wants at least two letters", () => {
    expect(pattern(" a ")).toBeNull();
    expect(pattern("")).toBeNull();
    expect(pattern("ab")).not.toBeNull();
  });

  it("stops at the limit", () => {
    expect(findAll("aa ".repeat(50), pattern("aa")!, 7)).toHaveLength(7);
  });

  it("reads a chapter's text from XHTML, and from HTML that is not well formed", () => {
    const xhtml =
      '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title></head><body><p>One <em>two</em></p><p>three</p></body></html>';
    expect(chapterText(xhtml)).toBe("One twothree");
    expect(chapterText("<html><body><p>One<br>two</body></html>")).toBe("Onetwo");
  });
});
