# Sample library

`make.py` builds a small library for trying a new server: three EPUBs, a PDF
and an audiobook, all public domain or freely shared, and a ready-made map
for switching between reading and listening.

```sh
# The folder must be inside the server's library.
python3 tools/demo-library/make.py --out /path/to/library/Sample \
    --server http://<your-server>:8080 --user <an administrator>
```

It downloads about 11 MB from the EPUB standards body's
[sample files](https://github.com/IDPF/epub3-samples) on GitHub, checks them
against known checksums, starts a scan, and stores the map. Without
`--server` it only makes the files. Python 3.11 or newer, nothing to install.
Running it again changes nothing. To remove the sample, delete the folder
and scan.

| Title | What it shows |
| --- | --- |
| *Moby-Dick* (EPUB and audiobook) | One title in two forms. The audiobook is the first two chapters, 24 minutes, from LibriVox (read by Stewart Wills). In chapters 1 and 2 you can switch between reading and listening at the same paragraph. |
| *Moby-Dick, Chapters 1 and 2* (PDF) | The PDF reader: 16 pages made from the same text. |
| *The Waste Land* (EPUB) | Poetry: line breaks, indents and notes. |
| *Children's Literature* (EPUB) | A long book with a deep table of contents and two authors. |

The map comes from timings that the Moby-Dick sample EPUB already carries
(EPUB Media Overlays), one per paragraph, converted by
`read_media_overlays` in [`../align/align.py`](../align/align.py). The
aligner makes finer, per-sentence maps from any audiobook: see
[docs/alignment.md](../../docs/alignment.md).

Sources and rights: *Moby-Dick* and *Children's Literature* are public
domain texts; the sample EPUB packaging is shared by the IDPF under
CC BY-SA 3.0, as is their edition of *The Waste Land*; the narration is a
LibriVox recording, dedicated to the public domain.
