# The aligner: an optional companion to books-server that listens to
# audiobooks and lines them up with their ebooks. See docs/alignment.md.
#
#   docker build -t books-aligner tools/align
FROM python:3.13-slim

# Reads the words off the pages of scanned books. For another language add
# its data in a derived image (tesseract-ocr-deu, say) and set ALIGN_LANGUAGES.
RUN apt-get update \
    && apt-get install -y --no-install-recommends tesseract-ocr \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY align.py pdf.py worker.py ./

# Speech models are downloaded here on first use (75 MB to 1.5 GB each);
# mount a volume to keep them.
ENV ALIGN_MODEL_DIR=/models \
    ALIGN_DROP_ROOT=1 \
    PYTHONUNBUFFERED=1
RUN mkdir /models && chown 1000:1000 /models
VOLUME /models
# Starts as root only to make a freshly mounted /models its own, then works
# as PUID:PGID (default 1000:1000). `--user` works too if the folder is
# already writable by that user.

CMD ["python", "worker.py"]
