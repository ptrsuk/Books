"""Checks the aligner against a made-up book whose true timings are known."""

import io
import json
import random
import time
import unittest
import zipfile

import align
import pdf

CONTAINER = """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>"""


def vocabulary(rng, size=6000):
    letters = "abcdefghijklmnopqrstuvwxyz"
    words = set()
    while len(words) < size:
        words.add("".join(rng.choice(letters) for _ in range(rng.randint(2, 9))))
    return sorted(words)


def make_book(rng, chapters=24, sentences_per_chapter=220):
    """Chapters of sentences; common words repeat a lot, as in real prose."""
    vocab = vocabulary(rng)
    weights = [1 / (rank + 1) for rank in range(len(vocab))]
    book = []
    for _ in range(chapters):
        chapter = []
        for _ in range(sentences_per_chapter):
            words = rng.choices(vocab, weights, k=rng.randint(4, 28))
            chapter.append(words)
        book.append(chapter)
    return book


def make_epub(book) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as z:
        z.writestr("mimetype", "application/epub+zip")
        z.writestr("META-INF/container.xml", CONTAINER)
        manifest, spine = [], []
        for n, chapter in enumerate(book):
            paragraphs = []
            for start in range(0, len(chapter), 5):
                text = " ".join(
                    " ".join(s).capitalize() + "." for s in chapter[start : start + 5]
                )
                paragraphs.append(f"<p>{text}</p>")
            z.writestr(
                f"OEBPS/chapter {n}.xhtml",
                "<html><head><title>skip me</title><style>p{}</style></head>"
                f"<body><h1>Chapter {n}</h1>{''.join(paragraphs)}</body></html>",
            )
            manifest.append(
                f'<item id="c{n}" href="chapter%20{n}.xhtml" media-type="application/xhtml+xml"/>'
            )
            spine.append(f'<itemref idref="c{n}"/>')
        z.writestr(
            "OEBPS/content.opf",
            '<package xmlns="http://www.idpf.org/2007/opf" version="3.0">'
            f"<manifest>{''.join(manifest)}</manifest><spine>{''.join(spine)}</spine></package>",
        )
    return buffer.getvalue()


def narrate(rng, book, skip=(), error_rate=0.06):
    """A transcript as a speech recogniser would give it, and the truth.

    Returns the transcript (faster-whisper layout) and, for every sentence
    that was read, the time its first word really starts.
    """
    words, truth = [], {}
    clock = 0.0

    def say(word):
        nonlocal clock
        length = 0.18 + 0.03 * len(word)
        words.append({"word": " " + word, "start": round(clock, 3), "end": round(clock + length, 3)})
        clock += length + 0.05

    for word in "this is a recording made for testing read for you by nobody at all".split():
        say(word)
    for c, chapter in enumerate(book):
        clock += 2.0
        if c in skip:
            continue
        for s, sentence in enumerate(chapter):
            truth[(c, s)] = clock
            for word in sentence:
                roll = rng.random()
                if roll < error_rate / 3:
                    continue  # the recogniser dropped it
                if roll < 2 * error_rate / 3:
                    say(word[::-1] + "x")  # misheard
                    continue
                if roll < error_rate:
                    say("um")  # something extra
                say(word)
            clock += 0.4
    segments = [
        {"start": chunk[0]["start"], "end": chunk[-1]["end"], "words": chunk}
        for chunk in (words[i : i + 30] for i in range(0, len(words), 30))
    ]
    return {"segments": segments}, truth


def make_pdf(pages) -> bytes:
    """A PDF with the given lines of text on its pages, an inch from the edges."""
    objects = ["<</Type/Catalog/Pages 2 0 R>>", None, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"]
    kids = []
    for lines in pages:
        drawn = "".join(f"1 0 0 1 72 {720 - 20 * n} Tm ({line}) Tj " for n, line in enumerate(lines))
        stream = f"BT /F1 12 Tf {drawn}ET"
        objects.append(f"<</Length {len(stream)}>>\nstream\n{stream}\nendstream")
        objects.append(
            f"<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents {len(objects)} 0 R"
            "/Resources<</Font<</F1 3 0 R>>>>>>"
        )
        kids.append(f"{len(objects)} 0 R")
    objects[1] = f"<</Type/Pages/Count {len(kids)}/Kids[{' '.join(kids)}]>>"
    out, offsets = "%PDF-1.4\n", []
    for n, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{n} 0 obj\n{body}\nendobj\n"
    start = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n"
    out += "".join(f"{at:010} 00000 n \n" for at in offsets)
    out += f"trailer\n<</Size {len(objects) + 1}/Root 1 0 R>>\nstartxref\n{start}\n%%EOF\n"
    return out.encode("latin-1")


class PdfTest(unittest.TestCase):
    def test_lines_become_running_text(self):
        # (left, bottom, right, top), top of the page first.
        lines = [
            ("The sea was won-", (72, 700, 500, 712)),
            ("derful that day.", (72, 685, 200, 697)),
            ("A well-", (72, 670, 498, 682)),
            ("Known man", (72, 655, 499, 667)),
        ]
        text, starts = pdf.flow(lines)
        self.assertEqual(text, "The sea was wonderful that day.\nA well- Known man")
        self.assertEqual([text[at:][:3] for at in starts], ["The", "der", "A w", "Kno"])

    def test_the_pages_of_a_pdf_line_up_with_its_narration(self):
        rng = random.Random(11)
        book = make_book(rng, chapters=8, sentences_per_chapter=12)
        pages = []
        for chapter in book:
            words = " ".join(" ".join(s).capitalize() + "." for s in chapter).split()
            pages.append([" ".join(words[at : at + 9]) for at in range(0, len(words), 9)])
        transcript, _ = narrate(rng, book)
        resources = pdf.read_pdf(make_pdf(pages))
        self.assertEqual([r.href for r in resources], [f"page={n}" for n in range(1, 9)])
        start, x, y, width, height = resources[2].lines[1]
        self.assertTrue(resources[2].text[start:].startswith(pages[2][1]))
        self.assertAlmostEqual(x, 72 / 612, delta=0.01)
        self.assertAlmostEqual(y + height, 1 - 700 / 792, delta=0.01)
        self.assertGreater(width, 0.2)
        map_ = align.build_map(resources, align.read_transcript(transcript))
        self.assertGreater(map_["stats"]["audio_coverage"], 0.85)
        self.assertNotIn("loose", map_)
        self.assertEqual(map_["resources"][2]["lines"], resources[2].lines)
        self.assertEqual({p[0] for p in map_["points"]}, set(range(8)))

    def test_pictures_of_pages_are_refused(self):
        with self.assertRaises(pdf.NoText):
            pdf.read_pdf(make_pdf([["Scanned"], []]))


class AlignTest(unittest.TestCase):
    def test_a_dramatised_version_keeps_what_does_match(self):
        rng = random.Random(5)
        book = make_book(rng, chapters=6, sentences_per_chapter=120)
        vocab = vocabulary(random.Random(6))
        # A scene from the book, then a longer one in words of its own.
        told = [
            [s if n // 10 % 4 == 0 else rng.choices(vocab, k=len(s)) for n, s in enumerate(chapter)]
            for chapter in book
        ]
        transcript, truth = narrate(rng, told)
        resources = align.read_epub(io.BytesIO(make_epub(book)))
        map_ = align.build_map(resources, align.read_transcript(transcript))
        self.assertTrue(map_["loose"])
        merged = sorted(map_["points"] + map_.get("hints", []), key=lambda p: p[2])
        self.assertEqual([p[:2] for p in merged], sorted(p[:2] for p in merged), "hints must keep the order")
        self.assertTrue(align.usable(map_))
        wrong = 0
        for resource, char, ms in map_["points"]:
            sentence = min(truth, key=lambda k: abs(truth[k] - ms / 1000))
            wrong += sentence[1] // 10 % 4 != 0
        self.assertLess(wrong / len(map_["points"]), 0.03)

    def test_a_noisy_narration_is_placed_sentence_by_sentence(self):
        rng = random.Random(7)
        book = make_book(rng)
        # Chapter 0 (front matter) and chapter 20 (notes) are not narrated.
        transcript, truth = narrate(rng, book, skip={0, 20})
        resources = align.read_epub(io.BytesIO(make_epub(book)))
        self.assertEqual(len(resources), len(book))
        self.assertEqual(resources[3].href, "OEBPS/chapter%203.xhtml")
        self.assertNotIn("skip me", resources[3].text)

        started = time.monotonic()
        map_ = align.build_map(resources, align.read_transcript(transcript))
        elapsed = time.monotonic() - started
        stats = map_["stats"]
        self.assertGreater(stats["book_words"], 80_000)
        self.assertLess(elapsed, 60, "aligning a novel must take seconds, not minutes")

        # Find each point's sentence and compare with when it was really said.
        sentence_at = {}
        for c, chapter in enumerate(book):
            text = resources[c].text
            cursor = 0
            for s, sentence in enumerate(chapter):
                cursor = text.index(" ".join(sentence).capitalize() + ".", cursor)
                sentence_at[(c, cursor)] = s
        errors, placed = [], set()
        for resource, char, ms in map_["points"]:
            self.assertNotIn(resource, (0, 20), "unread chapters must get no points")
            start = max(k[1] for k in sentence_at if k[0] == resource and k[1] <= char)
            s = sentence_at[(resource, start)]
            placed.add((resource, s))
            errors.append(abs(ms / 1000 - truth[(resource, s)]))
        errors.sort()
        narrated = len(truth)
        self.assertGreater(len(placed) / narrated, 0.97)
        # Typical error well under a second; nearly all within a few words.
        self.assertLess(errors[len(errors) // 2], 0.5)
        self.assertLess(errors[int(len(errors) * 0.99)], 4.0)
        times = [p[2] for p in map_["points"]]
        self.assertEqual(times, sorted(times))
        self.assertEqual(map_["points"], sorted(map_["points"]))

        # The two lookups a reader makes.
        resource, char, ms = map_["points"][len(map_["points"]) // 2]
        self.assertEqual(align.audio_time(map_, resource, char + 3), ms)
        self.assertEqual(align.book_place(map_, ms + 10), (resource, char))
        self.assertIsNone(align.audio_time(map_, 0, 5))

    def test_a_real_recording_matches_hand_made_timings(self):
        import os

        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "moby-dick-ch1-2.json")
        with open(path, encoding="utf-8") as f:
            fixture = json.load(f)
        # A preface and a third chapter that are not in the recording, around
        # the two chapters that are.
        resources = [align.Resource(r["href"], r["text"]) for r in fixture["resources"]]
        map_ = align.build_map(resources, align.read_transcript(fixture["transcript"]))
        self.assertGreater(map_["stats"]["audio_coverage"], 0.9)
        self.assertTrue(all(p[0] in (1, 2) for p in map_["points"]), "credits must not match the preface")
        sentences = len({(w.resource, w.sentence_start) for w in align.book_words(resources) if w.resource in (1, 2)})
        self.assertGreater(len(map_["points"]) / sentences, 0.95)
        errors = []
        for resource, char, ms in fixture["truth"]:
            close = [p for p in map_["points"] if p[0] == resource and abs(p[1] - char) <= 2]
            if close:
                errors.append(abs(close[0][2] - ms))
        errors.sort()
        self.assertGreater(len(errors), 25)
        self.assertLess(errors[len(errors) // 2], 700)
        self.assertLess(errors[-1], 1500)

    def test_the_wrong_book_matches_almost_nothing(self):
        rng = random.Random(1)
        book = make_book(rng, chapters=4, sentences_per_chapter=80)
        other = make_book(random.Random(2), chapters=4, sentences_per_chapter=80)
        transcript, _ = narrate(rng, other)
        resources = align.read_epub(io.BytesIO(make_epub(book)))
        map_ = align.build_map(resources, align.read_transcript(transcript))
        self.assertFalse(align.usable(map_))
        stats = map_["stats"]
        self.assertLess(stats["audio_coverage"], 0.1)
        self.assertLess(stats["points"], 5)

    def test_a_rewritten_scene_is_placed_by_the_words_it_shares(self):
        try:
            import hints
        except ImportError:
            self.skipTest("hints need numpy")
        rng = random.Random(9)
        common = [f"c{n}" for n in range(40)]
        book = rng.choices(common, k=12000)
        for n in range(0, 12000, 20):
            book[n] = f"{n:05}"
        # Told in other words, except for a name here and there; most of the
        # scene is the last tenth of the gap.
        heard = book[:30] + rng.choices(common, k=300) + book[-30:]
        for n in range(15):
            heard[40 + 20 * n] = f"{10400 + 100 * n:05}"
        pairs = [(n, n) for n in range(30)] + [(11970 + n, 330 + n) for n in range(30)]
        found = hints.hints(book, heard, pairs)
        self.assertGreater(len(found), 8)
        self.assertEqual(found, sorted(found, key=lambda p: p[1]))
        for b, a in found:
            self.assertLess(abs(b - (10400 + (a - 40) * 5)), 300)

    def test_a_line_kept_in_a_rewritten_scene_counts(self):
        book = [f"b{n}" for n in range(400)]
        heard = book[:20] + [f"x{n}" for n in range(60)] + book[200:207] + [f"y{n}" for n in range(60)] + book[380:]
        found = align.match(book, heard)
        self.assertIn((200, 80), found)
        # With nothing sure on either side, a line proves nothing.
        self.assertEqual(align.match(book, heard[20:147]), [])

    def test_all_sound_is_cut_into_pieces_at_quiet_moments(self):
        try:
            import numpy
        except ImportError:
            self.skipTest("numpy is only needed for listening")
        import worker

        rate = 16000
        sound = numpy.full(rate * 40, 0.1, dtype=numpy.float32)
        sound[rate * 12 : rate * 12 + rate // 2] = 0.005
        pieces = worker.cut_at_quiet(sound, rate)
        self.assertEqual(pieces[0][0], 0)
        self.assertTrue(12 * rate <= pieces[0][1] <= 12.5 * rate)
        self.assertTrue(all(a[1] == b[0] for a, b in zip(pieces, pieces[1:])))
        self.assertEqual(pieces[-1][1], len(sound))
        self.assertTrue(all(b - a <= 15 * rate for a, b in pieces))
        self.assertEqual(worker.cut_at_quiet(numpy.zeros(rate * 5, dtype=numpy.float32), rate), [])

    def test_transcript_layouts(self):
        whisper_cpp = {
            "transcription": [
                {
                    "offsets": {"from": 0, "to": 900},
                    "text": " Hello world",
                    "tokens": [
                        {"text": "[_BEG_]", "offsets": {"from": 0, "to": 0}},
                        {"text": " Hel", "offsets": {"from": 100, "to": 200}},
                        {"text": "lo", "offsets": {"from": 200, "to": 300}},
                        {"text": " world", "offsets": {"from": 400, "to": 900}},
                    ],
                },
                {"offsets": {"from": 1000, "to": 2000}, "text": " Two words."},
            ]
        }
        heard = align.read_transcript(whisper_cpp, offset_ms=5000)
        self.assertEqual(
            [(w.norm, w.ms) for w in heard],
            [("hello", 5100), ("world", 5400), ("two", 6000), ("words", 6500)],
        )
        whisperx = {"word_segments": [{"word": "It's", "start": 1.5, "end": 1.7}, {"word": "1999"}]}
        self.assertEqual(
            [(w.norm, w.ms) for w in align.read_transcript(whisperx)],
            [("its", 1500), ("1999", 1700)],
        )
        plain = {"segments": [{"start": 2.0, "end": 4.0, "text": "Café au lait"}]}
        self.assertEqual(
            [(w.norm, w.ms) for w in align.read_transcript(plain)],
            [("cafe", 2000), ("au", 2666), ("lait", 3333)],
        )

    def test_command_line_writes_a_map(self):
        import os
        import tempfile

        rng = random.Random(3)
        book = make_book(rng, chapters=3, sentences_per_chapter=60)
        half = len(book) // 2 + 1
        first, _ = narrate(rng, book[:half])
        second, _ = narrate(rng, book[half:])
        with tempfile.TemporaryDirectory() as folder:
            paths = {n: os.path.join(folder, n) for n in ("b.epub", "1.json", "2.json", "map.json")}
            with open(paths["b.epub"], "wb") as f:
                f.write(make_epub(book))
            for name, data in (("1.json", first), ("2.json", second)):
                with open(paths[name], "w") as f:
                    json.dump(data, f)
            code = align.main([
                "--epub", paths["b.epub"], "--transcript", paths["1.json"], paths["2.json"],
                "--durations-ms", "3600000", "--out", paths["map.json"],
            ])
            self.assertEqual(code, 0)
            with open(paths["map.json"]) as f:
                map_ = json.load(f)
        self.assertEqual(map_["version"], 1)
        # The second file's words land after the first track's length.
        last = [p for p in map_["points"] if p[0] == len(book) - 1]
        self.assertTrue(last and all(p[2] > 3_600_000 for p in last))

    def test_timings_inside_an_epub_become_a_map(self):
        chapter = (
            '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body>'
            '<h1 id="h">One</h1><p id="a">First   sentence here.</p>'
            '<p><span id="b">Second one.</span> <span id="c">Third.</span></p></body></html>'
        )
        overlay = lambda audio, clips: (  # noqa: E731
            '<smil xmlns="http://www.w3.org/ns/SMIL" version="3.0"><body>'
            + "".join(
                f'<par><text src="{text}"/><audio src="{audio}" clipBegin="{begin}"/></par>'
                for text, begin in clips
            )
            + "</body></smil>"
        )
        opf = (
            '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest>'
            '<item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>'
            '<item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/>'
            '</manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>'
        )
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr("META-INF/container.xml", CONTAINER)
            archive.writestr("OEBPS/content.opf", opf)
            archive.writestr("OEBPS/c1.xhtml", chapter)
            archive.writestr("OEBPS/c2.xhtml", chapter)
            archive.writestr(
                "OEBPS/smil/c1.smil",
                overlay("../audio/one.mp3", [
                    ("../c1.xhtml#h", "0:00:01.500"), ("../c1.xhtml#a", "3s"),
                    ("../c1.xhtml#b", "0:07"), ("../c1.xhtml#c", "9500ms"),
                    ("../c1.xhtml#missing", "11s"),
                ]),
            )
            archive.writestr(
                "OEBPS/smil/c2.smil",
                overlay("../audio/two.mp3", [("../c2.xhtml#h", "0s"), ("../c2.xhtml#b", "4.25")]),
            )
        with self.assertRaises(ValueError):
            align.read_media_overlays(io.BytesIO(buffer.getvalue()))
        map_, audio = align.read_media_overlays(
            io.BytesIO(buffer.getvalue()), {"OEBPS/audio/one.mp3": 60_000}
        )
        self.assertEqual(audio, ["OEBPS/audio/one.mp3", "OEBPS/audio/two.mp3"])
        text = align.read_epub(io.BytesIO(buffer.getvalue()))[0].text
        self.assertEqual(
            map_["points"],
            [
                [0, 0, 1500],
                [0, text.index("First"), 3000],
                [0, text.index("Second"), 7000],
                [0, text.index("Third"), 9500],
                # The second file's times carry on after the first one's length.
                [1, 0, 60_000],
                [1, text.index("Second"), 64_250],
            ],
        )
        self.assertEqual(map_["resources"][1], {"href": "OEBPS/c2.xhtml", "chars": len(text)})
        # The same lookups work on it as on a map made by listening.
        self.assertEqual(align.audio_time(map_, 0, text.index("Second") + 3), 7000)
        self.assertEqual(align.book_place(map_, 61_000), (1, 0))


if __name__ == "__main__":
    unittest.main()
