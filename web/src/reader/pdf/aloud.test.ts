import { expect, it } from "vitest";
import { phrasesOf } from "../aloud/phrases";
import { flowing } from "./aloud";
import { pageText, type Run } from "./search";

const line = (str: string, y: number, width: number, size = 10): Run => ({ str, transform: [size, 0, 0, size, 20, y], width, height: size, hasEOL: true });

it("reads a printed page as paragraphs, without its number", () => {
  const page = pageText([
    line("THE SEA", 180, 60, 16),
    line("The light-", 160, 170),
    line("house was dark. No one", 148, 172),
    line("had come.", 136, 60),
    line("Then a bell rang in the", 124, 171),
    line("bay", 112, 30),
    line("12", 20, 10),
  ]);
  expect(phrasesOf(flowing(page)).map((each) => each.say)).toEqual(["THE SEA", "The lighthouse was dark.", "No one had come.", "Then a bell rang in the bay"]);
  expect(flowing(page)).toHaveLength(page.text.length);
});
