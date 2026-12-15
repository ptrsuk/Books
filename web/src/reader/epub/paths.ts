// Paths inside an EPUB. Archive entries are named with plain text
// ("OEBPS/My chapter.xhtml"); references inside the book are URLs
// ("My%20chapter.xhtml#part2"), relative to the file that holds them.

/** Splits a reference into its path and its `#fragment` (without the `#`). */
export function splitFragment(href: string): [path: string, fragment: string | undefined] {
  const hash = href.indexOf("#");
  return hash < 0 ? [href, undefined] : [href.slice(0, hash), href.slice(hash + 1)];
}

/** True for references that do not point into the archive. */
export function isExternal(href: string): boolean {
  return /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(href.trim());
}

export function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The folder of an archive path, with a trailing slash, or "" at the root. */
export function folderOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash + 1);
}

/**
 * Resolves a reference found in the archive file `from` to an archive path.
 * Query strings and fragments are dropped; `..` never climbs out of the root.
 */
export function resolvePath(from: string, href: string): string {
  const [withQuery] = splitFragment(href.trim());
  const reference = safeDecode((withQuery.split("?")[0] ?? "").replace(/\\/g, "/"));
  const parts = reference.startsWith("/") ? [] : folderOf(from).split("/").filter(Boolean);
  for (const part of reference.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

/** An archive path as the URL used for hrefs in the manifest and in locators. */
export function pathToHref(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** The archive path an href points at. */
export function hrefToPath(href: string): string {
  return resolvePath("", href);
}

const TYPES: Record<string, string> = {
  xhtml: "application/xhtml+xml",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  mp4: "video/mp4",
  ncx: "application/x-dtbncx+xml",
  xml: "application/xml",
  json: "application/json",
};

export function typeFromPath(path: string): string {
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return TYPES[extension] ?? "application/octet-stream";
}
