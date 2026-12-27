import { describe, expect, it } from "vitest";
import { pivotOf, sentenceBack, sentenceOn, wordAt, wordsOf } from "./speed";

describe("words one at a time", () => {
  const text = "Mr. Fox ran.  He — quite\u00ad ly — stopped, “there!” Then an incomprehensibilities-loving owl spoke.";
  const words = wordsOf(text);
  it("keeps the words with their places, and longer pauses at the ends of sentences", () => {
    expect(words.slice(0, 5).map((word) => word.text)).toEqual(["Mr.", "Fox", "ran.", "He", "quite"]);
    for (const word of words.slice(0, 5)) expect(text.slice(word.at).startsWith(word.text[0]!)).toBe(true);
    expect(words[0]!.weight).toBe(1);
    expect(words[2]!.weight).toBeGreaterThan(2);
    expect(words.filter((word) => word.first).map((word) => word.text)).toEqual(["Mr.", "He", "Then"]);
  });
  it("cuts a very long word", () => {
    const long = words.filter((word) => word.at === text.indexOf("incompr"));
    expect(long.length).toBeGreaterThan(1);
    expect(long.map((word) => word.text).join("")).toBe("incomprehensibilities-loving");
  });
  it("takes a long dash for a space", () => {
    const words = wordsOf("“—Well,” how long precisely—having no—”");
    expect(words.map((word) => word.text)).toEqual(["“—Well,”", "how", "long", "precisely—", "having", "no—”"]);
    expect(words[3]!.weight).toBeGreaterThan(1.5);
    expect(words[4]!.at).toBe(words[3]!.at);
  });
  it("rests on a letter just before the middle", () => {
    expect(["a", "ran", "stopped,", "“there!”"].map((word) => word[pivotOf(word)])).toEqual(["a", "a", "o", "h"]);
  });
  it("goes back and forth by sentences", () => {
    const he = words.findIndex((word) => word.text === "He");
    expect(sentenceBack(words, he + 3)).toBe(he);
    expect(sentenceBack(words, he)).toBe(0);
    expect(sentenceBack(words, 0)).toBe(0);
    expect(sentenceOn(words, 0)).toBe(he);
    expect(sentenceOn(words, words.length - 2)).toBe(words.length);
  });
  it("finds the word at a place", () => {
    expect(words[wordAt(words, text.indexOf("Fox") + 1)]!.text).toBe("Fox");
    expect(wordAt(words, 0)).toBe(0);
    expect(wordAt([], 5)).toBe(0);
  });
});
