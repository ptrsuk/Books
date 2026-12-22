#!/usr/bin/env python3
"""Make a small sample library to try a new Earmark server with.

Everything in it is in the public domain or freely shared, and comes from the
sample files the EPUB standards body publishes on GitHub:

    Herman Melville/Moby-Dick/           the whole novel as an EPUB, and the
                                         first two chapters as an audiobook
                                         (LibriVox, read by Stewart Wills)
    Herman Melville/Moby-Dick, Chapters 1 and 2/
                                         the same two chapters as a PDF
    T.S. Eliot/The Waste Land/           a short EPUB with poetry layout
    Charles Madison Curry/Children's Literature/
                                         a long EPUB with a deep contents list

The Moby-Dick EPUB carries hand-made timings for its narration. Given a
server, this script also stores them as the map that lets the apps switch
between reading and listening at the same sentence, so that can be tried
without running the aligner.

    python3 make.py --out /path/to/library/Sample
    python3 make.py --out /path/to/library/Sample --server http://nas:8080 --user admin

Standard library only; Python 3.11 or newer.
"""

from __future__ import annotations

import argparse
import getpass
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "align"))
import align  # noqa: E402

SOURCE = "https://github.com/IDPF/epub3-samples/releases/download/20230704/"
# name on the release page: (size, SHA-256, where it goes)
FILES = {
    "moby-dick-mo.epub": (
        10627796,
        "749a9de094c26bc79351722a2bf320845dc5f6af2d5bf41a96d720d723b29a4c",
        "Herman Melville/Moby-Dick/Moby-Dick.epub",
    ),
    "wasteland.epub": (
        101904,
        "1653b9fbe225b89a008f980744d6b89940504a4533b9036821f9d99daf8f6c9c",
        "T.S. Eliot/The Waste Land/The Waste Land.epub",
    ),
    "childrens-literature.epub": (
        161291,
        "191d14d07bcaefde647e494256f73d789f265c8edc46c404320641b23c86b76a",
        "Charles Madison Curry/Children's Literature/Children's Literature.epub",
    ),
}
MOBY = "Herman Melville/Moby-Dick/Moby-Dick.epub"
MOBY_AUDIO = "Herman Melville/Moby-Dick/Moby-Dick.m4b"
MOBY_PDF = "Herman Melville/Moby-Dick, Chapters 1 and 2/Moby-Dick, Chapters 1 and 2.pdf"
MAP_FILE = "moby-dick-alignment.json"


def say(text: str) -> None:
    print(text, file=sys.stderr, flush=True)


def put(dest: Path, data: bytes) -> None:
    """Write a file unless it is already there, so a second run changes nothing."""
    if dest.exists() and dest.read_bytes() == data:
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)


# ----------------------------------------------------------------- download


def fetch(name: str, dest: Path) -> None:
    size, digest, _ = FILES[name]
    if dest.exists() and hashlib.sha256(dest.read_bytes()).hexdigest() == digest:
        say(f"  have {dest.name}")
        return
    say(f"  downloading {name} ({size / 1e6:.1f} MB)")
    request = urllib.request.Request(SOURCE + name, headers={"User-Agent": "books-demo-library"})
    with urllib.request.urlopen(request, timeout=120) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest() != digest:
        raise SystemExit(f"{name} is not the file this script expects (its checksum differs)")
    dest.parent.mkdir(parents=True, exist_ok=True)
    partial = dest.with_name("." + dest.name + ".part")
    partial.write_bytes(data)
    partial.replace(dest)


# ---------------------------------------------------------------------- PDF


def _pdf_text(text: str) -> bytes:
    """A PDF string in the standard Latin encoding."""
    swaps = {"—": "--", "–": "-", "‘": "'", "’": "'", "“": '"',
             "”": '"', "…": "...", " ": " "}
    for old, new in swaps.items():
        text = text.replace(old, new)
    raw = text.encode("latin-1", errors="replace")
    return b"(" + raw.replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)") + b")"


def _wrap(paragraph: str, width: int) -> list[str]:
    lines, line = [], ""
    for word in paragraph.split():
        if line and len(line) + 1 + len(word) > width:
            lines.append(line)
            line = word
        else:
            line = f"{line} {word}".strip()
    return lines + [line] if line else lines


def write_pdf(dest: Path, title: str, author: str, chapters: list[tuple[str, list[str]]]) -> int:
    """A plain typeset PDF: a title page, then each chapter on fresh pages.
    Returns the number of pages."""
    width, height, margin, size, leading = 420, 595, 54, 10, 14
    per_line = int((width - 2 * margin) / (size * 0.6))  # Courier is 0.6 em wide
    per_page = int((height - 2 * margin) / leading)

    pages: list[list[tuple[str, str]]] = [  # (font, text) per line
        [("", "")] * 10 + [("B", title), ("", ""), ("R", author)]
    ]
    for heading, paragraphs in chapters:
        page: list[tuple[str, str]] = [("B", heading), ("", "")]
        for paragraph in paragraphs:
            for number, line in enumerate(_wrap(paragraph, per_line - 2)):
                if len(page) >= per_page:
                    pages.append(page)
                    page = []
                page.append(("R", ("  " if number == 0 else "") + line))
            if len(page) < per_page:
                page.append(("", ""))
        pages.append(page)

    objects: list[bytes] = []

    def add(body: bytes) -> int:
        objects.append(body)
        return len(objects)

    catalog, tree = add(b""), add(b"")
    regular = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>")
    bold = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>")
    kids = []
    for number, page in enumerate(pages):
        ops = [b"BT", f"{leading} TL".encode(), f"{margin} {height - margin - size} Td".encode()]
        for font, text in page:
            if text:
                ops.append(f"/{'F2' if font == 'B' else 'F1'} {size} Tf".encode())
                ops.append(_pdf_text(text) + b" Tj")
            ops.append(b"T*")
        ops.append(b"ET")
        if number:
            label = str(number)
            x = width / 2 - len(label) * size * 0.3
            ops += [b"BT", f"/F1 {size} Tf".encode(), f"{x:.0f} {margin - 24} Td".encode(),
                    _pdf_text(label) + b" Tj", b"ET"]
        stream = b"\n".join(ops)
        content = add(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream")
        kids.append(add(
            b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 %d %d] /Contents %d 0 R "
            b"/Resources << /Font << /F1 %d 0 R /F2 %d 0 R >> >> >>"
            % (tree, width, height, content, regular, bold)
        ))
    objects[catalog - 1] = b"<< /Type /Catalog /Pages %d 0 R >>" % tree
    objects[tree - 1] = b"<< /Type /Pages /Count %d /Kids [%s] >>" % (
        len(kids), b" ".join(b"%d 0 R" % kid for kid in kids))
    info = add(b"<< /Title " + _pdf_text(title) + b" /Author " + _pdf_text(author)
               + b" /Producer (Earmark demo library) >>")

    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % number + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    out += b"".join(b"%010d 00000 n \n" % offset for offset in offsets)
    out += b"trailer\n<< /Size %d /Root %d 0 R /Info %d 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (
        len(objects) + 1, catalog, info, xref)
    put(dest, bytes(out))
    return len(pages)


# ------------------------------------------------------------------- server


class Server:
    def __init__(self, address: str):
        self.address = address.rstrip("/")
        self.token = ""

    def call(self, method: str, path: str, body=None):
        headers = {"Content-Type": "application/json"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        request = urllib.request.Request(
            self.address + path, method=method, headers=headers,
            data=None if body is None else json.dumps(body).encode(),
        )
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                data = response.read()
        except urllib.error.HTTPError as error:
            detail = error.read().decode(errors="replace")
            try:
                detail = json.loads(detail)["error"]["message"]
            except (ValueError, KeyError, TypeError):
                pass
            raise SystemExit(f"the server refused {method} {path}: {detail or error}") from None
        except urllib.error.URLError as error:
            raise SystemExit(f"cannot reach {self.address}: {error.reason}") from None
        return json.loads(data) if data else None

    def sign_in(self, user: str, password: str) -> None:
        self.token = self.call("POST", "/api/auth/login", {
            "username": user, "password": password, "device_name": "Sample library script",
        })["token"]

    def sign_out(self) -> None:
        self.call("POST", "/api/auth/logout")

    def scan(self, wait_seconds: int = 300) -> None:
        before = (self.call("GET", "/api/library/scan") or {}).get("last_finished_at") or 0
        self.call("POST", "/api/library/scan")
        deadline = time.monotonic() + wait_seconds
        while time.monotonic() < deadline:
            time.sleep(1)
            status = self.call("GET", "/api/library/scan")
            if not status["running"] and (status.get("last_finished_at") or 0) > before:
                return
        raise SystemExit("the scan did not finish in time; run this again later")

    def moby_dick(self):
        """The EPUB and audiobook editions of the sample, wherever they were filed."""
        works = self.call("GET", "/api/works?" + urllib.parse.urlencode({"q": "Moby", "limit": 200}))
        epub = audio = None
        for work in works["works"]:
            if not any("melville" in a.lower() for a in work["authors"]):
                continue
            for edition in work["editions"]:
                if edition["kind"] == "epub" and edition["size"] == FILES["moby-dick-mo.epub"][0]:
                    epub = (work["id"], edition["id"])
                # The narration is 24 minutes long.
                if edition["kind"] == "audio" and 1_400_000 < (edition.get("duration_ms") or 0) < 1_480_000:
                    audio = (work["id"], edition["id"])
        return epub, audio


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__.split("\n\n")[0], formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="\n".join(__doc__.split("\n")[2:]),
    )
    parser.add_argument("--out", required=True, type=Path,
                        help="where to put the books: a folder inside your library")
    parser.add_argument("--server", help="address of the server, to scan and store the read-and-listen map")
    parser.add_argument("--user", help="an administrator on that server")
    parser.add_argument("--password", help="their password (or set BOOKS_PASSWORD; asked for otherwise)")
    args = parser.parse_args(argv)
    out: Path = args.out

    say("Earmark")
    for name, (_, _, place) in FILES.items():
        fetch(name, out / place)

    say("Audiobook")
    map_, audio_files = align.read_media_overlays(out / MOBY)
    with zipfile.ZipFile(out / MOBY) as archive:
        narration = archive.read(audio_files[0])
    put(out / MOBY_AUDIO, narration)
    say(f"  {MOBY_AUDIO} ({len(narration) / 1e6:.1f} MB, taken from inside the EPUB)")

    say("PDF")
    chapters = []
    with zipfile.ZipFile(out / MOBY) as archive:
        for resource in align.read_epub(out / MOBY):
            if not resource.text.startswith(("Chapter 1.", "Chapter 2.")):
                continue
            page = ET.fromstring(archive.read(urllib.parse.unquote(resource.href)))
            tidy = lambda element: " ".join("".join(element.itertext()).split())  # noqa: E731
            heading = next(page.iter("{http://www.w3.org/1999/xhtml}h1"))
            paragraphs = [tidy(p) for p in page.iter("{http://www.w3.org/1999/xhtml}p")]
            chapters.append((tidy(heading), [p for p in paragraphs if p]))
    if len(chapters) != 2:
        raise SystemExit("could not find chapters 1 and 2 in the EPUB")
    count = write_pdf(out / MOBY_PDF, "Moby-Dick, Chapters 1 and 2", "Herman Melville", chapters)
    say(f"  {MOBY_PDF} ({count} pages)")

    put(out / MAP_FILE, json.dumps({"format": align.FORMAT, "map": map_}).encode())
    say(f"Read-and-listen map: {len(map_['points'])} places, written to {MAP_FILE}")

    if not args.server:
        say("\nDone. Scan the library, or run this again with --server to do that and store the map.")
        return 0
    if not args.user:
        parser.error("--server needs --user (an administrator)")
    password = args.password or os.environ.get("BOOKS_PASSWORD") or getpass.getpass(
        f"Password for {args.user}: ")
    server = Server(args.server)
    server.sign_in(args.user, password)
    try:
        say("Scanning the library")
        server.scan()
        epub, audio = server.moby_dick()
        if not epub or not audio:
            raise SystemExit(
                "the server did not find the sample books. Is --out inside the folder the "
                "server uses as its library?")
        if epub[0] != audio[0]:
            say("  filing the audiobook with its ebook")
            server.call("PUT", f"/api/editions/{audio[1]}/work", {"work_id": epub[0]})
        server.call("PUT", f"/api/alignments/{epub[1]}/{audio[1]}", {"format": align.FORMAT, "map": map_})
        say("Stored the read-and-listen map for Moby-Dick.")
    finally:
        server.sign_out()
    say("\nDone. Open the server in a browser: Moby-Dick has an ebook and an audiobook, and "
        "chapters 1 and 2 can be switched between reading and listening.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
