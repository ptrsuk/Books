import { describe, expect, it } from "vitest";
import { commonName, planUploads, safePart } from "./importing";

const pick = (name: string, relativePath?: string) => ({ file: name, name, relativePath });

describe("planning an import", () => {
  it("gives each loose book and single-file audiobook its own folder", () => {
    const plan = planUploads([pick("Emma.epub"), pick("Notes on Rivers.pdf"), pick("Dune.m4b")], "");
    expect(plan.uploads.map((each) => each.path)).toEqual([
      "Emma/Emma.epub",
      "Notes on Rivers/Notes on Rivers.pdf",
      "Dune/Dune.m4b",
    ]);
    expect(plan.skipped).toEqual([]);
  });

  it("takes several loose audio files as one audiobook", () => {
    const plan = planUploads([pick("Walk - 01.mp3"), pick("Walk - 02.mp3")], "");
    expect(plan.looseAudio).toBe(2);
    expect(plan.uploads.map((each) => each.path)).toEqual(["Walk/Walk - 01.mp3", "Walk/Walk - 02.mp3"]);
    expect(planUploads([pick("a.mp3"), pick("b.mp3")], "My Book").uploads[0]!.path).toBe("My Book/a.mp3");
    expect(planUploads([pick("a.mp3"), pick("b.mp3")], "").uploads[0]!.path).toBe("Audiobook/a.mp3");
  });

  it("keeps a folder's own layout, with its cover, and leaves out hidden and unknown files", () => {
    const plan = planUploads(
      [
        pick("01.mp3", "Jane Austen/Emma/01.mp3"),
        pick("cover.jpg", "Jane Austen/Emma/cover.jpg"),
        pick(".DS_Store", "Jane Austen/.DS_Store"),
        pick("setup.exe", "Jane Austen/setup.exe"),
      ],
      "",
    );
    expect(plan.uploads.map((each) => each.path)).toEqual(["Jane Austen/Emma/01.mp3", "Jane Austen/Emma/cover.jpg"]);
    expect(plan.skipped).toEqual([".DS_Store", "setup.exe"]);
  });

  it("takes Kindle, FictionBook and plain text books", () => {
    const plan = planUploads([pick("Emma.azw3"), pick("Persuasion.mobi"), pick("Dubrovsky.fb2"), pick("Walden.txt")], "");
    expect(plan.uploads.map((each) => each.path)).toEqual([
      "Emma/Emma.azw3",
      "Persuasion/Persuasion.mobi",
      "Dubrovsky/Dubrovsky.fb2",
      "Walden/Walden.txt",
    ]);
  });

  it("leaves out loose files of other kinds", () => {
    expect(planUploads([pick("holiday.jpg"), pick("book.docx")], "").skipped).toEqual(["holiday.jpg", "book.docx"]);
  });

  it("makes names the server accepts", () => {
    expect(safePart("..hidden/../etc")).toBe("hidden .. etc");
    expect(safePart("What? Why: A Tale.")).toBe("What Why A Tale");
    expect(safePart("  ")).toBe("Untitled");
    expect(planUploads([pick("a/b: c?.epub")], "").uploads[0]!.path).toBe("a b c/a b c.epub");
  });

  it("finds what track names share", () => {
    expect(commonName(["The Hobbit - Part 01.mp3", "The Hobbit - Part 02.mp3"])).toBe("The Hobbit");
    expect(commonName(["01.mp3", "02.mp3"])).toBe("");
  });
});
