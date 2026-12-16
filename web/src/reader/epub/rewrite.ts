import { isExternal, resolvePath } from "./paths";
import { addRepairs } from "./repair";

// A chapter is shown in a frame built from a blob, which has no folder of its
// own to load its images, stylesheets and fonts from. So before a chapter or
// a stylesheet is handed over, every reference into the book is swapped for
// a blob URL of that file. This keeps the whole book in the page: nothing
// needs a service worker, so it works over plain HTTP on a home network.

/** Gives the blob URL for an archive path, or undefined if it is not in the book. */
export type UrlFor = (path: string) => string | undefined;

const skip = (reference: string) =>
  !reference || reference.startsWith("#") || reference.startsWith("data:") || isExternal(reference);

/** Rewrites `url(...)` and `@import` in a stylesheet that lives at `from`. */
export function rewriteCss(css: string, from: string, urlFor: UrlFor): string {
  const swap = (reference: string) => {
    const target = reference.trim();
    if (skip(target)) return undefined;
    return urlFor(resolvePath(from, target));
  };
  return css
    .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"']*))\s*\)/gi, (whole, a, b, c) => {
      const url = swap(a ?? b ?? c ?? "");
      return url ? `url("${url}")` : whole;
    })
    .replace(/@import\s+(?:"([^"]*)"|'([^']*)')/gi, (whole, a, b) => {
      const url = swap(a ?? b ?? "");
      return url ? `@import "${url}"` : whole;
    });
}

const XLINK = "http://www.w3.org/1999/xlink";

/**
 * Rewrites a chapter that lives at `from`, returning its new source. With
 * `repair`, the chapter also gets the rules that stop a book's own styles
 * cutting its text off (see repair.ts).
 */
export function rewriteHtml(source: string, from: string, type: string, urlFor: UrlFor, repair = false): string {
  const isXhtml = type !== "text/html";
  let doc = new DOMParser().parseFromString(source, isXhtml ? "application/xhtml+xml" : "text/html");
  if (doc.getElementsByTagName("parsererror").length > 0) {
    // Many books in the wild are not well-formed XML. The forgiving HTML
    // parser reads them, and serialising its result gives clean XHTML.
    doc = new DOMParser().parseFromString(source, "text/html");
  }

  const swap = (element: Element, name: string, namespace: string | null = null) => {
    const reference = namespace ? element.getAttributeNS(namespace, name) : element.getAttribute(name);
    if (!reference || skip(reference.trim())) return;
    const url = urlFor(resolvePath(from, reference));
    if (!url) return;
    if (namespace) element.setAttributeNS(namespace, `xlink:${name}`, url);
    else element.setAttribute(name, url);
  };

  for (const element of Array.from(doc.querySelectorAll("*"))) {
    switch (element.localName) {
      case "img":
      case "audio":
      case "video":
      case "source":
      case "track":
      case "embed":
      case "input":
        swap(element, "src");
        swap(element, "poster");
        if (element.hasAttribute("srcset")) {
          element.setAttribute("srcset", rewriteSrcset(element.getAttribute("srcset")!, from, urlFor));
        }
        break;
      case "image":
      case "use":
        swap(element, "href");
        swap(element, "href", XLINK);
        break;
      case "object":
        swap(element, "data");
        break;
      case "link":
        // Only what the page loads; links to other documents stay as they are.
        if (/stylesheet|icon/i.test(element.getAttribute("rel") ?? "")) swap(element, "href");
        break;
      case "style":
        if (element.textContent) element.textContent = rewriteCss(element.textContent, from, urlFor);
        break;
    }
    const style = element.getAttribute("style");
    if (style && style.includes("url(")) element.setAttribute("style", rewriteCss(style, from, urlFor));
  }

  if (repair) addRepairs(doc);

  if (isXhtml) return new XMLSerializer().serializeToString(doc);
  return `<!DOCTYPE html>${doc.documentElement.outerHTML}`;
}

function rewriteSrcset(srcset: string, from: string, urlFor: UrlFor): string {
  return srcset
    .split(",")
    .map((candidate) => {
      const [reference, ...descriptor] = candidate.trim().split(/\s+/);
      if (!reference || skip(reference)) return candidate;
      const url = urlFor(resolvePath(from, reference));
      return url ? [url, ...descriptor].join(" ") : candidate;
    })
    .join(", ");
}
