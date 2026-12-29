import { describe, expect, it } from "vitest";
import { chapterInPassing } from "./left";

describe("a chapter's name in passing", () => {
  it("does not shout", () => {
    expect(chapterInPassing("CHAPTER II.")).toBe("Chapter II");
    expect(chapterInPassing("The Studio")).toBe("The Studio");
    expect(chapterInPassing("草枕")).toBe("草枕");
  });
  it("is left out when there is none, or it goes on", () => {
    expect(chapterInPassing(undefined)).toBeNull();
    expect(chapterInPassing(" ")).toBeNull();
    expect(chapterInPassing("In which our heroes meet a stranger upon the road")).toBeNull();
  });
});
