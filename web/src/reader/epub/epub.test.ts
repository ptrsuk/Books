import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { ZipArchive } from "./book";
import { computePositions, EpubError, readPackage } from "./package";
import { hrefToPath, pathToHref, resolvePath, splitFragment } from "./paths";
import { rewriteCss, rewriteHtml } from "./rewrite";

const CONTAINER = `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;

const chapter = (title: string, body = "") =>
  `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;

function epub3(): Uint8Array {
  return zipSync({
    mimetype: strToU8("application/epub+zip"),
    "META-INF/container.xml": strToU8(CONTAINER),
    "OEBPS/content.opf": strToU8(`<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:uuid:1234</dc:identifier>
    <dc:title>A  Test
      Book</dc:title>
    <dc:creator>Ann Author</dc:creator>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="c1" href="text/ch%201.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="css" href="styles/book.css" media-type="text/css"/>
    <item id="img" href="images/cover.jpg" media-type="image/jpeg" properties="cover-image"/>
    <item id="gone" href="text/missing.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="c1"/>
    <itemref idref="gone"/>
    <itemref idref="c2"/>
  </spine>
</package>`),
    "OEBPS/nav.xhtml": strToU8(`<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>
  <nav epub:type="landmarks"><ol><li><a href="text/ch2.xhtml">Start</a></li></ol></nav>
  <nav epub:type="toc"><ol>
    <li><a href="text/ch%201.xhtml">One</a></li>
    <li><span>Part Two</span><ol>
      <li><a href="text/ch2.xhtml#s1">Two, first  section</a></li>
    </ol></li>
  </ol></nav>
</body></html>`),
    "OEBPS/text/ch 1.xhtml": strToU8(chapter("One")),
    // Random-looking text so the stored size stays above one position.
    "OEBPS/text/ch2.xhtml": [
      strToU8(chapter("Two", Array.from({ length: 900 }, (_, i) => (i * 7919).toString(36)).join(" "))),
      { level: 0 },
    ],
    "OEBPS/styles/book.css": strToU8("body { margin: 0 }"),
    "OEBPS/images/cover.jpg": new Uint8Array([1, 2, 3]),
  });
}

function epub2(): Uint8Array {
  return zipSync({
    "META-INF/container.xml": strToU8(CONTAINER.replace("OEBPS/content.opf", "book.opf")),
    "book.opf": strToU8(`<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Old Book</dc:title></metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="a" href="a.html" media-type="application/xhtml+xml"/>
    <item id="b" href="b.html" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx" page-progression-direction="rtl"><itemref idref="a"/><itemref idref="b"/></spine>
</package>`),
    "toc.ncx": strToU8(`<?xml version="1.0"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap>
  <navPoint id="p1"><navLabel><text>First</text></navLabel><content src="a.html"/>
    <navPoint id="p2"><navLabel><text>Inside</text></navLabel><content src="a.html#in"/></navPoint>
  </navPoint>
  <navPoint id="p3"><navLabel><text>Second</text></navLabel><content src="b.html"/></navPoint>
</navMap></ncx>`),
    "a.html": strToU8(chapter("First")),
    "b.html": strToU8(chapter("Second")),
  });
}

describe("paths", () => {
  it("resolves references relative to the file that holds them", () => {
    expect(resolvePath("OEBPS/text/ch1.xhtml", "../images/a%20b.png#x")).toBe("OEBPS/images/a b.png");
    expect(resolvePath("OEBPS/content.opf", "text/ch1.xhtml?v=2")).toBe("OEBPS/text/ch1.xhtml");
    expect(resolvePath("a.html", "../../etc/passwd")).toBe("etc/passwd");
    expect(resolvePath("OEBPS/a.html", "/root.css")).toBe("root.css");
  });

  it("round-trips paths and hrefs", () => {
    expect(pathToHref("OEBPS/text/ch 1.xhtml")).toBe("OEBPS/text/ch%201.xhtml");
    expect(hrefToPath("OEBPS/text/ch%201.xhtml#frag")).toBe("OEBPS/text/ch 1.xhtml");
    expect(splitFragment("a.xhtml#b")).toEqual(["a.xhtml", "b"]);
    expect(splitFragment("a.xhtml")).toEqual(["a.xhtml", undefined]);
  });
});

describe("readPackage", () => {
  it("describes an EPUB 3 book", () => {
    const archive = new ZipArchive(epub3());
    const { manifest, types } = readPackage(archive);
    expect(manifest.metadata.title).toBe("A Test Book");
    expect(manifest.metadata.author).toEqual(["Ann Author"]);
    expect(manifest.metadata.language).toEqual(["en"]);
    // Hrefs are from the archive root, and files that are not there are left out.
    expect(manifest.readingOrder.map((link) => link.href)).toEqual([
      "OEBPS/text/ch%201.xhtml",
      "OEBPS/text/ch2.xhtml",
    ]);
    expect(manifest.resources.find((link) => link.rel === "cover")?.href).toBe("OEBPS/images/cover.jpg");
    expect(types.get("OEBPS/styles/book.css")).toBe("text/css");
    expect(manifest.toc).toEqual([
      { href: "OEBPS/text/ch%201.xhtml", title: "One" },
      {
        href: "OEBPS/text/ch2.xhtml#s1",
        title: "Part Two",
        children: [{ href: "OEBPS/text/ch2.xhtml#s1", title: "Two, first section" }],
      },
    ]);
  });

  it("describes an EPUB 2 book from its NCX", () => {
    const { manifest } = readPackage(new ZipArchive(epub2()));
    expect(manifest.metadata.title).toBe("Old Book");
    expect(manifest.metadata.readingProgression).toBe("rtl");
    expect(manifest.toc).toEqual([
      { href: "a.html", title: "First", children: [{ href: "a.html#in", title: "Inside" }] },
      { href: "b.html", title: "Second" },
    ]);
  });

  it("refuses files that are not EPUBs", () => {
    expect(() => new ZipArchive(strToU8("not a zip"))).toThrow(EpubError);
    expect(() => readPackage(new ZipArchive(zipSync({ "a.txt": strToU8("hello") })))).toThrow(EpubError);
  });
});

describe("computePositions", () => {
  it("makes one position per 1024 stored bytes of each chapter", () => {
    const archive = new ZipArchive(epub3());
    const info = readPackage(archive);
    const positions = computePositions(info, archive);
    const second = Math.ceil(archive.storedSize("OEBPS/text/ch2.xhtml")! / 1024);
    expect(second).toBeGreaterThan(1);
    expect(positions).toHaveLength(1 + second);
    expect(positions[0]).toMatchObject({
      href: "OEBPS/text/ch%201.xhtml",
      title: "One",
      locations: { position: 1, progression: 0, totalProgression: 0 },
    });
    const last = positions.at(-1)!;
    expect(last.locations.position).toBe(positions.length);
    expect(last.locations.progression).toBeCloseTo((second - 1) / second);
    expect(last.locations.totalProgression).toBeCloseTo((positions.length - 1) / positions.length);
    expect(positions.map((p) => p.locations.position)).toEqual(positions.map((_, i) => i + 1));
  });
});

describe("rewriting references", () => {
  const urlFor = (path: string) => (path.includes("missing") ? undefined : `blob:${path}`);

  it("rewrites url() and @import in stylesheets", () => {
    const css = `@import "base.css"; @font-face { src: url(../fonts/a.woff2) format("woff2"), url('data:font/woff2;base64,AA') }
      body { background: url( "img/bg.png" ) } a { background: url(https://example.org/x.png) } i { mask: url(#m) }
      b { background: url(missing.png) }`;
    const out = rewriteCss(css, "OEBPS/styles/book.css", urlFor);
    expect(out).toContain('@import "blob:OEBPS/styles/base.css"');
    expect(out).toContain('url("blob:OEBPS/fonts/a.woff2")');
    expect(out).toContain('url("blob:OEBPS/styles/img/bg.png")');
    expect(out).toContain("url('data:font/woff2;base64,AA')");
    expect(out).toContain("url(https://example.org/x.png)");
    expect(out).toContain("url(#m)");
    expect(out).toContain("url(missing.png)");
  });

  it("rewrites what a chapter loads and leaves its links alone", () => {
    const html = `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:xlink="http://www.w3.org/1999/xlink"><head>
      <link rel="stylesheet" href="../styles/book.css"/><style>p { background: url(../images/p.png) }</style></head>
      <body><img src="../images/a.png" srcset="../images/a.png 1x, ../images/b.png 2x"/>
      <svg xmlns="http://www.w3.org/2000/svg"><image xlink:href="../images/c.png"/></svg>
      <a href="ch2.xhtml#x">next</a><img src="https://example.org/remote.png"/>
      <div style="background: url('../images/d.png')"></div></body></html>`;
    const out = rewriteHtml(html, "OEBPS/text/ch1.xhtml", "application/xhtml+xml", urlFor);
    expect(out).toContain('href="blob:OEBPS/styles/book.css"');
    expect(out).toContain('src="blob:OEBPS/images/a.png"');
    expect(out).toContain("blob:OEBPS/images/a.png 1x, blob:OEBPS/images/b.png 2x");
    expect(out).toContain('xlink:href="blob:OEBPS/images/c.png"');
    expect(out).toContain("blob:OEBPS/images/p.png");
    expect(out).toContain("blob:OEBPS/images/d.png");
    expect(out).toContain('href="ch2.xhtml#x"');
    expect(out).toContain('src="https://example.org/remote.png"');
  });

  it("repairs chapters that are not well-formed XML", () => {
    const out = rewriteHtml("<html><body><p>one<br><img src=a.png></body></html>", "t/c.xhtml", "application/xhtml+xml", urlFor);
    const doc = new DOMParser().parseFromString(out, "application/xhtml+xml");
    expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
    expect(doc.querySelector("img")?.getAttribute("src")).toBe("blob:t/a.png");
  });
});
