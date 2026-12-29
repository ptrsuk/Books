import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { openEpub } from "./book";
import { picturePage, pictureSize } from "./picturepage";

const PNG = new Uint8Array([0x89, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 3, 32, 0, 0, 4, 176, 8, 2]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 4, 176, 3, 32, 3, 1, 0x22, 0, 2, 0x11]);

describe("a bare picture as a page", () => {
  it("knows how large a picture is", () => {
    expect(pictureSize(PNG)).toEqual({ width: 800, height: 1200 });
    expect(pictureSize(JPEG)).toEqual({ width: 800, height: 1200 });
    expect(pictureSize(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(pictureSize(new Uint8Array())).toBeNull();
  });

  it("shows a photograph on a page of its size", () => {
    const page = picturePage(PNG, "image/png", "blob:here");
    expect(page).toContain('content="width=800, height=1200"');
    expect(page).toContain('src="blob:here"');
  });

  it("puts a drawing into the page", () => {
    const page = picturePage(strToU8('<svg xmlns="http://www.w3.org/2000/svg" width="300px" height="400px"><text>Crane</text></svg>'), "image/svg+xml", undefined);
    expect(page).toContain('content="width=300, height=400"');
    expect(page).toContain('viewBox="0 0 300 400"');
    expect(page).toContain("Crane");
  });

  it("opens a comic whose spine lists pictures", () => {
    const book = openEpub(
      zipSync({
        "META-INF/container.xml": strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="a.opf"/></rootfiles></container>'),
        "a.opf": strToU8(
          `<package xmlns="http://www.idpf.org/2007/opf"><metadata><meta property="rendition:layout">pre-paginated</meta></metadata><manifest><item id="a" href="1.png" media-type="image/png"/><item id="b" href="2.svg" media-type="image/svg+xml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`,
        ),
        "1.png": PNG,
        "2.svg": strToU8('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 40"><text>Crane</text></svg>'),
      }),
    );
    expect(book.publication.readingOrder.items.map((page) => page.type)).toEqual(["application/xhtml+xml", "application/xhtml+xml"]);
    // Nothing of a photograph's bytes is taken for words.
    expect(book.text("1.png").trim()).toBe("");
    expect(book.text("2.svg")).toContain("Crane");
  });
});
