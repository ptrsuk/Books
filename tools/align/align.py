#!/usr/bin/env python3
"""Line up an EPUB with its audiobook.

Takes the book and a transcript of the narration that has timestamps (from
Whisper or a similar tool), finds where each sentence of the book is spoken,
and writes a map the reader apps use to switch between reading and listening
at the same place. Needs only the Python standard library.

See docs/alignment.md for the map format and how to make a transcript.
"""

from __future__ import annotations

import argparse
import bisect
import difflib
import html.parser
import io
import json
import posixpath
import re
import sys
import unicodedata
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter
from dataclasses import dataclass

FORMAT = "books-align-1"

# ------------------------------------------------------------------- words

_WORD = re.compile(r"[^\W_]+(?:['’][^\W_]+)*")


def normalise(word: str) -> str:
    """The form in which a printed word and a heard word are compared."""
    word = unicodedata.normalize("NFKD", word.lower())
    return "".join(c for c in word if c.isalnum())


# -------------------------------------------------------------------- book


class _Text(html.parser.HTMLParser):
    """The readable text of one XHTML file, with whitespace collapsed."""

    SKIP = {"script", "style", "head", "title", "rt", "rp"}
    BLOCK = {
        "p", "div", "br", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr",
        "blockquote", "section", "article", "td", "th", "dt", "dd", "figcaption",
    }

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.skipping = 0

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skipping += 1
        elif tag in self.BLOCK:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in self.SKIP:
            self.skipping = max(0, self.skipping - 1)
        elif tag in self.BLOCK:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.skipping:
            self.parts.append(data)

    def text(self) -> str:
        joined = "".join(self.parts)
        # A block boundary ends a sentence even without a full stop.
        joined = re.sub(r"[ \t\r\f\v]*\n\s*", "\n", joined)
        return re.sub(r"[ \t\r\f\v]+", " ", joined).strip()


@dataclass
class Resource:
    href: str  # path from the archive root, URL-encoded, as in locators; `page=12` in a PDF
    text: str
    # A PDF's lines: where each starts in the text, and its box on the page.
    lines: list | None = None


def read_epub(source) -> list[Resource]:
    """The spine of an EPUB, in reading order, as plain text."""
    with zipfile.ZipFile(source) as archive:
        container = ET.fromstring(archive.read("META-INF/container.xml"))
        rootfile = container.find(".//{*}rootfile").attrib["full-path"]
        package = ET.fromstring(archive.read(rootfile))
        base = posixpath.dirname(rootfile)
        items = {
            item.attrib["id"]: item.attrib
            for item in package.findall(".//{*}manifest/{*}item")
        }
        names = set(archive.namelist())
        resources = []
        for ref in package.findall(".//{*}spine/{*}itemref"):
            item = items.get(ref.attrib.get("idref", ""))
            if item is None or "html" not in item.get("media-type", ""):
                continue
            path = posixpath.normpath(
                posixpath.join(base, urllib.parse.unquote(item["href"]))
            )
            if path not in names:
                continue
            parser = _Text()
            parser.feed(archive.read(path).decode("utf-8", errors="replace"))
            resources.append(Resource(urllib.parse.quote(path), parser.text()))
        return resources


@dataclass
class BookWord:
    norm: str
    resource: int
    char: int  # offset of the word in its resource's text
    sentence_start: int  # offset of the sentence the word belongs to


_SENTENCE_END = re.compile(r"[.!?…][\"'”’)\]]*\s|\n")


def book_words(resources: list[Resource]) -> list[BookWord]:
    words = []
    for index, resource in enumerate(resources):
        starts = [0] + [m.end() for m in _SENTENCE_END.finditer(resource.text)]
        for match in _WORD.finditer(resource.text):
            norm = normalise(match.group())
            if not norm:
                continue
            sentence = starts[bisect.bisect_right(starts, match.start()) - 1]
            words.append(BookWord(norm, index, match.start(), sentence))
    return words


# --------------------------------------------------------------- transcript


@dataclass
class HeardWord:
    norm: str
    ms: int  # when the word starts, from the start of the whole audiobook


def _spread(text: str, start_ms: float, end_ms: float) -> list[HeardWord]:
    """Words of a segment that has no per-word times, spaced evenly."""
    found = [normalise(w) for w in _WORD.findall(text)]
    found = [w for w in found if w]
    span = max(0.0, end_ms - start_ms)
    return [
        HeardWord(w, int(start_ms + span * i / max(1, len(found))))
        for i, w in enumerate(found)
    ]


def _timed(text: str, start_ms: float, end_ms: float) -> list[HeardWord]:
    """One timed token, which may hold several words or none."""
    return _spread(text, start_ms, end_ms)


def read_transcript(data: dict, offset_ms: int = 0) -> list[HeardWord]:
    """Words with times from the JSON of the usual Whisper tools.

    Understands: openai-whisper and faster-whisper (`segments[].words[]` with
    `word`, `start`, `end` in seconds, or segments with only `text`),
    WhisperX (`word_segments[]`), and whisper.cpp's full JSON
    (`transcription[].offsets.from/to` in milliseconds, with `tokens[]`).
    """
    out: list[HeardWord] = []
    if "transcription" in data:  # whisper.cpp
        for segment in data["transcription"]:
            tokens = [
                t for t in segment.get("tokens", [])
                if "offsets" in t and not t.get("text", "").startswith("[_")
            ]
            if tokens:
                # Tokens are word pieces; a piece that starts with a space
                # starts a word.
                word, start, end = "", 0, 0
                for token in tokens + [{"text": " ", "offsets": {"from": 0, "to": 0}}]:
                    piece = token["text"]
                    if piece.startswith(" ") and word:
                        out.extend(_timed(word, start, end))
                        word = ""
                    if not word:
                        start = token["offsets"]["from"]
                    word += piece
                    end = token["offsets"]["to"]
            else:
                o = segment["offsets"]
                out.extend(_spread(segment.get("text", ""), o["from"], o["to"]))
    elif "word_segments" in data:  # WhisperX
        last = 0.0
        for w in data["word_segments"]:
            # Words it could not time (numbers, mostly) take the last time.
            start = w.get("start", last)
            last = w.get("end", start)
            out.extend(_timed(w.get("word", ""), start * 1000, last * 1000))
    else:
        for segment in data.get("segments", []):
            if segment.get("words"):
                for w in segment["words"]:
                    out.extend(
                        _timed(w.get("word", ""), w["start"] * 1000, w["end"] * 1000)
                    )
            else:
                out.extend(
                    _spread(
                        segment.get("text", ""),
                        segment["start"] * 1000,
                        segment["end"] * 1000,
                    )
                )
    for word in out:
        word.ms += offset_ms
    return out


# ---------------------------------------------------------------- matching


def _increasing(pairs: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """The longest run of pairs that rises in both book and audio order."""
    pairs.sort()
    tails: list[int] = []  # audio index ending the best run of each length
    tail_at: list[int] = []
    previous = [-1] * len(pairs)
    for n, (_, j) in enumerate(pairs):
        k = bisect.bisect_left(tails, j)
        if k == len(tails):
            tails.append(j)
            tail_at.append(n)
        else:
            tails[k] = j
            tail_at[k] = n
        previous[n] = tail_at[k - 1] if k else -1
    chain = []
    n = tail_at[-1] if tail_at else -1
    while n >= 0:
        chain.append(pairs[n])
        n = previous[n]
    return chain[::-1]


def _anchors(book, heard, b0, b1, a0, a1, k):
    """Runs of k words that occur exactly once on each side of a range."""

    def unique(words, lo, hi):
        seen: dict[tuple, int] = {}
        for i in range(lo, hi - k + 1):
            gram = tuple(words[i : i + k])
            seen[gram] = -1 if gram in seen else i
        return {g: i for g, i in seen.items() if i >= 0}

    in_book = unique(book, b0, b1)
    in_audio = unique(heard, a0, a1)
    return _increasing([(i, in_audio[g]) for g, i in in_book.items() if g in in_audio])


def match(book: list[str], heard: list[str]) -> list[tuple[int, int]]:
    """Pairs (book word, heard word) that are the same word at the same place.

    Works from the outside in: long phrases that occur only once pin the two
    texts together, then shorter phrases pin the stretches between them, and
    a plain diff fills what is left. Narration that is not in the book
    (credits, a different foreword) and text that is not narrated (notes,
    an index) simply stay unmatched.
    """
    pairs: list[tuple[int, int]] = []
    # (range to work on, phrase length to try)
    todo = [(0, len(book), 0, len(heard), 8)]
    while todo:
        b0, b1, a0, a1, k = todo.pop()
        if b1 - b0 < 1 or a1 - a0 < 1:
            continue
        small = (b1 - b0) * (a1 - a0) <= 250_000
        if small or k < 2:
            if small:
                diff = difflib.SequenceMatcher(
                    None, book[b0:b1], heard[a0:a1], autojunk=False
                )
                for block in diff.get_matching_blocks():
                    # A lone common word between two unrelated stretches is
                    # chance, not alignment.
                    if block.size >= 2 or (b1 - b0 <= 6 and a1 - a0 <= 6):
                        pairs.extend(
                            (b0 + block.a + n, a0 + block.b + n)
                            for n in range(block.size)
                        )
            continue
        found = _anchors(book, heard, b0, b1, a0, a1, k)
        if not found:
            todo.append((b0, b1, a0, a1, k // 2 if k > 3 else k - 1))
            continue
        # Each anchor is k words long; the stretches between anchors are next.
        edge_b, edge_a = b0, a0
        for i, j in found:
            if i < edge_b or j < edge_a:
                continue  # overlaps the anchor before it
            todo.append((edge_b, i, edge_a, j, k))
            pairs.extend((i + n, j + n) for n in range(k))
            edge_b, edge_a = i + k, j + k
        todo.append((edge_b, b1, edge_a, a1, k))
    pairs.sort()
    return _drop_strays(pairs)


def _runs(pairs: list[tuple[int, int]], apart: int) -> list[list[tuple[int, int]]]:
    """Matches in groups, each no more than so many words from the next."""
    runs: list[list[tuple[int, int]]] = []
    for pair in pairs:
        if runs and pair[0] - runs[-1][-1][0] <= apart and pair[1] - runs[-1][-1][1] <= apart:
            runs[-1].append(pair)
        else:
            runs.append([pair])
    return runs


def _drop_strays(pairs: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """Remove matches that stand alone.

    Real alignment comes in long stretches. A few words of the credits that
    happen to occur in the preface ("in the public domain") match too, but
    with nothing around them; such islands are chance.

    Between two such stretches a shorter one counts as well, if its words are
    close together on both sides: a line that a dramatised version kept, in a
    scene it rewrote.
    """
    long = [run for run in _runs(pairs, 30) if len(run) >= 12]
    if not long:
        return []
    kept = {pair for run in long for pair in run}
    first, last = long[0][0], long[-1][-1]
    for run in _runs([pair for pair in pairs if first < pair < last and pair not in kept], 8):
        (b0, a0), (b1, a1) = run[0], run[-1]
        if len(run) >= 6 and len(run) >= 0.6 * max(b1 - b0 + 1, a1 - a0 + 1):
            kept.update(run)
    return sorted(kept)


# --------------------------------------------------------------------- map


# With less of the narration than this found in the book, it is another version
# of it (a rewritten full-cast one, say), or another book.
CLOSE = 0.5


def word_times(points: list[list[int]], matched: list[tuple[int, int, int]]) -> list[list[int]]:
    """For each point, when the later words of its sentence are said.

    Flat pairs, each counted from the pair before it (the first from the
    point): so many characters on, so many milliseconds on. A word that was
    not heard as it is printed is simply not there.
    """
    said: list[list[int]] = [[] for _ in points]
    index, char, ms = -1, 0, 0
    for resource, at, time in matched:
        while index + 1 < len(points) and points[index + 1][:2] <= [resource, at]:
            index += 1
            _, char, ms = points[index]
        if index < 0 or points[index][0] != resource or at <= char or time < ms:
            continue
        # Nor any that runs into the next sentence, by a slip of the transcript.
        if index + 1 < len(points) and time > points[index + 1][2]:
            continue
        said[index] += [at - char, time - ms]
        char, ms = at, time
    return said


def build_map(resources: list[Resource], heard: list[HeardWord]) -> dict:
    words = book_words(resources)
    pairs = match([w.norm for w in words], [w.norm for w in heard])

    # One point per sentence: the first matched word of the sentence. A
    # sentence in which nothing matched gets no point, so a reader falls back
    # to the nearest earlier one.
    points: list[list[int]] = []
    seen = set()
    last_ms = -1
    for b, a in pairs:
        word = words[b]
        key = (word.resource, word.sentence_start)
        if key in seen:
            continue
        seen.add(key)
        ms = heard[a].ms
        if ms < last_ms:
            continue  # keep audio times rising along the book
        last_ms = ms
        points.append([word.resource, word.char, ms])

    said = word_times(points, [(words[b].resource, words[b].char, heard[a].ms) for b, a in pairs])

    sentences = len({(w.resource, w.sentence_start) for w in words})
    coverage = len(pairs) / max(1, len(heard))
    return {
        "version": 1,
        # Too far from the book: the apps say so and do not keep the two in step.
        **({"loose": True} if coverage < CLOSE else {}),
        "resources": [
            {"href": r.href, "chars": len(r.text), **({"lines": r.lines} if r.lines else {})}
            for r in resources
        ],
        "points": points,
        "words": said,
        "stats": {
            "book_words": len(words),
            "heard_words": len(heard),
            "matched_words": len(pairs),
            "book_coverage": round(len(pairs) / max(1, len(words)), 4),
            "audio_coverage": round(coverage, 4),
            "sentences": sentences,
            "points": len(points),
        },
    }


def audio_time(map_: dict, resource: int, char: int) -> int | None:
    """Where to start listening for a place in the book (what a reader does).

    Only sentences of the same chapter count. Before a chapter's first placed
    sentence, that sentence is the answer.
    """
    points = map_["points"]
    at = bisect.bisect_right(points, [resource, char, float("inf")])
    for index in (at - 1, at):
        if 0 <= index < len(points) and points[index][0] == resource:
            return points[index][2]
    return None


def book_place(map_: dict, ms: int) -> tuple[int, int] | None:
    """Where to open the book for a time in the audio."""
    points = map_["points"]
    at = bisect.bisect_right([p[2] for p in points], ms) - 1
    return (points[at][0], points[at][1]) if at >= 0 else None


# ------------------------------------------------------- media overlays


class _TextWithIds(_Text):
    """Like _Text, and remembers where each element with an id begins."""

    def __init__(self):
        super().__init__()
        self.ids: dict[str, int] = {}

    def handle_starttag(self, tag, attrs):
        super().handle_starttag(tag, attrs)
        for name, value in attrs:
            if name == "id" and value and value not in self.ids:
                self.ids[value] = len(self.parts)

    def offset_of(self, element_id: str) -> int | None:
        """Where the element starts in text(), in characters."""
        index = self.ids.get(element_id)
        if index is None:
            return None
        before = "".join(self.parts[:index])
        before = re.sub(r"[ \t\r\f\v]*\n\s*", "\n", before)
        before = re.sub(r"[ \t\r\f\v]+", " ", before)
        return len(before.lstrip())


def _clock(value: str) -> int:
    """A SMIL clock value ("0:01:02.5", "62.5s", "1500ms", "62.5") in ms."""
    value = value.strip()
    if value.endswith("ms"):
        return round(float(value[:-2]))
    if value.endswith("min"):
        return round(float(value[:-3]) * 60_000)
    if value.endswith("h"):
        return round(float(value[:-1]) * 3_600_000)
    if value.endswith("s"):
        return round(float(value[:-1]) * 1000)
    seconds = 0.0
    for part in value.split(":"):
        seconds = seconds * 60 + float(part)
    return round(seconds * 1000)


def read_media_overlays(source, durations_ms: dict[str, int] | None = None):
    """Timings an EPUB already carries (EPUB 3 Media Overlays, as made by
    Storyteller and by publishers of read-aloud books), as a map.

    Returns `(map, audio)`, where `audio` lists the narration files inside
    the EPUB in the order they are heard. With more than one, times are
    counted through all of them, so `durations_ms` must give each file's
    length (by its path in the archive) except the last.
    """
    resources = read_epub(source)
    index_of = {urllib.parse.unquote(r.href): i for i, r in enumerate(resources)}
    smil = "{http://www.w3.org/ns/SMIL}"
    found: list[tuple[int, int, str, int]] = []  # resource, char, audio file, ms
    with zipfile.ZipFile(source) as archive:
        texts: dict[str, _TextWithIds] = {}
        for name in archive.namelist():
            if not name.lower().endswith(".smil"):
                continue
            folder = posixpath.dirname(name)
            for par in ET.fromstring(archive.read(name)).iter(f"{smil}par"):
                text, audio = par.find(f"{smil}text"), par.find(f"{smil}audio")
                if text is None or audio is None or "#" not in text.get("src", ""):
                    continue
                file, _, fragment = text.attrib["src"].partition("#")
                path = posixpath.normpath(posixpath.join(folder, urllib.parse.unquote(file)))
                if path not in index_of:
                    continue
                if path not in texts:
                    parser = _TextWithIds()
                    parser.feed(archive.read(path).decode("utf-8", errors="replace"))
                    texts[path] = parser
                char = texts[path].offset_of(fragment)
                if char is None:
                    continue
                clip = posixpath.normpath(
                    posixpath.join(folder, urllib.parse.unquote(audio.get("src", "")))
                )
                found.append((index_of[path], char, clip, _clock(audio.get("clipBegin", "0"))))
    found.sort()
    audio_files: list[str] = []
    for _, _, clip, _ in found:
        if clip not in audio_files:
            audio_files.append(clip)
    starts, offset = {}, 0
    for position, clip in enumerate(audio_files):
        starts[clip] = offset
        if position < len(audio_files) - 1:
            if not durations_ms or clip not in durations_ms:
                raise ValueError(f"the narration is in several files; the length of {clip} is needed")
            offset += durations_ms[clip]
    points: list[list[int]] = []
    for resource, char, clip, ms in found:
        time_ms = starts[clip] + ms
        # Keep the map rising in both book order and time, as readers expect.
        if points and (time_ms <= points[-1][2] or [resource, char] == points[-1][:2]):
            continue
        points.append([resource, char, time_ms])
    return (
        {
            "version": 1,
            "resources": [{"href": r.href, "chars": len(r.text)} for r in resources],
            "points": points,
            "stats": {"points": len(points), "source": "media-overlays"},
        },
        audio_files,
    )


# --------------------------------------------------------------------- CLI


def _api(server: str, token: str, path: str, method="GET", body=None):
    request = urllib.request.Request(
        server.rstrip("/") + path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request) as response:
        return response.read()


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--epub", help="the book (or use --server and --ebook)")
    parser.add_argument(
        "--transcript", nargs="+", required=True, metavar="JSON",
        help="transcript of each audio file, in track order",
    )
    parser.add_argument(
        "--durations-ms", help="length of each track, comma separated "
        "(needed for several transcripts unless --server gives them)",
    )
    parser.add_argument("--out", help="write the map here")
    parser.add_argument("--server", help="server address, to fetch the book and store the map")
    parser.add_argument("--token", help="an administrator's device token")
    parser.add_argument("--ebook", help="edition id of the EPUB")
    parser.add_argument("--audio", help="edition id of the audiobook")
    parser.add_argument(
        "--min-coverage", type=float, default=0.5,
        help="refuse to store a map when less of the narration than this was found in the book",
    )
    args = parser.parse_args(argv)
    online = bool(args.server and args.token and args.ebook and args.audio)
    if not online and not (args.epub and args.out):
        parser.error("give --epub and --out, or --server, --token, --ebook and --audio")

    if args.epub:
        resources = read_epub(args.epub)
    else:
        data = _api(args.server, args.token, f"/api/editions/{args.ebook}/file")
        resources = read_epub(io.BytesIO(data))

    durations: list[int] = []
    if args.durations_ms:
        durations = [int(d) for d in args.durations_ms.split(",")]
    elif online and len(args.transcript) > 1:
        edition = json.loads(_api(args.server, args.token, f"/api/editions/{args.audio}"))
        durations = [t["duration_ms"] for t in edition.get("tracks", [])]
    if len(args.transcript) > 1 and len(durations) < len(args.transcript) - 1:
        parser.error("several transcripts need the track lengths (--durations-ms)")

    heard: list[HeardWord] = []
    offset = 0
    for index, path in enumerate(args.transcript):
        with open(path, encoding="utf-8") as handle:
            heard.extend(read_transcript(json.load(handle), offset))
        if index < len(durations):
            offset += durations[index]

    map_ = build_map(resources, heard)
    stats = map_["stats"]
    print(
        f"matched {stats['book_coverage']:.0%} of the book and "
        f"{stats['audio_coverage']:.0%} of the narration; "
        f"{stats['points']} of {stats['sentences']} sentences placed",
        file=sys.stderr,
    )
    if args.out:
        with open(args.out, "w", encoding="utf-8") as handle:
            json.dump(map_, handle, separators=(",", ":"))
    # A recording may cover only part of the book (one volume, a sample), so
    # what counts is how much of the narration was found in the book.
    if stats["audio_coverage"] < args.min_coverage:
        print("too little matched: is this the right book and audio?", file=sys.stderr)
        return 2
    if online:
        _api(
            args.server, args.token, f"/api/alignments/{args.ebook}/{args.audio}",
            method="PUT", body={"format": FORMAT, "map": map_},
        )
        print("stored on the server", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
