"""The words of a PDF, page by page, for lining it up with its audiobook.

A PDF has no chapters of flowing text, so each page counts as one
`Resource`, called `page=12`, and carries where its lines are on the page:
that is what lets an app mark the sentence being spoken. Needs pypdfium2.
"""

from __future__ import annotations

import re

from align import Resource

# What a hyphen at the end of a line comes out as: PDFium has marks of its own
# for one it takes for a word broken in two.
_HYPHENS = "-\u00ad\u2010\x02\ufffe"

# Fewer words than this in a whole book means the pages are pictures.
_FEWEST_WORDS = 50


class NoText(RuntimeError):
    """The PDF holds pictures of pages and no words."""


def _lines(page) -> list[tuple[str, tuple[float, float, float, float]]]:
    """The lines of a page, each with its box (left, bottom, right, top)."""
    import pypdfium2.raw as raw

    text = page.get_textpage()
    lines, letters, box = [], [], None

    def close():
        nonlocal letters, box
        line = re.sub(r"\s+", " ", "".join(letters)).strip()
        if line and box:
            lines.append((line, tuple(box)))
        letters, box = [], None

    try:
        for index in range(text.count_chars()):
            code = raw.FPDFText_GetUnicode(text, index)
            if code in (10, 13):
                close()
                continue
            letter = chr(code) if 0 < code < 0x110000 and not 0xD800 <= code < 0xE000 else ""
            letters.append(letter)
            if not letter.strip():
                continue
            left, bottom, right, top = text.get_charbox(index)
            if right <= left or top <= bottom:
                continue
            if box is None:
                box = [left, bottom, right, top]
            else:
                box = [min(box[0], left), min(box[1], bottom), max(box[2], right), max(box[3], top)]
        close()
    finally:
        text.close()
    return lines


def _place(box, crop, turned: int) -> list[float]:
    """A box as fractions of the page as it is shown, from its top left."""
    left, bottom, right, top = crop
    width, height = max(1e-6, right - left), max(1e-6, top - bottom)
    x0, x1 = (box[0] - left) / width, (box[2] - left) / width
    y0, y1 = 1 - (box[3] - bottom) / height, 1 - (box[1] - bottom) / height
    if turned == 90:
        x0, y0, x1, y1 = 1 - y1, x0, 1 - y0, x1
    elif turned == 180:
        x0, y0, x1, y1 = 1 - x1, 1 - y1, 1 - x0, 1 - y0
    elif turned == 270:
        x0, y0, x1, y1 = y0, 1 - x1, y1, 1 - x0
    x0, y0 = max(0.0, x0), max(0.0, y0)
    return [round(v, 4) for v in (x0, y0, min(1.0, x1) - x0, min(1.0, y1) - y0)]


def flow(lines: list[tuple[str, tuple]]) -> tuple[str, list[int]]:
    """One running text out of a page's lines, and where each line starts in
    it. Words broken over two lines are put together; a line that stops well
    short of the margin, or has a gap under it, ends its paragraph."""
    text, starts = "", []
    margin = max((box[2] for _, box in lines), default=0)
    edge = min((box[0] for _, box in lines), default=0)
    for index, (line, box) in enumerate(lines):
        starts.append(len(text))
        after = lines[index + 1] if index + 1 < len(lines) else None
        if after and len(line) > 1 and line[-1] in _HYPHENS and line[-2].isalpha() and after[0][:1].islower():
            text += line[:-1]
            continue
        text += line.replace("\x02", "-").replace("\ufffe", "-")
        if after:
            short = box[2] < edge + 0.75 * (margin - edge)
            gap = box[1] - after[1][3] > 1.2 * (box[3] - box[1])
            text += "\n" if short or gap else " "
    return text, starts


def read_pdf(data: bytes) -> list[Resource]:
    """The pages of a PDF as plain text."""
    import pypdfium2

    pages: list[Resource] = []
    words = 0
    document = pypdfium2.PdfDocument(data)
    try:
        for index in range(len(document)):
            page = document[index]
            try:
                lines = _lines(page)
                crop, turned = page.get_cropbox(), page.get_rotation()
            finally:
                page.close()
            text, starts = flow(lines)
            words += len(text.split())
            pages.append(Resource(
                f"page={index + 1}", text,
                [[start, *_place(box, crop, turned)] for start, (_, box) in zip(starts, lines)],
            ))
    finally:
        document.close()
    if words < _FEWEST_WORDS:
        raise NoText("this PDF holds pictures of its pages and no text, so there is nothing to match the audiobook with")
    return pages
