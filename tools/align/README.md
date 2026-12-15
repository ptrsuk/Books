# align

Lines up an EPUB with its audiobook, so the apps can switch between reading
and listening at the same sentence.

- `align.py`: the matching. Takes an EPUB and a timestamped transcript and
  writes a `books-align-1` map. Standard library only.
- `worker.py`: the aligner. Takes jobs from a books-server, transcribes the
  audio with Whisper (through sherpa-onnx, on the CPU) and stores the maps.
  Needs `requirements.txt`; `Dockerfile` packages it.

```sh
python3 align.py --epub book.epub --transcript book.json --out map.json
python3 -m unittest test_align      # from this folder
```

Setting it up, the map format and how well it works:
[docs/alignment.md](../../docs/alignment.md).
