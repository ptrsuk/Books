#!/usr/bin/env python3
"""Make a small library of awkward books, for testing readers and players.

    python3 tools/synth-library/awkward.py /tmp/awkward

Each file exercises one thing that real libraries contain and that readers
get wrong: fixed-layout pages, right-to-left and vertical text, one enormous
chapter, hundreds of tiny ones, footnotes, tables, SVG and MathML, odd file
names, books with no contents list, and files that are broken in various
ways. PDFs come with mixed page sizes, rotated pages, an outline, 600 pages,
or no text at all. Audiobooks (made only if ffmpeg is installed) have many
tracks, many chapter marks, uncommon formats, or are damaged.

Everything is generated; nothing is downloaded. Python 3.9+, no packages.
"""
import os, random, shutil, struct, subprocess, sys, zipfile, zlib

if len(sys.argv) != 2:
    sys.exit(__doc__)
ROOT = sys.argv[1]
rng = random.Random(7)
WORDS = ("the of and a to in is you that it he was for on are as with his they I at be this have from or one had by "
         "word but not what all were we when your can said there use an each which she do how their if will up other "
         "about out many then them these so some her would make like him into time has look two more write go see "
         "river garden window letter evening morning quietly suddenly remembered answered").split()

def sentence(n=None):
    n = n or rng.randint(6, 22)
    s = " ".join(rng.choice(WORDS) for _ in range(n))
    return s[0].upper() + s[1:] + "."

def para(n=None):
    return " ".join(sentence() for _ in range(n or rng.randint(3, 7)))

def png(w, h, rgb):
    """A flat-colour PNG with a lighter band, so scaling and cropping are visible."""
    rows = b""
    for y in range(h):
        c = bytes(min(255, v + 60) for v in rgb) if h // 3 < y < h // 2 else bytes(rgb)
        rows += b"\x00" + c * w
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + \
        chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b"")

CONTAINER = ('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
             '<rootfiles><rootfile full-path="{opf}" media-type="application/oebps-package+xml"/></rootfiles></container>')
XHTML = ('<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" '
         'xmlns:epub="http://www.idpf.org/2007/ops" lang="{lang}" dir="{dir}"><head><title>{title}</title>'
         '<meta charset="utf-8"/>{head}</head><body>{body}</body></html>')

def page(title, body, lang="en", direction="ltr", head=""):
    return XHTML.format(title=title, body=body, lang=lang, dir=direction, head=head)

def path_for(author, title, ext="epub"):
    d = os.path.join(ROOT, author, title)
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, f"{title}.{ext}")

def epub(author, title, chapters, *, lang="en", version="3.0", extra_meta="", spine_attrs="", toc=True,
         files=None, opf_dir="OEBPS", cover=True, itemref_attrs=None, deflate_mimetype=False, write_title=True,
         nested_toc=False, encryption=None, file_title=None):
    """chapters: list of (file name, heading, xhtml text). Returns the path."""
    files = dict(files or {})
    out = path_for(author, file_title or title)
    pre = opf_dir + "/" if opf_dir else ""
    manifest, spine = [], []
    for i, (name, heading, _) in enumerate(chapters):
        props = ' properties="svg mathml"' if "<svg" in chapters[i][2] or "<math" in chapters[i][2] else ""
        manifest.append(f'<item id="c{i}" href="{name.replace(" ", "%20")}" media-type="application/xhtml+xml"{props}/>')
        spine.append(f'<itemref idref="c{i}"{(itemref_attrs or {}).get(i, "")}/>')
    for i, name in enumerate(files):
        kind = {"png": "image/png", "css": "text/css", "svg": "image/svg+xml", "jpg": "image/jpeg"}.get(name.rsplit(".", 1)[-1], "application/octet-stream")
        manifest.append(f'<item id="f{i}" href="{name}" media-type="{kind}"/>')
    if cover:
        files["cover.png"] = png(300, 450, (rng.randint(40, 180), rng.randint(40, 180), rng.randint(40, 180)))
        manifest.append('<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>')
    if toc:
        manifest.append('<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>')
        manifest.append('<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>')
    meta = (f'<dc:title>{title}</dc:title>' if write_title else "") + f'<dc:creator>{author}</dc:creator>' \
        f'<dc:language>{lang}</dc:language><dc:identifier id="id">urn:uuid:{rng.getrandbits(96):024x}</dc:identifier>' \
        '<meta property="dcterms:modified">2026-12-01T00:00:00Z</meta>' + ('<meta name="cover" content="cover"/>' if cover else "") + extra_meta
    toc_attr = ' toc="ncx"' if toc else ""
    opf = (f'<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="{version}" '
           f'unique-identifier="id" xml:lang="{lang}"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">{meta}</metadata>'
           f'<manifest>{"".join(manifest)}</manifest><spine{toc_attr}{spine_attrs}>{"".join(spine)}</spine></package>')
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(zipfile.ZipInfo("mimetype"), "application/epub+zip",
                   zipfile.ZIP_DEFLATED if deflate_mimetype else zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", CONTAINER.format(opf=pre + "content.opf"))
        if encryption:
            z.writestr("META-INF/encryption.xml", encryption)
        z.writestr(pre + "content.opf", opf)
        for name, _, text in chapters:
            z.writestr(pre + name, text)
        for name, data in files.items():
            z.writestr(pre + name, data)
        if toc:
            def entries(items):
                return "".join(f'<li><a href="{n.replace(" ", "%20")}">{h}</a></li>' for n, h, _ in items)
            if nested_toc:
                groups = [chapters[i:i + 5] for i in range(0, len(chapters), 5)]
                ol = "".join(f'<li><a href="{g[0][0]}">Part {k + 1}</a><ol>{entries(g)}</ol></li>' for k, g in enumerate(groups))
            else:
                ol = entries(chapters)
            z.writestr(pre + "nav.xhtml", page("Contents", f'<nav epub:type="toc"><h1>Contents</h1><ol>{ol}</ol></nav>', lang))
            z.writestr(pre + "toc.ncx", '<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap>' +
                       "".join(f'<navPoint id="n{i}" playOrder="{i + 1}"><navLabel><text>{h}</text></navLabel><content src="{n.replace(" ", "%20")}"/></navPoint>'
                               for i, (n, h, _) in enumerate(chapters)) + "</navMap></ncx>")
    return out

def plain_chapters(count, paragraphs=12, prefix="ch"):
    return [(f"{prefix}{i + 1}.xhtml", f"Chapter {i + 1}",
             page(f"Chapter {i + 1}", f"<h1>Chapter {i + 1}</h1>" + "".join(f"<p>{para()}</p>" for _ in range(paragraphs))))
            for i in range(count)]

# ---------------------------------------------------------------- EPUBs
A = "Awkward Books"

# 1. Everything a novel with apparatus contains.
css = "body{font-family:serif} h1{text-align:center;margin:2em 0} table{border-collapse:collapse;width:100%} td,th{border:1px solid #888;padding:.3em} " \
      "pre{white-space:pre;overflow:auto} .wide{width:1800px;background:#ddd} aside{font-size:.9em;margin:1em 2em} figure{margin:1em 0;text-align:center} img{max-width:100%}"
rich = "<h1>Apparatus</h1>" \
    f'<p>{para()} A note follows<a epub:type="noteref" href="#fn1" id="r1">1</a>. {para()}</p>' \
    f'<aside epub:type="footnote" id="fn1"><p>1. {sentence()} <a href="#r1">Back</a></p></aside>' \
    "<table><tr><th>Year</th><th>Place</th><th>Event</th><th>Notes that run on for quite a long way</th></tr>" + \
    "".join(f"<tr><td>{1800 + i}</td><td>{sentence(2)}</td><td>{sentence(5)}</td><td>{sentence(14)}</td></tr>" for i in range(14)) + "</table>" \
    '<figure><img src="plate.png" alt="A wide plate"/><figcaption>A plate much wider than a phone.</figcaption></figure>' \
    '<figure><img src="tall.png" alt="A tall plate"/><figcaption>A plate much taller than a page.</figcaption></figure>' \
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200" width="100%"><rect width="400" height="200" fill="#246"/>' \
    '<circle cx="200" cy="100" r="70" fill="#fc3"/><text x="200" y="108" text-anchor="middle" font-size="24">Inline SVG</text></svg>' \
    '<p>Mathematics: <math xmlns="http://www.w3.org/1998/Math/MathML"><mfrac><mrow><mi>a</mi><mo>+</mo><mi>b</mi></mrow><mn>2</mn></mfrac>' \
    '<mo>=</mo><msqrt><mi>x</mi></msqrt></math></p>' \
    "<pre>" + "\n".join("    " * (i % 4) + "let value_%d = compute(%s)  // a line of code that is far too long for any page width at all" % (i, ", ".join("argument%d" % j for j in range(8))) for i in range(12)) + "</pre>" \
    '<p>Averyveryverylongwordwithnobreaks' + "abcdefghij" * 30 + f' and a URL https://example.org/{"path/" * 30}. {para()}</p>' \
    '<div class="wide">A box 1800 pixels wide.</div>' \
    f'<blockquote><p>{para()}</p></blockquote><ul>' + "".join(f"<li>{sentence()}</li>" for _ in range(8)) + "</ul><hr/>" \
    f'<p lang="grc">μῆνιν ἄειδε θεὰ Πηληϊάδεω Ἀχιλῆος</p><p lang="zh">天地玄黃 宇宙洪荒 日月盈昃 辰宿列張</p><p>Emoji: 📚🎧 👩🏽‍🚀 🇬🇧. Combining: é ñ ǘ.</p>'
chapters = plain_chapters(3) + [("apparatus.xhtml", "Apparatus", page("Apparatus", rich, head='<link rel="stylesheet" href="style.css"/>'))] + plain_chapters(2, prefix="end")
epub(A, "Tables, Notes and Pictures", chapters,
     files={"style.css": css, "plate.png": png(2400, 600, (120, 60, 30)), "tall.png": png(500, 3000, (30, 90, 120))})

# 2. Fixed layout (a picture book or comic).
fx = []
for i in range(12):
    body = f'<div style="position:absolute;left:0;top:0;width:1200px;height:1600px;background:hsl({i * 30},60%,80%)">' \
           f'<img src="page.png" style="position:absolute;left:100px;top:200px;width:1000px;height:900px" alt=""/>' \
           f'<p style="position:absolute;left:100px;top:1200px;width:1000px;font-size:60px;margin:0">Page {i + 1}. {sentence(8)}</p></div>'
    fx.append((f"p{i + 1}.xhtml", f"Page {i + 1}", page(f"Page {i + 1}", body, head='<meta name="viewport" content="width=1200, height=1600"/>')))
epub(A, "Fixed Layout Picture Book", fx, files={"page.png": png(1000, 900, (200, 120, 60))},
     extra_meta='<meta property="rendition:layout">pre-paginated</meta><meta property="rendition:spread">landscape</meta>',
     itemref_attrs={i: f' properties="page-spread-{"right" if i % 2 == 0 else "left"}"' for i in range(12)})

# 3. Right to left.
ar = "في البدء كان النهر يجري بهدوء بجانب الصفصاف والحديقة القديمة حيث جلس الكاتب يتذكر رسائل المساء"
he = "בראשית היה הנהר זורם בשקט ליד הערבות והגן הישן שבו ישב הסופר ונזכר במכתבי הערב"
rtl = [(f"r{i + 1}.xhtml", f"الفصل {i + 1}", page(f"الفصل {i + 1}", f"<h1>الفصل {i + 1}</h1>" + "".join(
    f"<p>{' '.join([ar] * rng.randint(2, 5))}. English words and 1234 in the middle. {he}.</p>" for _ in range(14)), lang="ar", direction="rtl")) for i in range(5)]
epub(A, "Right to Left", rtl, lang="ar", spine_attrs=' page-progression-direction="rtl"')

# 4. Vertical Japanese.
ja = "吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。"
vert = [(f"v{i + 1}.xhtml", f"第{i + 1}章", page(f"第{i + 1}章", f"<h1>第{i + 1}章</h1>" + "".join(f"<p>{ja * rng.randint(2, 5)}<ruby>漢字<rt>かんじ</rt></ruby></p>" for _ in range(16)),
                                                 lang="ja", head="<style>html{writing-mode:vertical-rl;-webkit-writing-mode:vertical-rl;-epub-writing-mode:vertical-rl}</style>")) for i in range(4)]
epub(A, "Vertical Japanese", vert, lang="ja", spine_attrs=' page-progression-direction="rtl"')

# 5. One enormous chapter (about 3 MB of text), and 6. six hundred tiny ones.
huge = "<h1>The Only Chapter</h1>" + "".join(f"<p>{para(8)}</p>" for _ in range(6000))
epub(A, "One Enormous Chapter", [("all.xhtml", "The Only Chapter", page("The Only Chapter", huge))])
epub(A, "Six Hundred Chapters", plain_chapters(600, paragraphs=2), nested_toc=True)

# 7. No contents list, no title, no cover; EPUB 2 with a compressed mimetype.
epub(A, "No Contents List", plain_chapters(6), toc=False)
epub(A, "No Title Inside", plain_chapters(3), write_title=False, cover=False)
epub(A, "Old EPUB 2", plain_chapters(5), version="2.0", deflate_mimetype=True, opf_dir="")

# 8. Odd names inside the archive.
odd = [("part one/chapter 1.xhtml", "Spaces", page("Spaces", f"<h1>Spaces in the name</h1><p>{para()}</p>" * 6)),
       ("часть/глава-2.xhtml", "Cyrillic", page("Cyrillic", f"<h1>Кириллица</h1><p>{para()}</p>" * 6)),
       ("a+b&c (d)#1.xhtml", "Punctuation", page("Punctuation", f"<h1>Punctuation</h1><p>{para()}</p>" * 6)),
       ("deep/er/and/deeper/still/c4.xhtml", "Deep folders", page("Deep", f"<h1>Deep</h1><p>{para()}</p>" * 6))]
try:
    epub(A, "Odd File Names", odd)
except Exception as e:  # the generator's own href escaping is deliberately naive
    print("odd names skipped:", e)

# 9. Chapters that are not well-formed XML (many real books), and ones that are missing.
tag_soup = "<html><head><title>Soup</title></head><body><h1>Tag soup<p>An unclosed paragraph<br>a bare break &nbsp; an entity &copy; " \
           f"<b><i>crossed</b></i> tags <img src=missing.png> {para()}<p>{para()}</body>"
epub(A, "Tag Soup", plain_chapters(1) + [("soup.xhtml", "Soup", tag_soup)] + plain_chapters(1, prefix="after"))
p = epub(A, "Missing Chapter", plain_chapters(4))
with zipfile.ZipFile(p) as zin, zipfile.ZipFile(p + ".tmp", "w", zipfile.ZIP_DEFLATED) as zout:
    for item in zin.infolist():
        if not item.filename.endswith("ch3.xhtml"):
            zout.writestr(item.filename, zin.read(item.filename), zipfile.ZIP_STORED if item.filename == "mimetype" else zipfile.ZIP_DEFLATED)
os.replace(p + ".tmp", p)
epub(A, "Empty Chapters", [("e1.xhtml", "Empty", page("Empty", "")), ("e2.xhtml", "Only a picture", page("Picture", '<img src="only.png" alt=""/>')),
                             ("e3.xhtml", "Words", page("Words", f"<p>{para()}</p>"))], files={"only.png": png(800, 1200, (90, 30, 90))})

# 10. Marked as copy-protected.
epub(A, "Copy Protected", plain_chapters(3), encryption=(
    '<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">'
    '<enc:EncryptedData><enc:EncryptionMethod Algorithm="http://ns.adobe.com/adept/xmlenc#aes128-cbc"/>'
    '<enc:CipherData><enc:CipherReference URI="OEBPS/ch1.xhtml"/></enc:CipherData></enc:EncryptedData></encryption>'))

# 11. Broken files.
B = "Broken Files"
good = epub(B, "Truncated Archive", plain_chapters(8))
data = open(good, "rb").read()
open(good, "wb").write(data[: len(data) // 2])
open(path_for(B, "Zero Bytes"), "wb").close()
open(path_for(B, "Not an EPUB at All"), "wb").write(b"%PDF-1.4\nthis is not a zip archive\n" + rng.randbytes(4000))
with zipfile.ZipFile(path_for(B, "No Container"), "w") as z:
    z.writestr("mimetype", "application/epub+zip")
    z.writestr("OEBPS/ch1.xhtml", page("Lost", f"<p>{para()}</p>"))
with zipfile.ZipFile(path_for(B, "Broken Package File"), "w") as z:
    z.writestr("mimetype", "application/epub+zip")
    z.writestr("META-INF/container.xml", CONTAINER.format(opf="content.opf"))
    z.writestr("content.opf", "<package><metadata><dc:title>Broken Package File</dc:title><manifest><item id=")
with zipfile.ZipFile(path_for(B, "Empty Spine"), "w") as z:
    z.writestr("mimetype", "application/epub+zip")
    z.writestr("META-INF/container.xml", CONTAINER.format(opf="content.opf"))
    z.writestr("content.opf", '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">'
               '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Empty Spine</dc:title><dc:creator>Broken Files</dc:creator>'
               '<dc:language>en</dc:language><dc:identifier id="id">x</dc:identifier></metadata><manifest/><spine/></package>')

# ---------------------------------------------------------------- PDFs
def pdf(author, title, pages, *, outline=False, text=True, truncate=False, info_title=True):
    """pages: list of (width, height, rotation). A small, valid PDF written by hand."""
    objs = {}
    def add(n, body):
        objs[n] = body
    n_pages = len(pages)
    first_page = 4
    kids = " ".join(f"{first_page + 2 * i} 0 R" for i in range(n_pages))
    add(1, f"<< /Type /Catalog /Pages 2 0 R{' /Outlines %d 0 R /PageMode /UseOutlines' % (first_page + 2 * n_pages) if outline else ''} >>".encode())
    add(2, f"<< /Type /Pages /Kids [{kids}] /Count {n_pages} >>".encode())
    add(3, b"<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>")
    for i, (w, h, rot) in enumerate(pages):
        lines = [f"0.{(i * 37) % 9}5 0.8 0.9 rg 36 {h - 90} {w - 72} 54 re f 0 g"]
        if text:
            lines += ["BT /F1 22 Tf 48 %d Td (%s - page %d of %d) Tj ET" % (h - 72, title.replace("(", "").replace(")", ""), i + 1, n_pages)]
            y = h - 130
            k = 1
            while y > 60:
                lines.append("BT /F1 12 Tf 48 %d Td (Page %d, line %d: %s) Tj ET" % (y, i + 1, k, sentence(10).replace("(", "").replace(")", "")))
                y -= 18
                k += 1
        else:
            lines += [f"0.2 0.4 0.{j % 9} rg {40 + j * 23 % (w - 120)} {60 + j * 53 % (h - 160)} 80 60 re f" for j in range(40)]
        stream = zlib.compress("\n".join(lines).encode())
        add(first_page + 2 * i, f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w} {h}] /Rotate {rot} /Resources << /Font << /F1 3 0 R >> >> /Contents {first_page + 2 * i + 1} 0 R >>".encode())
        add(first_page + 2 * i + 1, b"<< /Length %d /Filter /FlateDecode >>\nstream\n" % len(stream) + stream + b"\nendstream")
    nxt = first_page + 2 * n_pages
    if outline:
        marks = list(range(0, n_pages, max(1, n_pages // 12)))
        add(nxt, f"<< /Type /Outlines /First {nxt + 1} 0 R /Last {nxt + len(marks)} 0 R /Count {len(marks)} >>".encode())
        for j, p in enumerate(marks):
            links = (f" /Prev {nxt + j} 0 R" if j else "") + (f" /Next {nxt + j + 2} 0 R" if j < len(marks) - 1 else "")
            add(nxt + 1 + j, f"<< /Title (Section {j + 1}) /Parent {nxt} 0 R{links} /Dest [{first_page + 2 * p} 0 R /Fit] >>".encode())
        nxt += 1 + len(marks)
    add(nxt, (f"<< /Title ({title}) /Author ({author}) >>" if info_title else "<< >>").encode())
    out = bytearray(b"%PDF-1.5\n%\xe2\xe3\xcf\xd3\n")
    offsets = {}
    for n in sorted(objs):
        offsets[n] = len(out)
        out += b"%d 0 obj\n" % n + objs[n] + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (nxt + 1) + b"".join(b"%010d 00000 n \n" % offsets[n] for n in range(1, nxt + 1))
    out += b"trailer\n<< /Size %d /Root 1 0 R /Info %d 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (nxt + 1, nxt, xref)
    path = path_for(author, title, "pdf")
    open(path, "wb").write(bytes(out[: len(out) // 2]) if truncate else bytes(out))
    return path

P = "Awkward Papers"
pdf(P, "Six Hundred Pages", [(612, 792, 0)] * 600, outline=True)
pdf(P, "Mixed Page Sizes", [(612, 792, 0), (842, 595, 0), (420, 595, 0), (1224, 792, 0), (200, 1400, 0), (595, 842, 0)] * 3)
pdf(P, "Rotated Pages", [(612, 792, r) for r in (0, 90, 180, 270)] * 4)
pdf(P, "Pictures Only", [(612, 792, 0)] * 20, text=False)
pdf(P, "One Page", [(612, 792, 0)])
pdf(P, "No Title Inside", [(595, 842, 0)] * 5, info_title=False)
pdf(B, "Truncated Paper", [(612, 792, 0)] * 30, truncate=True)
open(path_for(B, "Zero Byte Paper", "pdf"), "wb").close()
open(path_for(B, "Not a PDF", "pdf"), "wb").write(b"PK\x03\x04" + rng.randbytes(3000))

# ---------------------------------------------------------------- Audiobooks
ff = shutil.which("ffmpeg")
def tone(path, seconds, *, codec=None, freq=220, extra=()):
    cmd = [ff, "-v", "error", "-y", "-f", "lavfi", "-i", f"sine=frequency={freq}:duration={seconds}", "-ac", "1", "-ar", "22050"]
    cmd += (["-c:a", codec] if codec else []) + list(extra) + [path]
    subprocess.run(cmd, check=True)

if ff:
    S = "Awkward Listening"
    d = os.path.join(ROOT, S, "Eighty Tracks"); os.makedirs(d, exist_ok=True)
    for i in range(80):
        tone(f"{d}/{i + 1:03d} Track {i + 1}.mp3", 6, freq=200 + i * 5, extra=["-b:a", "32k"])
    d = os.path.join(ROOT, S, "Two Hundred Chapters"); os.makedirs(d, exist_ok=True)
    meta = ";FFMETADATA1\ntitle=Two Hundred Chapters\nartist=Awkward Listening\n" + "".join(
        f"[CHAPTER]\nTIMEBASE=1/1000\nSTART={i * 9000}\nEND={(i + 1) * 9000}\ntitle=Chapter {i + 1}: {sentence(4)}\n" for i in range(200))
    open(f"{d}/meta.txt", "w").write(meta)
    tone(f"{d}/raw.m4a", 1800, codec="aac", extra=["-b:a", "24k"])
    subprocess.run([ff, "-v", "error", "-y", "-i", f"{d}/raw.m4a", "-i", f"{d}/meta.txt", "-map_metadata", "1", "-map_chapters", "1",
                    "-c", "copy", f"{d}/Two Hundred Chapters.m4b"], check=True)
    os.remove(f"{d}/raw.m4a"); os.remove(f"{d}/meta.txt")
    d = os.path.join(ROOT, S, "Ten Hours"); os.makedirs(d, exist_ok=True)
    tone(f"{d}/Ten Hours.mp3", 36000, extra=["-b:a", "8k", "-ar", "8000"])
    for name, ext, codec in (("Flac Files", "flac", "flac"), ("Ogg Vorbis Files", "ogg", "libvorbis"), ("Opus Files", "opus", "libopus"), ("Wave Files", "wav", None)):
        d = os.path.join(ROOT, S, name); os.makedirs(d, exist_ok=True)
        for i in range(3):
            try:
                tone(f"{d}/{i + 1:02d} Part {i + 1}.{ext}", 20, codec=codec, extra=["-ar", "48000"] if codec == "libopus" else [])
            except subprocess.CalledProcessError:
                print("skipped", name)
                break
    d = os.path.join(ROOT, S, "Half a Second"); os.makedirs(d, exist_ok=True)
    tone(f"{d}/Half a Second.mp3", 0.5)
    d = os.path.join(ROOT, S, "Mixed Formats"); os.makedirs(d, exist_ok=True)
    tone(f"{d}/01 First.mp3", 15); tone(f"{d}/02 Second.m4a", 15, codec="aac"); tone(f"{d}/03 Third.mp3", 15, extra=["-ar", "44100", "-ac", "2"])
    d = os.path.join(ROOT, B, "Damaged Audio"); os.makedirs(d, exist_ok=True)
    tone(f"{d}/01 Fine.mp3", 10)
    open(f"{d}/02 Noise.mp3", "wb").write(rng.randbytes(60000))
    tone(f"{d}/03 Cut Short.mp3", 10)
    data = open(f"{d}/03 Cut Short.mp3", "rb").read(); open(f"{d}/03 Cut Short.mp3", "wb").write(data[: len(data) // 3])
    d = os.path.join(ROOT, B, "Empty Audio"); os.makedirs(d, exist_ok=True)
    open(f"{d}/Empty Audio.m4b", "wb").close()
else:
    print("ffmpeg not found: no audiobooks made")

count = sum(len(f) for _, _, f in os.walk(ROOT))
print(f"{count} files under {ROOT}")
