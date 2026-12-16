#!/bin/sh
# Build the server's Docker image on this machine, from this copy of the
# source, with nothing but Docker. For when the published image is behind
# the source, or you have changed something yourself.
#
#   sh scripts/build-image.sh [IMAGE]
#
# IMAGE defaults to ghcr.io/ptrsuk/books-server:edge, the name the Unraid
# template and docker-compose.yml use, so the container picks the new image
# up when it is next recreated.
#
# It works with any Docker, including ones without BuildKit (Unraid): the
# compiling is done in the official rust and node images, and the result is
# packed with the last stage of server/Dockerfile.
#
# The first run downloads about 1 GB and needs roughly 4.5 GB of Docker
# storage while it works; afterwards it keeps the two images it compiles
# with (about 2.7 GB), so that the next build starts sooner.
# KEEP_CACHE=1 also keeps the compiler's work, which makes the next build
# much quicker. To give everything back:
#   docker volume rm books-build-cargo books-build-target
#   docker image rm rust:1-trixie node:22-slim
set -eu

IMAGE=${1:-ghcr.io/ptrsuk/books-server:edge}
# Extra arguments for the two build containers, for example proxy settings.
DOCKER_RUN_ARGS=${DOCKER_RUN_ARGS:-}
PDFIUM_VERSION=$(sed -n 's/^ARG PDFIUM_VERSION=//p' "$(dirname "$0")/../server/Dockerfile")
ROOT=$(cd "$(dirname "$0")/.." && pwd)

case "$(uname -m)" in
  x86_64 | amd64) pdfium=x64 ;;
  aarch64 | arm64) pdfium=arm64 ;;
  *) echo "unsupported machine: $(uname -m)" >&2; exit 1 ;;
esac
command -v docker >/dev/null || { echo "docker is not installed" >&2; exit 1; }

OUT="$ROOT/.image-build"
rm -rf "$OUT"
mkdir -p "$OUT/pdfium" "$OUT/etc/ssl/certs" "$OUT/server"
started=$(date +%s)

echo "== 1 of 3: the server (the long part: about 4 minutes on four fast cores, longer on a small machine)"
# shellcheck disable=SC2086
docker run --rm $DOCKER_RUN_ARGS \
  -v "$ROOT/server:/src:ro" \
  -v "$OUT:/out" \
  -v books-build-cargo:/usr/local/cargo/registry \
  -v books-build-target:/target \
  -e CARGO_TARGET_DIR=/target \
  -w /src \
  rust:1-trixie sh -euc "
    cargo build --release --locked
    cp /target/release/books-server /out/books-server
    cp /etc/ssl/certs/ca-certificates.crt /out/etc/ssl/certs/
    curl -fsSL 'https://github.com/bblanchon/pdfium-binaries/releases/download/chromium%2F${PDFIUM_VERSION}/pdfium-linux-${pdfium}.tgz' \
      | tar -xz -C /out/pdfium lib/libpdfium.so LICENSE
  "

echo "== 2 of 3: the web reader"
# shellcheck disable=SC2086
docker run --rm $DOCKER_RUN_ARGS \
  -v "$ROOT/web:/src:ro" \
  -v "$ROOT/docs:/docs:ro" \
  -v "$OUT:/out" \
  node:22-slim sh -euc "
    cp -r /src /tmp/web
    # The guide the reader shows is the documentation's own file, one folder up from web/.
    mkdir -p /tmp/docs
    cp /docs/https.md /tmp/docs/
    cd /tmp/web
    rm -rf node_modules dist
    npm ci --no-audit --no-fund
    npx vite build
    cp -r dist /out/web-dist
  "

echo "== 3 of 3: the image"
cp "$ROOT/server/docker-entrypoint.sh" "$OUT/server/"
# The last stage of the real Dockerfile, taking the files from here
# instead of from the build stages.
awk '/^FROM /{buf=""} {buf=buf $0 "\n"} END{printf "%s", buf}' "$ROOT/server/Dockerfile" \
  | sed -e 's#^COPY --from=build /#COPY #' -e 's#^COPY --from=web /src/web/dist#COPY web-dist#' \
  > "$OUT/Dockerfile"
if grep -q -e '--from=' "$OUT/Dockerfile"; then
  echo "server/Dockerfile has a build stage this script does not know" >&2
  exit 1
fi
docker build -t "$IMAGE" "$OUT"

rm -rf "$OUT"
if [ "${KEEP_CACHE:-0}" != 1 ]; then
  docker volume rm books-build-cargo books-build-target >/dev/null
fi

echo
echo "== built $IMAGE in $(( ($(date +%s) - started) / 60 )) minutes"
docker image ls "$IMAGE"
echo
echo "The running container still uses the old image until it is recreated:"
echo "  Unraid: Docker page, click the container, Edit, then Apply."
echo "          Not 'force update': that downloads the published image again."
echo "  Compose: docker compose up -d"
