import { expect, test, vi } from "vitest";
import { sheetLink } from "./sheet";

test("the reader's own styles are not taken for the book's", () => {
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:a");
  const page = new DOMParser().parseFromString(
    `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>A</title>${sheetLink("data-a", "One Two", "p{color:red}")}</head><body/></html>`,
    "application/xhtml+xml",
  );
  // What Readium asks before it gives a chapter its plain look (epubInjectables.ts).
  expect(page.querySelector("parsererror, link[rel='stylesheet'], style, [style]:not([style=''])")).toBeNull();
  expect(page.querySelector('link[rel~="stylesheet"][data-a~="Two"]')).not.toBeNull();
});
