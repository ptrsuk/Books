// @vitest-environment jsdom
import { expect, test } from "vitest";
import { isNoteMark, noteText } from "./footnote";

const page = (body: string) =>
  new DOMParser().parseFromString(`<html xmlns:epub="http://www.idpf.org/2007/ops"><body>${body}</body></html>`, "text/html");
const mark = (body: string) => isNoteMark(page(body).querySelector("a.x")!);

test("a note's mark is known by what the book says, or by its look", () => {
  expect(mark('<p>Words<a class="x" epub:type="noteref" href="#n">see note</a></p>')).toBe(true);
  expect(mark('<p>Words<a class="x" role="doc-noteref" href="notes.html#n">1</a></p>')).toBe(true);
  expect(mark('<p>Words<sup><a class="x" href="notes.html#n">12</a></sup> more</p>')).toBe(true);
  expect(mark('<p>Words<a class="x" href="#n"><sup>12</sup></a></p>')).toBe(true);
  expect(mark('<p>Words <a class="x" href="#n">[3]</a></p>')).toBe(true);
  expect(mark('<p>Words<a class="x" href="#n">*</a></p>')).toBe(true);
});

test("other links are left alone", () => {
  expect(mark('<p>See <a class="x" href="ch2.html#top">chapter two</a></p>')).toBe(false);
  expect(mark('<p>Page <a class="x" href="ch2.html#p12">12</a></p>')).toBe(false);
  expect(mark('<ol><li><a class="x" href="ch1.html#a">1</a></li></ol>')).toBe(false);
  expect(mark('<p>Words<sup><a class="x" href="ch2.html">2</a></sup></p>')).toBe(false);
  // The number at the head of the note itself leads back to the text.
  expect(mark('<p><sup><a class="x" href="ch1.html#r1">1</a></sup> A note.</p>')).toBe(false);
  expect(mark('<aside><p>Note <a class="x" href="#r1">*</a></p></aside>')).toBe(false);
});

test("the words of a note, without its number and the way back", () => {
  expect(noteText(page('<aside id="n"><p>1. First  part.</p><p>Second. <a href="#r">↩</a></p></aside>'), "n")).toBe("First part.\nSecond.");
  expect(noteText(page('<p><a id="n" href="#r">[12]</a> Cited there.</p>'), "n")).toBe("Cited there.");
  expect(noteText(page('<ol><li id="n">Ibid., p. 4. <a role="doc-backlink" href="#r">Back to text</a></li></ol>'), "n")).toBe("Ibid., p. 4.");
  expect(noteText(page('<dl><dt id="n">3</dt><dd>In a list.</dd></dl>'), "n")).toBe("In a list.");
  expect(noteText(page('<p id="n">4</p><p>On the next line.</p>'), "n")).toBe("On the next line.");
  // A year at the start belongs to the note.
  expect(noteText(page('<p id="n">Published in 1949.</p>'), "n")).toBe("Published in 1949.");
});

test("what is not a note is gone to instead", () => {
  expect(noteText(page('<h2 id="n">Chapter two</h2>'), "n")).toBe("");
  expect(noteText(page('<section id="n"><h2>Chapter two</h2><p>Text</p></section>'), "n")).toBe("");
  expect(noteText(page(`<p id="n">${"long ".repeat(1000)}</p>`), "n")).toBe("");
  expect(noteText(page("<p>x</p>"), "n")).toBe("");
});
