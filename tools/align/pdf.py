"""The words of a PDF, page by page, for lining it up with its audiobook.

A PDF has no chapters of flowing text, so each page counts as one
`Resource`, called `page=12`, and carries where its lines are on the page:
that is what lets an app mark the sentence being spoken. Needs pypdfium2.

A scanned book has pictures of its pages and no words. Those are read off
the pictures with Tesseract, where it is installed.
"""

from __future__ import annotations

import csv
import io
import os
import re
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor

from align import Resource

# What a hyphen at the end of a line comes out as: PDFium has marks of its own
# for one it takes for a word broken in two.
_HYPHENS = "-\u00ad\u2010\x02\ufffe"

# Fewer words than this in a whole book means the pages are pictures.
_FEWEST_WORDS = 50


# A page is drawn this many points long before its words are read: about 200
# dots to the inch for a page of a book, more for two pages side by side.
_LONG_SIDE, _LONG_SIDE_WIDE = 2400, 3200

# Tesseract says how sure it is of a word, up to 100. Below this it is mostly
# dirt on the paper and bits of drawings.
_LEAST_SURE = 30

# A page that takes longer than this is no page of text.
_PAGE_SECONDS = 180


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


def can_read_pictures() -> bool:
    """Whether the program that reads words off pictures is installed."""
    return shutil.which("tesseract") is not None


def is_scan(data: bytes) -> bool:
    """Whether most pages show something but have no words of their own. A
    scan may well have a page or two of real text put in front."""
    import pypdfium2

    document = pypdfium2.PdfDocument(data)
    try:
        return len(_pictures(document)) * 2 > len(document)
    finally:
        document.close()


def _pictures(document) -> list[int]:
    """The pages with something on them and no words."""
    found = []
    for index in range(len(document)):
        page = document[index]
        try:
            if next(iter(page.get_objects(max_depth=1)), None) is not None and not _lines(page):
                found.append(index)
        finally:
            page.close()
    return found


def lines_from_tsv(tsv: str, width: int, height: int) -> list[list]:
    """Tesseract's table of words as lines: `[text, x, y, width, height]`, in
    fractions of the page from its top left."""
    lines: dict[tuple, list] = {}
    for row in csv.DictReader(io.StringIO(tsv), delimiter="\t", quoting=csv.QUOTE_NONE):
        try:
            word = (row["text"] or "").strip()
            if row["level"] != "5" or not word or float(row["conf"]) < _LEAST_SURE:
                continue
            x, y, w, h = (int(row[k]) for k in ("left", "top", "width", "height"))
        except (KeyError, TypeError, ValueError):
            continue
        key = (row["block_num"], row["par_num"], row["line_num"])
        line = lines.setdefault(key, [[], x, y, x + w, y + h])
        line[0].append(word)
        line[1:] = [min(line[1], x), min(line[2], y), max(line[3], x + w), max(line[4], y + h)]
    out = []
    for words, x0, y0, x1, y1 in lines.values():
        text = " ".join(words)
        if any(letter.isalnum() for letter in text):
            out.append([
                text, round(x0 / width, 4), round(y0 / height, 4),
                round((x1 - x0) / width, 4), round((y1 - y0) / height, 4),
            ])
    return out


def _read_picture(picture: bytes, width: int, height: int, languages: str) -> list[list]:
    done = subprocess.run(
        ["tesseract", "stdin", "stdout", "-l", languages, "tsv"],
        input=picture, capture_output=True, timeout=_PAGE_SECONDS,
        # Pages are read side by side instead, which is a good deal quicker.
        env={**os.environ, "OMP_THREAD_LIMIT": "1"},
    )
    if done.returncode != 0:
        raise RuntimeError("tesseract: " + done.stderr.decode(errors="replace").strip()[-300:])
    return lines_from_tsv(done.stdout.decode("utf-8", "replace"), width, height)


def _draw(page) -> tuple[bytes, int, int]:
    """A page as a grey picture (PGM), the right way up."""
    width, height = page.get_size()
    long_side = _LONG_SIDE_WIDE if width > height else _LONG_SIDE
    bitmap = page.render(scale=long_side / max(width, height, 1), grayscale=True)
    try:
        raw, row = bytes(bitmap.buffer), bitmap.stride
        if row != bitmap.width:
            raw = b"".join(raw[n * row : n * row + bitmap.width] for n in range(bitmap.height))
        return b"P5 %d %d 255\n" % (bitmap.width, bitmap.height) + raw, bitmap.width, bitmap.height
    finally:
        bitmap.close()


def read_scan(data: bytes, threads: int = 1, languages: str = "eng", tick=lambda done, of: None) -> list[dict]:
    """The words of the pages that are only pictures: for each such page with
    any, `{"page": 12, "lines": [[text, x, y, width, height], ...]}`."""
    import pypdfium2

    found = []
    document = pypdfium2.PdfDocument(data)
    try:
        wanted = _pictures(document)
        with ThreadPoolExecutor(threads) as pool:
            # A handful at a time: a drawn page is several megabytes. The
            # drawing itself cannot be shared out, PDFium does one at a time.
            for start in range(0, len(wanted), threads * 2):
                batch = []
                for index in wanted[start : start + threads * 2]:
                    page = document[index]
                    try:
                        batch.append((index + 1, pool.submit(_read_picture, *_draw(page), languages)))
                    finally:
                        page.close()
                for number, reading in batch:
                    try:
                        lines = reading.result()
                    except subprocess.TimeoutExpired:
                        continue
                    if lines:
                        found.append({"page": number, "lines": lines})
                tick(min(len(wanted), start + threads * 2), len(wanted))
    finally:
        document.close()
    return found


def read_pdf(data: bytes, scan: list[dict] | None = None) -> list[Resource]:
    """The pages of a PDF as plain text. `scan` has the words of pages that
    have none of their own, from `read_scan`."""
    read = {page["page"]: page["lines"] for page in scan or []}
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
            if not lines and index + 1 in read:
                lines = [(text, (x, 1 - y - h, x + w, 1 - y)) for text, x, y, w, h in read[index + 1]]
                crop, turned = (0, 0, 1, 1), 0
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
