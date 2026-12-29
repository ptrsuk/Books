import { noteText } from "../footnote";
import { Link, Locator, Manifest, Publication, Resource, type Fetcher } from "@readium/shared";
import { unzipSync } from "fflate";
import { computePositions, EpubError, readPackage, type Archive, type PackageInfo } from "./package";
import { hrefToPath, typeFromPath } from "./paths";
import { isPicture, picturePage } from "./picturepage";
import { headingsIn } from "../headings";
import { offsetOf, offsetsOf, textLength, textOf } from "./sentence";
import { rewriteCss, rewriteHtml } from "./rewrite";

/** A zip archive held in memory; entries are unpacked one at a time, on demand. */
export class ZipArchive implements Archive {
  private sizes = new Map<string, number>();

  constructor(private readonly bytes: Uint8Array) {
    try {
      unzipSync(bytes, {
        filter: (file) => {
          this.sizes.set(file.name, file.size);
          return false;
        },
      });
    } catch {
      throw new EpubError("This file is not an EPUB: it is not a zip archive.");
    }
  }

  read(path: string): Uint8Array | undefined {
    if (!this.sizes.has(path)) return undefined;
    try {
      return unzipSync(this.bytes, { filter: (file) => file.name === path })[path];
    } catch {
      return undefined;
    }
  }

  storedSize(path: string): number | undefined {
    return this.sizes.get(path);
  }
}

class BookResource extends Resource {
  constructor(
    private readonly resourceLink: Link,
    private readonly load: () => Uint8Array | undefined | Promise<Uint8Array | undefined>,
  ) {
    super();
  }
  link = () => Promise.resolve(this.resourceLink);
  length = async () => (await this.load())?.length;
  read = async () => this.load();
  close() {}
}

/** Serves a book's files to Readium, with references rewritten to blob URLs. */
class BookFetcher implements Fetcher {
  private urls = new Map<string, string | undefined>();
  /** Styles for the head of every chapter, asked for as it is opened. */
  dress: (() => Promise<string>) | null = null;

  constructor(
    private readonly archive: Archive,
    private readonly info: PackageInfo,
    private readonly manifest: Manifest,
  ) {}

  links(): Link[] {
    return [...this.manifest.readingOrder.items, ...(this.manifest.resources?.items ?? [])];
  }

  private typeOf(path: string): string {
    return this.info.types.get(path) ?? typeFromPath(path);
  }

  /** The file at `path` as the browser should receive it. */
  private content(path: string): Uint8Array | undefined {
    const bytes = this.archive.read(path);
    if (!bytes) return undefined;
    const type = this.typeOf(path);
    if (type === "text/css") {
      return new TextEncoder().encode(rewriteCss(new TextDecoder().decode(bytes), path, this.urlFor));
    }
    if (type === "application/xhtml+xml" || type === "text/html") {
      const source = new TextDecoder().decode(bytes);
      return new TextEncoder().encode(rewriteHtml(source, path, type, this.urlFor, this.info.manifest.metadata.layout !== "fixed"));
    }
    return bytes;
  }

  /** The page made for a picture that is itself a page of the book. */
  private picture(path: string): Uint8Array | undefined {
    const bytes = this.archive.read(path);
    if (!bytes) return undefined;
    const type = this.typeOf(path);
    const drawing = /svg/i.test(type);
    const page = picturePage(bytes, type, drawing ? undefined : this.urlFor(path));
    return new TextEncoder().encode(drawing ? rewriteHtml(page, path, "application/xhtml+xml", this.urlFor) : page);
  }

  /** A blob URL for a file of the book, made on first use. */
  private urlFor = (path: string): string | undefined => {
    if (this.urls.has(path)) return this.urls.get(path);
    // Reserve the entry first, so stylesheets that import each other in a
    // circle stop here instead of recursing for ever.
    this.urls.set(path, undefined);
    const bytes = this.content(path);
    if (!bytes) return undefined;
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: this.typeOf(path) }));
    this.urls.set(path, url);
    return url;
  };

  get(link: Link): Resource {
    const path = hrefToPath(link.href);
    const known = this.manifest.linkWithHref(link.href.split("#")[0]!) ?? link;
    const typed = known.type ? known : new Link({ href: known.href, type: this.typeOf(path) });
    const pages = isPicture(this.typeOf(path)) && this.manifest.readingOrder.items.some((page) => hrefToPath(page.href) === path);
    if (pages) return new BookResource(typed, () => this.picture(path));
    const chapter = /html/.test(this.typeOf(path)) && this.info.manifest.metadata.layout !== "fixed";
    return new BookResource(typed, () => (chapter ? this.dressed(path) : this.content(path)));
  }

  /** A chapter with the reader's own styles in it from the start: put in later, each has it all laid out anew. */
  private async dressed(path: string): Promise<Uint8Array | undefined> {
    const styles = await this.dress?.().catch(() => "");
    const bytes = this.content(path);
    if (!bytes || !styles) return bytes;
    const text = new TextDecoder().decode(bytes);
    const end = text.search(/<\/head\s*>/i);
    return end < 0 ? bytes : new TextEncoder().encode(text.slice(0, end) + styles + text.slice(end));
  }

  close() {
    for (const url of this.urls.values()) if (url) URL.revokeObjectURL(url);
    this.urls.clear();
  }
}

export interface TocEntry {
  title: string;
  href: string;
  level: number;
  /** Characters into the chapter's text, for an entry worked out from the book's headings. */
  offset?: number;
}

export interface OpenBook {
  publication: Publication;
  positions: Locator[];
  toc: TocEntry[];
  /** The readable text of a chapter, as the page shows it, for searching. */
  text(href: string): string;
  /** The text of a chapter for a voice to read out, a character for each offset of sentence.ts. */
  spoken(href: string): string;
  /** How much text a chapter holds, counted as in sentence.ts. */
  size(href: string): number;
  /** How far into a chapter's text the element with this id is; 0 when there is none. */
  offsetOfId(href: string, id: string): number;
  /** The words of the footnote with this id in a file of the book; empty when it is not one. */
  note(href: string, id: string): string;
  /** Has styles, as elements (sheet.ts), put in the head of every chapter opened from now on. */
  dress(styles: () => Promise<string>): void;
  /** Frees the blob URLs made for this book. */
  close(): void;
}

/** Opens an EPUB from its bytes. Throws `EpubError` with a message for the reader. */
export function openEpub(bytes: Uint8Array): OpenBook {
  const archive = new ZipArchive(bytes);
  const info = readPackage(archive);
  const manifest = Manifest.deserialize(info.manifest);
  if (!manifest) throw new EpubError("This book's contents could not be understood.");
  const fetcher = new BookFetcher(archive, info, manifest);
  const publication = new Publication({ manifest, fetcher });
  const positions = computePositions(info, archive)
    .map((position) => Locator.deserialize(position))
    .filter((locator): locator is Locator => locator !== undefined);

  const toc: TocEntry[] = [];
  const flatten = (links: PackageInfo["manifest"]["toc"], level: number) => {
    for (const link of links) {
      toc.push({ title: link.title ?? "Untitled", href: link.href, level });
      if (link.children) flatten(link.children, level + 1);
    }
  };
  flatten(info.manifest.toc, 0);

  /** A chapter as the book holds it; for a picture that is a page, only a drawing has words. */
  const chapter = (href: string): Uint8Array | undefined => {
    const path = hrefToPath(href);
    const type = info.types.get(path) ?? "";
    const bytes = archive.read(path);
    if (!bytes || !isPicture(type)) return bytes;
    return new TextEncoder().encode(picturePage(/svg/i.test(type) ? bytes : new Uint8Array(), type, undefined));
  };

  const texts = new Map<string, string>();
  const text = (href: string): string => {
    let found = texts.get(href);
    if (found === undefined) {
      const bytes = chapter(href);
      found = bytes ? chapterText(new TextDecoder().decode(bytes)) : "";
      texts.set(href, found);
    }
    return found;
  };

  const note = (href: string, id: string): string => {
    const bytes = chapter(href);
    return bytes ? noteText(parseChapter(new TextDecoder().decode(bytes)), id) : "";
  };

  const spoken = (href: string): string => {
    const bytes = chapter(href);
    const body = bytes && parseChapter(new TextDecoder().decode(bytes)).body;
    return body ? textOf(body) : "";
  };

  const sizes = new Map<string, number>();
  const size = (href: string): number => {
    let found = sizes.get(href);
    if (found === undefined) {
      const bytes = chapter(href);
      const body = bytes && parseChapter(new TextDecoder().decode(bytes)).body;
      found = body ? textLength(body) : 0;
      sizes.set(href, found);
    }
    return found;
  };

  const ids = new Map<string, Map<string, number>>();
  const offsetOfId = (href: string, id: string): number => {
    let found = ids.get(href);
    if (!found) {
      // Every entry of the contents that points into this file at once, as reading a file is the slow part.
      const bytes = chapter(href);
      const body = bytes ? parseChapter(new TextDecoder().decode(bytes)).body : null;
      const wanted = new Set(toc.flatMap((entry) => (entry.href.startsWith(`${href}#`) ? [entry.href.slice(href.length + 1)] : [])));
      found = body ? offsetsOf(body, wanted) : new Map();
      ids.set(href, found);
    }
    return found.get(id) ?? 0;
  };

  // No contents worth the name: make one from the headings in the text.
  if (toc.length < 2) {
    const found = headingToc(
      publication.readingOrder.items.map((link) => link.href.split("#")[0]!),
      (href) => {
        const bytes = chapter(href);
        const body = bytes ? parseChapter(new TextDecoder().decode(bytes)).body : null;
        if (body) sizes.set(href, textLength(body));
        return body;
      },
    );
    if (found.length > toc.length) toc.splice(0, toc.length, ...found);
  }

  return { publication, positions, toc, text, spoken, size, offsetOfId, note, dress: (styles) => void (fetcher.dress = styles), close: () => fetcher.close() };
}

/** A table of contents from the headings in the chapters. */
export function headingToc(hrefs: string[], read: (href: string) => Element | null): TocEntry[] {
  const found = hrefs.flatMap((href) => {
    const body = read(href);
    return body ? headingsIn(body).map(({ title, level, element }) => ({ title, level, href, offset: offsetOf(body, element) })) : [];
  });
  // The highest kind of heading in the book is its first level, whichever tag it uses.
  const top = Math.min(...found.map((each) => each.level));
  return found.map((each) => ({ ...each, level: each.level - top }));
}

function parseChapter(source: string): Document {
  let doc = new DOMParser().parseFromString(source, "application/xhtml+xml");
  if (doc.getElementsByTagName("parsererror").length > 0 || !doc.body) {
    doc = new DOMParser().parseFromString(source, "text/html");
  }
  return doc;
}

/** The text inside a chapter's body, the same string the page's own text search sees. */
export function chapterText(source: string): string {
  return parseChapter(source).body?.textContent ?? "";
}
