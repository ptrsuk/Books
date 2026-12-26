# Switching between reading and listening

To let someone stop reading on page 212 and carry on listening from the same
sentence, the apps need a map between the text of an EPUB or PDF and the
audio of its audiobook. This page says how that map is made, what it looks like, how
well it works, and which approaches were looked at.

Status: the server side is complete and has been run end to end on a real
recording. The web reader and the app use the maps to switch between reading
and listening, to mark the sentence being said, and to show what was heard in
the last few minutes ("What did I miss?").

## Setting it up

The listening is done by the **aligner**. It is part of the server's Docker
image: there is nothing to add, sign in to or fill in.

1. See that the book and its audiobook are one title. The server joins them
   when title and author agree. When it is only fairly sure, it asks
   administrators on the library page (Home in the app): "Are these the same
   book?". Any two can also be linked, or unlinked, from the book's own page.
2. The server starts on such pairs by itself within half a minute, books you
   have begun first. The first time, it downloads a speech model from GitHub
   (about 200 MB, kept in `/config/aligner`). Progress shows on the book's
   page and under Settings, where you can also queue a pair again or cancel
   one.

The aligner runs only while there is a book to line up; in between it uses
no processor time or memory. While it runs it uses half the processor's
cores, four at most (more do not make it faster), at low priority, so that
everything else goes first. It needs about 600 MB of memory then.

How long it takes: on four cores of a cloud machine, Whisper `tiny.en`
transcribed 24 minutes of narration in 94 seconds and `base.en` in 163
seconds, so roughly a tenth of a book's running time. A 10-hour audiobook
is about an hour of work, once. A NAS with a weaker CPU will take longer.

### Settings

All optional, on the server's container:

| Variable | Default | Meaning |
| --- | --- | --- |
| `ALIGN` | `true` | `false` turns the built-in aligner off. |
| `ALIGN_MODEL` | `base.en` | `tiny.en`, `base.en`, `small.en`, `medium.en` for English; `tiny`, `base`, `small`, `medium` for other languages. Bigger is slower and a little more exact. |
| `ALIGN_THREADS` | half the cores, at most 4 | CPU threads to use. |
| `ALIGN_AUTO` | `true` | `false` to line up only the books someone asks for, and to leave scanned PDFs alone until then. |
| `ALIGN_LANGUAGES` | `eng` | The languages scanned PDFs are in: see [below](#scanned-pdfs). |

Without Docker the server has no aligner until `ALIGN_WORKER` names
`tools/align/worker.py`, with `pip install -r tools/align/requirements.txt`
done for the `python3` on the path (or the one in `ALIGN_PYTHON`).

### On another computer

If the server's machine is slow, a faster one can do the listening. Set
`ALIGN=false` on the server, or leave it on to have both work, each on its
own book. On the other computer run the `ghcr.io/ptrsuk/books-aligner:edge`
image (`docker compose --profile align up -d` with the reference file), or
without Docker: `pip install -r tools/align/requirements.txt`, then
`BOOKS_SERVER=... BOOKS_TOKEN=... python3 tools/align/worker.py`, on Linux,
macOS or Windows. Its settings:

| Variable | Default | Meaning |
| --- | --- | --- |
| `BOOKS_SERVER` | | Address of the server, for example `http://books:8080`. |
| `BOOKS_TOKEN`, or `BOOKS_USER` and `BOOKS_PASSWORD` | | An administrator's device token, or an account to sign in with. |
| `ALIGN_MODEL` | `base.en` | `tiny.en`, `base.en`, `small.en`, `medium.en` for English; `tiny`, `base`, `small`, `medium` for other languages. |
| `ALIGN_MODEL_DIR` | `/models` in the image | Where models are kept. Mount a volume. |
| `ALIGN_THREADS` | all cores | CPU threads to use. |
| `ALIGN_POLL_SECONDS` | `30` | How often to look for work. |
| `ALIGN_AUTO` | `1` | `0` to line up only the books someone asks for. |
| `ALIGN_LANGUAGES` | `eng` | The languages scanned PDFs are in: see [below](#scanned-pdfs). |
| `ALIGN_LISTEN` | `1` | `0` to only read scanned PDFs: no speech model is downloaded. |
| `ALIGN_ONCE` | | Set to `1` to stop when the queue is empty. |
| `ALIGN_NAME` | the machine's name | What the job list calls it. |
| `PUID`, `PGID` | `1000` | In the container: the user and group that work and own the models folder. |

It waits for a server that is not up yet, tries a broken download again, and
keeps its sign-in beside the models so that restarts do not add devices to
the account. Models come from the
[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) project's releases on
GitHub.

### Scanned PDFs

The aligner looks once at every PDF in the library. If most pages are
pictures without words, it reads the words off them with
[Tesseract](https://github.com/tesseract-ocr/tesseract), which is part of both
images, and stores them with their place on the page (`GET
/api/editions/{id}/scan`). The book can then be searched in the web reader and
the app, its text can be selected, and it can be lined up with its
audiobook. The file itself is not changed. A page takes a second or two, and no speech model
is needed.

English is built in. For another language, make an image of your own with its
data added and name the languages:

```dockerfile
FROM ghcr.io/ptrsuk/books-server:edge
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr-deu
ENV ALIGN_LANGUAGES=eng+deu
```

Old, crooked or faint scans come out with mistakes, and some words will then not
be found. Without Docker, install `tesseract` where the worker runs; without it
scanned PDFs are left as they are.

### By hand, from a transcript

`tools/align/align.py` does only the matching, needs nothing but Python
3.11, and accepts a transcript from any Whisper tool (openai-whisper or
faster-whisper JSON, WhisperX, or whisper.cpp's `-ojf` output):

```sh
python3 tools/align/align.py --transcript book.json \
    --server https://books.example.org --token bks_... \
    --ebook <epub edition id> --audio <audio edition id>

# Or offline, from files:
python3 tools/align/align.py --epub book.epub --transcript 01.json 02.json \
    --durations-ms 3541000,3620000 --out map.json
```

An audiobook that tells the book too differently is stored as that, and the
apps say so (see below). Run by hand the tool takes EPUBs only; the aligner
also takes PDFs.

## PDFs, and audiobooks that differ from the book

**PDFs** are read page by page (`tools/align/pdf.py`, with PDFium). A PDF is
lined up when its title has no EPUB; where there is one, that is used, as its
text is cleaner. A scanned PDF is only pictures of pages; its words are read
off them first, as described [below](#scanned-pdfs).

**An audiobook that differs from the book** is not kept in step with it. When
less than half of what is said is found in the book, it is a different version
(a rewritten full-cast one, say), another book, or in another language. The
apps then say so: Read and Listen open the other form where it was left, and
nothing is guessed. A shortened reading in the book's own words does line up,
as nearly all that is said is in the book.

Two radio dramas of 1938 were tried against their novels: 25% of the words of
*Dracula* and 28% of *Treasure Island* were found, so both count as different
versions. A plain reading of *Moby-Dick* is far above the line. Matched
against each other's novel, the dramas gave nothing.

## How the matching works

A recogniser mishears words, and a narration is never exactly the book:
there are opening credits, unread footnotes, a skipped index. So the tool
does not expect the two texts to be equal. It looks for phrases of eight
words that occur exactly once in both, keeps the ones that appear in the
same order, and uses them as fixed points. It then repeats this with shorter
phrases inside each stretch between two fixed points, and finishes with a
word-by-word comparison of what is left. Matches that stand alone (a few
words of the credits that also occur in a preface) are dropped, unless they
are a line of six words or more between two passages that are certain. Text with no
counterpart stays unmatched and gets no entry in the map.

The audio is cut at pauses into pieces of at most 15 seconds before it is
transcribed, and the words of a piece are spread evenly over it. The pauses
come from a voice detector, which misses most speech that has music under it;
so what it leaves out is transcribed as well, unless it is silent. That is
exact enough to land on the right sentence.

## How well it works

**A real recording.** The LibriVox reading of Moby-Dick, chapters 1 and 2
(24 minutes, read by Stewart Wills), against the full text of the novel. The
EPUB 3 sample this comes from (`moby-dick-mo.epub`, from the IDPF samples)
carries hand-made timings, which serve as the truth.

| | Whisper tiny.en | Whisper base.en |
| --- | --- | --- |
| Narration found in the book | 91% | 93% |
| Sentences of the two chapters placed | 165 of 168 | 163 of 168 |
| Error against the hand-made timings, median | 0.50 s | 0.50 s |
| Error, worst | 1.27 s | 1.27 s |
| Placed outside the two chapters (wrongly) | 0 | 0 |
| Time to transcribe, 4 cores | 94 s | 163 s |

The remaining half second is mostly a constant: the hand-made timings start
a sentence in the pause before it, the tool at its first sound. The whole
pipeline (queue a job, worker downloads the model, transcribes, stores the
map, the jump API answers) was run against a live server with this pair.
The transcript and timings are kept as a test (`tools/align/fixtures`).

**A made-up book.** 90,000 words read with 6% recognition errors, an unread
front matter and an unread notes chapter: over 97% of sentences placed, half
of them within half a second, about a second of computing. The text of the
whole of Moby-Dick (217,000 words) with simulated errors takes 1.3 seconds.

**Many files.** The same 24 minutes cut into five MP3 files, in a different
folder from the EPUB and tagged "Moby Dick" where the EPUB says
"Moby-Dick": the scanner paired them, the aligner placed 161 sentences
(92% of the narration found), and the times stay true across the file
boundaries (within 0.3 to 0.9 s of the hand-made timings in every file).

**Not yet tried:** a whole audiobook of many hours from start to finish; other languages; a narration that departs a lot from the
text (abridged editions will mostly fail the "half the narration" rule, on
purpose).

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
- In a PDF each page is a resource, with `href` `page=12`, as in the
  fragment of a PDF locator. It may also have `lines`: one
  `[start, x, y, width, height]` for each line, with the offset in the page's
  text where the line starts and its box as fractions of the page as shown,
  from the top left. That is how a sentence is marked on the page.
- `loose: true` at the top level means less than half of the narration was
  found in the book. The server then lists the pair under `differs_from`
  instead of `aligned_with`, and the two are not kept in step.
- Each point is `[resource index, character offset, audio milliseconds]`:
  the sentence that starts at that offset in that chapter is spoken at that
  time, counted from the start of the whole audiobook (as `position_ms` in
  an audio locator). Points are sorted, and rise in both book order and
  time.
- `words`, when there, has one list for each point: the later words of its
  sentence as flat pairs `[characters on, milliseconds on, ...]`, each counted
  from the pair before it and the first from the point. The apps mark the
  word being said with them. Maps made before December 2026 have none, and
  words the transcript heard differently are left out.
- There is about one point per sentence. Sentences that could not be placed
  have none.
- Offsets count characters of the chapter's text with tags removed and
  whitespace collapsed. A reader turns one into a locator with
  `progression = offset / chars`, which is exact enough to land on the right
  screen; it can then find the exact sentence by its words.

**Reading to listening:** take the last point at or before the reader's
place (chapter, then `progression * chars`) and play from its time. Only
points of the same chapter count; before a chapter's first point, use that
first point. **Listening to reading:** take the last point at or before the
current time and open its chapter at `offset / chars`. If the nearest point
is far away (the place is in an unmatched stretch) say so instead of
jumping. The server does both lookups for the apps: see "Jumping between
reading and listening" in [api.md](api.md).

## Approaches looked at (December 2026)

| Approach | How it works | Verdict |
| --- | --- | --- |
| **Transcribe, then match text** (Whisper family: faster-whisper, whisper.cpp, WhisperX) | Speech recogniser gives words with times; text matching finds them in the book. | **Chosen.** Tolerates narration that differs from the book, needs no chapter markers, MIT/BSD tools, runs on CPU, Apple Silicon or GPU. Word times from plain Whisper can drift by up to a second; WhisperX tightens them with a second model. Sentence-level switching does not need better. |
| **CTC forced alignment** (Meta MMS, wav2vec2, as in Storyteller's newer aligner and WhisperX's second pass) | An acoustic model scores every 20 ms of audio against the known text; a Viterbi pass finds the best path. | More exact (word-level, tens of ms) and needs no transcription, but must first find which text goes with which audio, and suffers where the narration departs from the text. A good second stage later, for word-by-word highlighting. |
| **aeneas** | Synthesises the text with a TTS voice and warps it onto the recording (DTW). | Light on CPU, but needs matching chapter files on both sides, breaks on skipped or extra passages, and is no longer maintained. Rejected. |
| **Storyteller** | A complete self-hosted service that produces EPUB 3 files with Media Overlays. | The closest existing project and worth interoperating with: a reader could also accept its EPUBs. It is its own server with its own library, so not a component to embed. A later import of Media Overlays (SMIL) into `books-align-1` would let people reuse books they already aligned. |
| **Narrated EPUBs from TTS** | Generate the audio from the text, so the timings are known. | Solves a different problem (no human narrator). Out of scope. |

## Open questions

- Other languages: the matching is language-neutral except for word
  splitting, which assumes spaces between words (so not Chinese, Japanese or
  Thai yet).
- Word-by-word marking uses the transcript's own word times, which can be
  some tenths of a second off. The CTC pass would make them more exact.
- EPUBs that already carry Media Overlays (from Storyteller, for example)
  can be converted with `align.read_media_overlays` instead of being aligned
  again; the sample library script does this. It is not yet wired into the
  server or the aligner, which would have to match the audio inside the EPUB
  to the audiobook edition.
- Running heads and page numbers of a PDF count as text of the page. They do
  not match anything, but are marked along with a sentence that runs over
  the page.
