# Switching between reading and listening

To let someone stop reading on page 212 and carry on listening from the same
sentence, the apps need a map between the text of an EPUB and the audio of
its audiobook. This page records how that map is made, what it looks like,
and which approaches were looked at. Status: **prototype**. The server
stores and serves maps (see "Alignment maps" in [api.md](api.md)); the tool
that makes them is in [`tools/align`](../tools/align); the web reader uses maps to
switch between reading and listening.

## How a map is made

1. The scanner already puts an EPUB and an audiobook of the same title and
   author under one work, and an administrator can fix the grouping by hand.
2. Someone transcribes the audiobook with a speech recogniser that gives
   timestamps. This is the slow step and it runs wherever there is a fast
   CPU or a GPU, not on the server.
3. `tools/align/align.py` compares the transcript with the book's text and
   writes the map, then stores it on the server.

```sh
# 2. One JSON file per audio file. Any of these works:
whisper-ctranslate2 book.m4b --model small --word_timestamps True --output_format json
whisper-cli -m ggml-small.bin -f book.wav -ojf            # whisper.cpp
whisperx book.m4b --output_format json

# 3. Make the map and store it (needs an administrator's token):
python3 tools/align/align.py --transcript book.json \
    --server https://books.example.org --token bks_... \
    --ebook <epub edition id> --audio <audio edition id>

# Or work offline, from files:
python3 tools/align/align.py --epub book.epub --transcript 01.json 02.json \
    --durations-ms 3541000,3620000 --out map.json
```

The tool needs only Python 3.11 or newer. It refuses to store a map when less
than half the book was matched, which is what the wrong book looks like.

### How the matching works

A recogniser mishears words, and a narration is never exactly the book:
there are opening credits, unread footnotes, a skipped index. So the tool
does not expect the two texts to be equal. It looks for phrases of eight
words that occur exactly once in both, keeps the ones that appear in the
same order, and uses them as fixed points. It then repeats this with shorter
phrases inside each stretch between two fixed points, and finishes with a
word-by-word comparison of what is left. Text with no counterpart stays
unmatched and gets no entry in the map.

On a made-up 90,000-word book read with 6% recognition errors, an unread
front matter and an unread notes chapter, it places over 97% of the
sentences, half of them within half a second, in about a second of
computing (`tools/align/test_align.py`). On the text of a real novel
(Moby-Dick, 217,000 words) with simulated errors it takes 1.3 seconds.
**Not yet tried on a real recogniser's output**: the build machine cannot
download speech models. That is the next check to make, on a real pair.

## The map: `books-align-1`

Stored with `PUT /api/alignments/{ebook edition}/{audio edition}` as
`{"format": "books-align-1", "map": {...}}`:

```json
{
  "version": 1,
  "resources": [
    { "href": "OEBPS/chapter1.xhtml", "chars": 18234 },
    { "href": "OEBPS/chapter2.xhtml", "chars": 20511 }
  ],
  "points": [[0, 0, 41250], [0, 87, 46900], [1, 0, 1312400]],
  "stats": { "book_coverage": 0.94, "audio_coverage": 0.97, "points": 5120, "sentences": 5177 }
}
```

- `resources` are the book's chapters in reading order. `href` is the same
  as in locators (path from the archive root, URL-encoded). `chars` is the
  length of the chapter's text.
- Each point is `[resource index, character offset, audio milliseconds]`:
  the sentence that starts at that offset in that chapter is spoken at that
  time, counted from the start of the whole audiobook (as `position_ms` in
  an audio locator). Points are sorted, and rise in both book order and
  time.
- There is about one point per sentence. Sentences that could not be placed
  have none.
- Offsets count characters of the chapter's text with tags removed and
  whitespace collapsed. A reader turns one into a locator with
  `progression = offset / chars`, which is exact enough to land on the right
  screen; it can then find the exact sentence by its words.

**Reading to listening:** take the last point at or before the reader's
place (chapter, then `progression * chars`) and play from its time.
**Listening to reading:** take the last point at or before the current time
and open its chapter at `offset / chars`. If the nearest point is far away
(the place is in an unmatched stretch) say so instead of jumping.

## Approaches looked at (December 2026)

| Approach | How it works | Verdict |
| --- | --- | --- |
| **Transcribe, then match text** (Whisper family: faster-whisper, whisper.cpp, WhisperX) | Speech recogniser gives words with times; text matching finds them in the book. | **Chosen for the prototype.** Tolerates narration that differs from the book, needs no chapter markers, MIT/BSD tools, runs on CPU, Apple Silicon or GPU. Word times from plain Whisper can drift by up to a second; WhisperX tightens them with a second model. Sentence-level switching does not need better. |
| **CTC forced alignment** (Meta MMS, wav2vec2, as in Storyteller's newer aligner and WhisperX's second pass) | An acoustic model scores every 20 ms of audio against the known text; a Viterbi pass finds the best path. | More exact (word-level, tens of ms) and needs no transcription, but must first find which text goes with which audio, and suffers where the narration departs from the text. A good second stage later, for word-by-word highlighting. |
| **aeneas** | Synthesises the text with a TTS voice and warps it onto the recording (DTW). | Light on CPU, but needs matching chapter files on both sides, breaks on skipped or extra passages, and is no longer maintained. Rejected. |
| **Storyteller** | A complete self-hosted service that produces EPUB 3 files with Media Overlays. | The closest existing project and worth interoperating with: a reader could also accept its EPUBs. It is its own server with its own library, so not a component to embed. A later import of Media Overlays (SMIL) into `books-align-1` would let people reuse books they already aligned. |
| **Narrated EPUBs from TTS** | Generate the audio from the text, so the timings are known. | Solves a different problem (no human narrator). Out of scope. |

## Open questions

- Where the transcription should run for people without a strong machine:
  the tool is separate on purpose, so it can run on a laptop or a rented GPU
  and only the small map reaches the server. An optional job runner inside
  the server image would add a few hundred MB.
- Other languages: the matching is language-neutral except for word
  splitting, which assumes spaces between words (so not Chinese, Japanese or
  Thai yet).
- PDFs are not covered; only EPUBs have text that can be located reliably.
