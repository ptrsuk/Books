import { isPicture } from "./picturepage";
import { isExternal, pathToHref, resolvePath, splitFragment, typeFromPath } from "./paths";

// Reads an EPUB's package document and table of contents and describes the
// book as a Readium Web Publication Manifest, the shape Readium's navigator
// works from. Hrefs are paths from the root of the archive, as in the
// Readium apps, so a locator saved here opens at the same place there.

/** Reads archive entries by path. */
export interface Archive {
  /** The entry's bytes, or undefined if there is no such entry. */
  read(path: string): Uint8Array | undefined;
  /** The entry's size inside the archive, as compressed. */
  storedSize(path: string): number | undefined;
}

export interface ManifestLink {
  href: string;
  type?: string;
  title?: string;
  rel?: string;
  children?: ManifestLink[];
}

export interface PackageInfo {
  /** A Readium Web Publication Manifest, as JSON. */
  manifest: {
    "@context": string;
    metadata: Record<string, unknown>;
    readingOrder: ManifestLink[];
    resources: ManifestLink[];
    toc: ManifestLink[];
  };
  /** Media types declared by the book, by archive path. */
  types: Map<string, string>;
}

export class EpubError extends Error {}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function parseXml(source: string, what: string): Document {
  const doc = new DOMParser().parseFromString(source, "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) {
    throw new EpubError(`This book's ${what} could not be read.`);
  }
  return doc;
}

/** Elements with the given local name, whatever their namespace prefix. */
const all = (root: Document | Element, name: string) =>
  Array.from(root.getElementsByTagNameNS("*", name));

const childrenNamed = (element: Element, name: string) =>
  Array.from(element.children).filter((child) => child.localName === name);

const clean = (value: string | null | undefined) => value?.replace(/\s+/g, " ").trim() ?? "";

export function readPackage(archive: Archive): PackageInfo {
  const containerBytes = archive.read("META-INF/container.xml");
  if (!containerBytes) throw new EpubError("This file is not an EPUB: it has no container.");
  const container = parseXml(text(containerBytes), "container");
  const opfPath = resolvePath("", all(container, "rootfile")[0]?.getAttribute("full-path") ?? "");
  const opfBytes = opfPath ? archive.read(opfPath) : undefined;
  if (!opfBytes) throw new EpubError("This EPUB has no package document.");
  const opf = parseXml(text(opfBytes), "package document");

  // ------------------------------------------------------------- manifest
  interface Item {
    path: string;
    type: string;
    properties: string[];
  }
  const items = new Map<string, Item>();
  const types = new Map<string, string>();
  for (const item of all(opf, "item")) {
    const id = item.getAttribute("id");
    const href = item.getAttribute("href");
    if (!id || !href || isExternal(href)) continue;
    const path = resolvePath(opfPath, href);
    const type = item.getAttribute("media-type") || typeFromPath(path);
    items.set(id, { path, type, properties: (item.getAttribute("properties") ?? "").split(/\s+/) });
    types.set(path, type);
  }

  // ---------------------------------------------------------------- spine
  const spine = all(opf, "spine")[0];
  const readingOrder: ManifestLink[] = [];
  for (const ref of spine ? all(spine, "itemref") : []) {
    const item = items.get(ref.getAttribute("idref") ?? "");
    if (!item || archive.storedSize(item.path) === undefined) continue;
    // A bare picture is shown on a page made for it (see picturepage.ts).
    readingOrder.push({ href: pathToHref(item.path), type: isPicture(item.type) ? "application/xhtml+xml" : item.type });
  }
  if (readingOrder.length === 0) throw new EpubError("This EPUB has no readable chapters.");

  const inSpine = new Set(readingOrder.map((link) => link.href));
  const cover = [...items.values()].find((item) => item.properties.includes("cover-image"));
  const resources: ManifestLink[] = [];
  for (const item of items.values()) {
    const href = pathToHref(item.path);
    if (inSpine.has(href)) continue;
    resources.push({ href, type: item.type, ...(item === cover ? { rel: "cover" } : {}) });
  }

  // ------------------------------------------------------------- metadata
  const first = (name: string) => clean(all(opf, name)[0]?.textContent);
  const authors = all(opf, "creator").map((el) => clean(el.textContent)).filter(Boolean);
  const languages = all(opf, "language").map((el) => clean(el.textContent)).filter(Boolean);
  const metas = all(opf, "meta");
  const fixed = metas.some(
    (meta) =>
      meta.getAttribute("property") === "rendition:layout" &&
      clean(meta.textContent) === "pre-paginated",
  );
  const direction = spine?.getAttribute("page-progression-direction");
  const metadata: Record<string, unknown> = {
    "@type": "http://schema.org/Book",
    conformsTo: "https://readium.org/webpub-manifest/profiles/epub",
    title: first("title") || "Untitled",
    ...(authors.length ? { author: authors } : {}),
    ...(languages.length ? { language: languages } : {}),
    ...(first("identifier") ? { identifier: first("identifier") } : {}),
    ...(direction === "rtl" || direction === "ltr" ? { readingProgression: direction } : {}),
    ...(fixed ? { layout: "fixed" } : {}),
  };

  // ---------------------------------------------------- table of contents
  let toc: ManifestLink[] = [];
  const nav = [...items.values()].find((item) => item.properties.includes("nav"));
  if (nav) toc = readNav(archive, nav.path);
  if (toc.length === 0) {
    const ncx =
      items.get(spine?.getAttribute("toc") ?? "") ??
      [...items.values()].find((item) => item.type === "application/x-dtbncx+xml");
    if (ncx) toc = readNcx(archive, ncx.path);
  }

  return {
    manifest: {
      "@context": "https://readium.org/webpub-manifest/context.jsonld",
      metadata,
      readingOrder,
      resources,
      toc,
    },
    types,
  };
}

/** A reference inside `from`, as a manifest href that keeps its fragment. */
function hrefFrom(from: string, reference: string): string | undefined {
  if (!reference || isExternal(reference)) return undefined;
  const [, fragment] = splitFragment(reference);
  const path = reference.startsWith("#") ? from : resolvePath(from, reference);
  return pathToHref(path) + (fragment ? `#${fragment}` : "");
}

/** The EPUB 3 navigation document's `toc` list. */
function readNav(archive: Archive, path: string): ManifestLink[] {
  const bytes = archive.read(path);
  if (!bytes) return [];
  let doc = new DOMParser().parseFromString(text(bytes), "application/xhtml+xml");
  if (doc.getElementsByTagName("parsererror").length > 0) {
    doc = new DOMParser().parseFromString(text(bytes), "text/html");
  }
  const navs = all(doc, "nav");
  const tocNav =
    navs.find((nav) =>
      [...nav.attributes].some((a) => a.localName === "type" && a.value.split(/\s+/).includes("toc")),
    ) ?? navs[0];
  const list = tocNav && childrenNamed(tocNav, "ol")[0];
  if (!list) return [];

  const readList = (ol: Element): ManifestLink[] => {
    const links: ManifestLink[] = [];
    for (const li of childrenNamed(ol, "li")) {
      const label = childrenNamed(li, "a")[0] ?? childrenNamed(li, "span")[0];
      const nested = childrenNamed(li, "ol")[0];
      const children = nested ? readList(nested) : [];
      const href = hrefFrom(path, label?.getAttribute("href") ?? "");
      const title = clean(label?.textContent);
      // A heading without a link of its own points at its first entry.
      const target = href ?? children[0]?.href;
      if (!target) continue;
      links.push({ href: target, title: title || undefined, ...(children.length ? { children } : {}) });
    }
    return links;
  };
  return readList(list);
}

/** The EPUB 2 table of contents. */
function readNcx(archive: Archive, path: string): ManifestLink[] {
  const bytes = archive.read(path);
  if (!bytes) return [];
  let doc: Document;
  try {
    doc = parseXml(text(bytes), "table of contents");
  } catch {
    return [];
  }
  const map = all(doc, "navMap")[0];
  if (!map) return [];
  const readPoints = (parent: Element): ManifestLink[] => {
    const links: ManifestLink[] = [];
    for (const point of childrenNamed(parent, "navPoint")) {
      const label = childrenNamed(point, "navLabel")[0];
      const src = childrenNamed(point, "content")[0]?.getAttribute("src") ?? "";
      const children = readPoints(point);
      const href = hrefFrom(path, src) ?? children[0]?.href;
      if (!href) continue;
      links.push({
        href,
        title: clean(label?.textContent) || undefined,
        ...(children.length ? { children } : {}),
      });
    }
    return links;
  };
  return readPoints(map);
}

export interface PositionJson {
  href: string;
  type: string;
  title?: string;
  locations: { progression: number; position: number; totalProgression: number };
}

const POSITION_LENGTH = 1024;

/**
 * The book's positions: stable, numbered stops that mean the same thing on
 * every device. This follows the Readium apps' rule for reflowable books, one
 * position per 1024 bytes of each chapter as stored in the archive, so that
 * "position 212" here is position 212 in the iPhone app. Fixed-layout books
 * get one position per page.
 */
export function computePositions(info: PackageInfo, archive: Archive): PositionJson[] {
  const fixed = info.manifest.metadata.layout === "fixed";
  const titles = new Map<string, string>();
  const collect = (links: ManifestLink[]) => {
    for (const link of links) {
      const [path] = splitFragment(link.href);
      if (link.title && !titles.has(path)) titles.set(path, link.title);
      if (link.children) collect(link.children);
    }
  };
  collect(info.manifest.toc);

  const positions: PositionJson[] = [];
  let title: string | undefined;
  for (const link of info.manifest.readingOrder) {
    const path = resolvePath("", link.href);
    const size = archive.storedSize(path) ?? 0;
    const count = fixed ? 1 : Math.max(1, Math.ceil(size / POSITION_LENGTH));
    title = titles.get(link.href) ?? title;
    for (let i = 0; i < count; i++) {
      positions.push({
        href: link.href,
        type: link.type ?? "application/xhtml+xml",
        ...(title ? { title } : {}),
        locations: { progression: i / count, position: positions.length + 1, totalProgression: 0 },
      });
    }
  }
  positions.forEach((position, index) => {
    position.locations.totalProgression = index / positions.length;
  });
  return positions;
}
