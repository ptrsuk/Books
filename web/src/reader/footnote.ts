// Footnotes: telling a note's number in the text from any other link, and
// finding the words of the note it leads to.

const EPUB = "http://www.idpf.org/2007/ops";
const kind = (el: Element) =>
  `${el.getAttributeNS(EPUB, "type") ?? el.getAttribute("epub:type") ?? ""} ${el.getAttribute("role") ?? ""}`.toLowerCase();

const NUMBER = /^[[({]?\s*(\d{1,4}|[ivxlc]{1,6}|[a-z])\s*[\])}]?\.?$/i;
const SYMBOL = /^[[(]?\s*[*†‡§¶‖#]{1,4}\s*[\])]?$/;
const BRACKETED = /^[[({].*[\])}]$/;

/** Whether a link is a note's mark in the text, whether or not the book says so. */
export function isNoteMark(link: Element): boolean {
  const says = kind(link);
  if (/noteref/.test(says)) return true;
  if (/backlink|referrer/.test(says)) return false;
  if (!(link.getAttribute("href") ?? "").includes("#")) return false;
  // Back from a note to its place in the text.
  if (link.closest('aside, [role="doc-footnote"], [role="doc-endnote"], [role="doc-endnotes"], nav, ol, ul, dl, table')) return false;
  const text = (link.textContent ?? "").replace(/\s+/g, " ").trim();
  if (SYMBOL.test(text)) return true;
  if (!NUMBER.test(text)) return false;
  if (BRACKETED.test(text) || link.closest("sup") || link.querySelector("sup")) return raisedOrInText(link);
  for (const el of [link, link.parentElement, link.firstElementChild]) {
    if (!el) continue;
    const align = el.ownerDocument.defaultView?.getComputedStyle(el).verticalAlign ?? "";
    if (/super|top/.test(align) || parseFloat(align) > 0) return raisedOrInText(link);
  }
  return false;
}

/** A number that starts its paragraph is the note itself, whose link leads back. */
function raisedOrInText(link: Element): boolean {
  const block = link.closest("p, div, li, td, dd, h1, h2, h3, h4, h5, h6, blockquote");
  if (!block) return true;
  const range = link.ownerDocument.createRange();
  range.setStart(block, 0);
  range.setEndBefore(link);
  return range.toString().trim() !== "";
}

const BLOCKS = "p, li, div, aside, section, dd, dt, td, tr, blockquote, h1, h2, h3, h4, h5, h6, br";
const LONGEST = 4000;

/** The words of the note with this id, a paragraph to a line; empty when it is not one: a chapter, say. */
export function noteText(doc: Document, id: string): string {
  let el: Element | null = doc.getElementById(id) ?? doc.querySelector(`a[name="${CSS.escape(id)}"]`);
  if (!el || el === doc.body) return "";
  if (/^h[1-6]$/i.test(el.localName)) return "";
  // The mark is often on the number at the start of the note, not the note.
  if (/^(a|sup|sub|span|b|i|em|strong|small|dt)$/i.test(el.localName)) {
    const around: Element | null = el.localName.toLowerCase() === "dt" ? el.nextElementSibling : el.closest("aside, li, p, dd, tr, blockquote, div");
    el = around ?? el;
  }
  if (el === doc.body || el.querySelector("h1, h2, h3")) return "";
  let text = wordsOf(el);
  // Only the number: the note follows.
  const next = el.nextElementSibling;
  if (text.length < 4 && next && !next.querySelector("h1, h2, h3")) text = wordsOf(next);
  return text.length > LONGEST ? "" : text;
}

function wordsOf(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const gone of copy.querySelectorAll("script, style")) gone.remove();
  for (const link of copy.querySelectorAll("a")) {
    const text = (link.textContent ?? "").trim();
    if (/backlink|referrer/.test(kind(link)) || /^[↩↑⏎^←\uFE0E\uFE0F\s]*$/.test(text) || /^(back|return)$/i.test(text)) link.remove();
  }
  for (const block of copy.querySelectorAll(BLOCKS)) {
    block.before("\n");
    block.after("\n");
  }
  return (copy.textContent ?? "")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .replace(/\s*[↩↑⏎]\uFE0E?\uFE0F?\s*$/, "")
    // Its own number again, which was just pressed.
    .replace(/^(?:\[\s*\w{1,4}\s*\]|\(\s*\w{1,4}\s*\)|\d{1,4}\s*[.):]?|[*†‡§¶‖]{1,4})\s+(?=\S)/, "");
}
