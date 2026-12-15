import { describe, expect, it } from "vitest";
import type { Work } from "../api/types";
import { changesFor } from "./EditDetails";

const work = {
  id: "w", title: "Emma", sort_title: "emma", authors: ["Jane Austen"], series: null, series_index: null,
  description: null, language: "en", cover_edition_id: null, created_at: 0, updated_at: 0, editions: [],
} as Work;
const form = { title: "Emma", authors: "Jane Austen", series: "", seriesIndex: "", description: "", language: "en" };

describe("what an edit sends", () => {
  it("sends nothing when nothing changed", () => {
    expect(changesFor(work, form)).toEqual({});
  });
  it("sends only the changed fields", () => {
    expect(changesFor(work, { ...form, title: " Emma: A Novel ", authors: "Jane Austen; A. Editor", series: "Austen", seriesIndex: "2,5" })).toEqual({
      title: "Emma: A Novel",
      authors: ["Jane Austen", "A. Editor"],
      series: "Austen",
      series_index: 2.5,
    });
  });
  it("clears with null and drops a number without a series", () => {
    expect(changesFor({ ...work, series: "Austen", series_index: 1 }, { ...form, language: "", seriesIndex: "1" })).toEqual({
      series: null,
      series_index: null,
      language: null,
    });
  });
  it("refuses an empty title and a number that is not one", () => {
    expect(changesFor(work, { ...form, title: " " })).toMatch(/title/);
    expect(changesFor(work, { ...form, series: "Austen", seriesIndex: "two" })).toMatch(/number/);
  });
});
