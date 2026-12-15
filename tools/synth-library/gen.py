#!/usr/bin/env python3
"""Make a big library of small but valid books, for load testing the server.

    python3 tools/synth-library/gen.py /tmp/library 20000 4000 1000

writes that many EPUBs, multi-file audiobooks and PDFs, each with its own
title, author, cover and chapters. A third of the audiobooks share a title
with an EPUB, so they become two editions of one work. About 15 kB a title.
"""
import os, random, sys, zipfile

if len(sys.argv) != 5:
    sys.exit(__doc__)
root, n_epub, n_audio, n_pdf = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
fx = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "server", "tests", "fixtures")
rng = random.Random(42)
syl = ["ka","to","mi","ren","sol","va","dun","el","or","ith","an","be","cu","dra","fen","gol","hy","jo","lu","na","pe","qui","ro","sa","ti","um","vex","wy","zan"]
def word(): return "".join(rng.choice(syl) for _ in range(rng.randint(2,4))).capitalize()
authors = [f"{word()} {word()}" for _ in range(max(50, (n_epub+n_audio)//8))]
series = [f"The {word()} Cycle" for _ in range(max(10, n_epub//40))]
CONTAINER = '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
cover = open(f"{fx}/cover.png","rb").read()
def epub(path, title, author, ser):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_STORED) as z:
        z.writestr("mimetype", "application/epub+zip"); z.writestr("META-INF/container.xml", CONTAINER)
        meta = f'<meta name="calibre:series" content="{ser[0]}"/><meta name="calibre:series_index" content="{ser[1]}"/>' if ser else ""
        z.writestr("content.opf", f'<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{title}</dc:title><dc:creator>{author}</dc:creator><dc:language>en</dc:language><dc:identifier id="id">urn:uuid:{rng.getrandbits(64):x}</dc:identifier><dc:description>{" ".join(word() for _ in range(40))}</dc:description>{meta}<meta name="cover" content="cv"/></metadata><manifest><item id="cv" href="cover.png" media-type="image/png"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest><spine toc="ncx"><itemref idref="c1"/></spine></package>')
        z.writestr("cover.png", cover)
        z.writestr("c1.xhtml", f"<html><body><h1>{title}</h1><p>{' '.join(word() for _ in range(300))}</p></body></html>")
        z.writestr("toc.ncx", '<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap>' + "".join(f'<navPoint id="n{i}" playOrder="{i}"><navLabel><text>Chapter {i}</text></navLabel><content src="c1.xhtml"/></navPoint>' for i in range(1,21)) + "</navMap></ncx>")
titles = []
for i in range(n_epub):
    a = rng.choice(authors); t = f"{word()} {word()} {i}"
    s = (rng.choice(series), rng.randint(1,12)) if rng.random() < .3 else None
    titles.append((a,t)); epub(f"{root}/{a}/{t}/{t}.epub", t, a, s)
def strip(d):
    assert d[:3]==b"ID3"; n=(d[6]<<21)|(d[7]<<14)|(d[8]<<7)|d[9]; return d[10+n:]
mp3 = [strip(open(f"{fx}/track{k}.mp3","rb").read()) for k in (1,2)]
for i in range(n_audio):
    # A third are the audiobook of an existing ebook.
    a, t = rng.choice(titles) if rng.random() < .33 and titles else (rng.choice(authors), f"{word()} {word()} A{i}")
    d = f"{root}/{a}/{t}"; os.makedirs(d, exist_ok=True)
    for k in range(rng.randint(2, 12)):
        with open(f"{d}/{k+1:02d} - Part {k+1}.mp3","wb") as f: f.write(mp3[k%2] + rng.randbytes(64))
pdf = open(f"{fx}/paper.pdf","rb").read()
for i in range(n_pdf):
    a = rng.choice(authors); t = f"{word()} Paper {i}"
    os.makedirs(f"{root}/{a}", exist_ok=True)
    with open(f"{root}/{a}/{t}.pdf","wb") as f: f.write(pdf.replace(b"A Test Paper", b"Paper %06d" % i) + b"\n%" + rng.randbytes(16).hex().encode() + b"\n")
