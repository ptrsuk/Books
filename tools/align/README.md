# align

Makes the map that lets the apps switch between an EPUB and its audiobook at
the same sentence. Prototype; standard library only.

```sh
python3 align.py --epub book.epub --transcript book.json --out map.json
python3 -m unittest test_align      # from this folder
```

How it works, the map format and how to make a transcript:
[docs/alignment.md](../../docs/alignment.md).
