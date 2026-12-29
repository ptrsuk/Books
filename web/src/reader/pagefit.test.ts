import { afterEach, describe, expect, it, vi } from "vitest";
import { closeEmptyEnds, cutTallBoxes, fitWide } from "./pagefit";

const size = (id: string) => document.getElementById(id)!.style.blockSize;

describe("empty lines before a page of its own", () => {
  it("close up, and nothing else does", () => {
    document.body.innerHTML = `
      <div><p id="words">The end of one.</p><p id="gap"><br></p><p id="anchor"><a id="link"></a></p></div>
      <div><h2 data-new-page="">Two</h2><p id="within"><br></p><p>More.</p><p id="picture"><img src="x.png"></p><p id="last"> </p></div>`;
    closeEmptyEnds(window);
    expect(size("within")).toBe("");
    expect(size("words")).toBe("");
    expect(size("picture")).toBe("");
    expect(size("last")).toMatch(/^0/);
  });

  it("leaves a heading that does not begin a page alone", () => {
    document.body.innerHTML = `<p>One.</p><p id="gap"><br></p><h2>Two</h2><p>Words.</p>`;
    closeEmptyEnds(window);
    expect(size("gap")).toBe("");
  });

  it("closes up the lines right before the heading", () => {
    document.body.innerHTML = `<p>One.</p><p id="gap"><br></p><h2 data-new-page="">Two</h2><p>Words.</p>`;
    closeEmptyEnds(window);
    expect(size("gap")).toMatch(/^0/);
  });
});

describe("a box taller than the page", () => {
  afterEach(() => vi.restoreAllMocks());
  it("becomes one that can be cut", () => {
    document.body.innerHTML = `<table id="all" style="display:inline-table"><tbody><tr><td><p id="p">Words</p></td></tr></tbody></table><span id="small" style="display:inline-block">x</span>`;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return { height: this.id === "all" ? 9000 : 20 } as DOMRect;
    });
    cutTallBoxes(window);
    expect(document.getElementById("all")!.style.display).toBe("table");
    expect(document.getElementById("small")!.style.display).toBe("inline-block");
  });
});

describe("a table wider than the page", () => {
  afterEach(() => vi.restoreAllMocks());
  it("that only frames the text becomes plain blocks", () => {
    document.body.innerHTML = `<table id="frame"><tbody><tr><td id="cell"><table id="inner"><tbody><tr><td>a</td><td>b</td></tr></tbody></table></td></tr></tbody></table>`;
    vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
      return [{ width: this.id === "frame" ? 9000 : 20 }] as unknown as DOMRectList;
    });
    fitWide(window);
    expect(document.getElementById("frame")!.style.display).toBe("block");
    expect(document.getElementById("cell")!.style.display).toBe("block");
    expect(document.getElementById("inner")!.style.display).toBe("");
  });

  it("is measured page by page when it runs over several", () => {
    document.body.innerHTML = `<table id="long"><tbody><tr><td>a</td><td>b</td></tr></tbody></table>`;
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{ width: 300 }, { width: 300 }, { width: 300 }] as unknown as DOMRectList);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ width: 9000, height: 20 } as DOMRect);
    fitWide(window);
    expect(document.getElementById("long")!.getAttribute("style")).toBeNull();
  });
});
