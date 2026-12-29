const addresses = new Map<string, string>();

/**
 * Styles of the reader's own as a link for the head of a chapter that has not been
 * opened yet. Readium gives a chapter its plain look only when the book brings no
 * styles, and takes any style element, or a link that says "stylesheet" and nothing
 * more, for the book's. The second word keeps it from taking this for one.
 */
export function sheetLink(mark: string, value: string, css: string): string {
  let address = addresses.get(css);
  if (!address) {
    address = URL.createObjectURL(new Blob([css], { type: "text/css" }));
    addresses.set(css, address);
  }
  return `<link rel="stylesheet earmark" type="text/css" ${mark}="${value.replace(/[&<"]/g, "")}" href="${address}"/>`;
}
