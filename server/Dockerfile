# syntax=docker/dockerfile:1
#
# Build from the repository root:
#   docker build -f server/Dockerfile -t books-server .
#
# The build stage always runs on the build machine's own architecture and
# cross-compiles when the target differs, so multi-arch builds stay fast.

FROM --platform=$BUILDPLATFORM rust:1-trixie AS build
ARG TARGETARCH
# PDFium build from https://github.com/bblanchon/pdfium-binaries/releases
ARG PDFIUM_VERSION=8206

RUN set -eux; \
    case "$TARGETARCH" in \
      amd64) triple=x86_64-unknown-linux-gnu;  gnu=x86-64-linux-gnu;  pdfium=x64 ;; \
      arm64) triple=aarch64-unknown-linux-gnu; gnu=aarch64-linux-gnu; pdfium=arm64 ;; \
      *) echo "unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    echo "$triple" > /triple; \
    rustup target add "$triple"; \
    if [ "$(dpkg --print-architecture)" != "$TARGETARCH" ]; then \
      apt-get update; \
      apt-get install -y --no-install-recommends "gcc-$gnu" "libc6-dev-$TARGETARCH-cross"; \
      rm -rf /var/lib/apt/lists/*; \
      env_triple=$(echo "$triple" | tr 'a-z-' 'A-Z_'); \
      cc=$(echo "$triple" | sed 's/-unknown//')-gcc; \
      { echo "export CARGO_TARGET_${env_triple}_LINKER=$cc"; \
        echo "export CC_$(echo "$triple" | tr - _)=$cc"; } > /cross-env; \
    else \
      : > /cross-env; \
    fi; \
    mkdir /pdfium; \
    curl -fsSL "https://github.com/bblanchon/pdfium-binaries/releases/download/chromium%2F${PDFIUM_VERSION}/pdfium-linux-${pdfium}.tgz" \
      | tar -xz -C /pdfium lib/libpdfium.so LICENSE

WORKDIR /src/server
COPY server/ ./
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/server/target,sharing=locked \
    set -eux; \
    . /cross-env; \
    triple=$(cat /triple); \
    cargo build --release --locked --target "$triple"; \
    cp "target/$triple/release/books-server" /books-server


# The web reader: static files, the same for every architecture.
FROM --platform=$BUILDPLATFORM node:22-slim AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY web/ ./
# The guides the reader shows are the documentation's own files.
COPY docs/https.md /src/docs/https.md
RUN npx vite build


# What the built-in aligner needs. The same Python as in the final stage
# (trixie has 3.13), as the packages are built for one version.
FROM python:3.13-slim-trixie AS aligner
COPY tools/align/requirements.txt /requirements.txt
RUN pip install --no-cache-dir --no-compile --target /packages -r /requirements.txt


FROM debian:trixie-slim

# The server is self-contained; Python is only for the aligner, which the
# server runs while there is an audiobook to line up with its ebook. Chapter
# markers in M4B and MP3 files are read natively; ffprobe is used as a
# fallback for other containers only if you add it (apt-get install ffmpeg)
# in a derived image.
# Tesseract reads the words off the pages of scanned books, in English; for
# another language add its data in a derived image (tesseract-ocr-deu, say)
# and set ALIGN_LANGUAGES.
# The certificate authorities are for single sign-on and for fetching the
# speech model.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates python3 tesseract-ocr \
    && rm -rf /var/lib/apt/lists/*
COPY --from=aligner /packages /opt/aligner/packages
COPY tools/align/align.py tools/align/pdf.py tools/align/worker.py /opt/aligner/

COPY --from=build /pdfium/lib/libpdfium.so /usr/local/lib/libpdfium.so
COPY --from=build /pdfium/LICENSE /usr/share/doc/pdfium/LICENSE
COPY --from=build /books-server /usr/local/bin/books-server
COPY --from=web /src/web/dist /usr/share/books/web
COPY server/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

ENV PORT=8080 \
    LIBRARY_DIRS=/library \
    CONFIG_DIR=/config \
    PDFIUM_LIB_PATH=/usr/local/lib/libpdfium.so \
    WEB_DIR=/usr/share/books/web \
    ALIGN_WORKER=/opt/aligner/worker.py \
    PYTHONPATH=/opt/aligner/packages \
    PUID=1000 \
    PGID=1000

VOLUME ["/config"]
EXPOSE 8080
# Asks /api/ready: unhealthy while the library share is not mounted, the
# data folder cannot be written or the database does not answer. A large
# library can take a while to come up after an update, hence the start period.
HEALTHCHECK --interval=30s --timeout=6s --start-period=60s --retries=3 \
    CMD ["books-server", "healthcheck"]

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["books-server"]
