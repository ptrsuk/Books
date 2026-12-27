import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { textOf } from "../epub/sentence";
import { phrasesOf } from "./phrases";
import { Speaker } from "./speaker";

const body = (html: string) => new DOMParser().parseFromString(`<body>${html}</body>`, "text/html").body;

describe("what is read out", () => {
  it("goes sentence by sentence, with a heading on its own and no footnote numbers", () => {
    const text = textOf(body("<h1>The Sea</h1><p>It  rose.<sup>1</sup> We <b>ran</b>!</p><p>* * *</p><p>Later.</p>"));
    const phrases = phrasesOf(text);
    expect(phrases.map((each) => each.say)).toEqual(["The Sea", "It rose.", "We ran!", "Later."]);
    for (const { from, to, say, at } of phrases) {
      expect(text.slice(from, from + 1)).toBe(say[0]);
      expect(text.slice(to - 1, to)).toBe(say.at(-1));
      expect(at).toHaveLength(say.length);
    }
  });

  it("puts together words that a printed line breaks in two", () => {
    const [phrase] = phrasesOf("The light-\vhouse stood\von the well-known rock.");
    expect(phrase!.say).toBe("The lighthouse stood on the well-known rock.");
    expect(phrase!.at[phrase!.say.indexOf("house")]).toBe(11);
  });

  it("cuts a very long sentence at its pauses, losing nothing", () => {
    const long = Array.from({ length: 40 }, (_, n) => `the number ${n} followed`).join(", ") + ".";
    const phrases = phrasesOf(long);
    expect(phrases.length).toBeGreaterThan(3);
    expect(phrases.every((each) => each.say.length <= 220)).toBe(true);
    expect(phrases.map((each) => each.say).join(" ")).toBe(long);
  });
});

describe("the voice", () => {
  const said: { text: string; onend?: () => void; onboundary?: (event: { name: string; charIndex: number }) => void }[] = [];
  beforeEach(() => {
    said.length = 0;
    vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(public text: string) {} });
    vi.stubGlobal("speechSynthesis", { getVoices: () => [], cancel: () => {}, speak: (each: (typeof said)[number]) => said.push(each) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("goes from chapter to chapter, waits, and goes on at the word it was at", async () => {
    const chapters: Record<string, string> = { a: "One two three. Four.", b: "", c: "Five." };
    const speaker = new Speaker({ hrefs: ["a", "b", "c"], text: (href) => chapters[href]!, language: "en" });
    await speaker.start("a", 5);
    expect(said.at(-1)!.text).toBe("One two three.");
    said.at(-1)!.onboundary!({ name: "word", charIndex: 4 });
    expect(speaker.state.get().word).toBe(4);
    const interrupted = said.at(-1)!;
    speaker.pause();
    interrupted.onend!();
    expect(speaker.state.get().status).toBe("paused");
    expect(said).toHaveLength(1);
    speaker.resume();
    expect(said.at(-1)!.text).toBe("two three.");
    said.at(-1)!.onend!();
    expect(said.at(-1)!.text).toBe("Four.");
    said.at(-1)!.onend!();
    await vi.waitFor(() => expect(said.at(-1)!.text).toBe("Five."));
    expect(speaker.state.get().href).toBe("c");
    said.at(-1)!.onend!();
    expect(speaker.state.get().status).toBe("off");
  });
});
