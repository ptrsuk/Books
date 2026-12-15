# The aligner: an optional companion to books-server that listens to
# audiobooks and lines them up with their ebooks. See docs/alignment.md.
#
#   docker build -t books-aligner tools/align
FROM python:3.13-slim

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY align.py worker.py ./

# Speech models are downloaded here on first use (75 MB to 1.5 GB each);
# mount a volume to keep them.
ENV ALIGN_MODEL_DIR=/models \
    PYTHONUNBUFFERED=1
RUN mkdir /models && chown 1000:1000 /models
VOLUME /models
USER 1000:1000

CMD ["python", "worker.py"]
