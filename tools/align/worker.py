#!/usr/bin/env python3
"""The aligner: listens to audiobooks so the apps can switch between reading
and listening.

Runs beside the server (anywhere that can reach it). It asks the server for
alignment jobs, downloads the EPUB and the audio, transcribes the audio with
Whisper on the CPU, lines the two up with align.py and stores the map on the
server. The speech model is downloaded on first use and kept.

Settings (environment variables):
  BOOKS_SERVER      address of the server, e.g. http://books-server:8080
  BOOKS_TOKEN       an administrator's device token (or BOOKS_USER and
                    BOOKS_PASSWORD to sign in with)
  ALIGN_MODEL       Whisper model: tiny.en, base.en (default), small.en, or
                    tiny, base, small, medium for other languages
  ALIGN_MODEL_DIR   where models are kept (default ./models)
  ALIGN_THREADS     CPU threads to use (default: all)
  ALIGN_POLL_SECONDS  how often to look for work (default 30)
  ALIGN_AUTO        set to 0 to line up only the books somebody asks for; by
                    default every book with an audiobook is taken up
  ALIGN_LANGUAGES   the languages scanned books are in, for Tesseract, such as
                    eng (default) or eng+deu; their data must be installed
  ALIGN_LISTEN      set to 0 to read the words of scanned books only, and fetch
                    no speech model
  ALIGN_ONCE        set to 1 to stop when the queue is empty (and with exit
                    code 3 when the speech model cannot be fetched)
  ALIGN_NAME        what to be called beside a job (default: the machine's name)
  PUID, PGID        when started as root (as in the container), the user and
                    group to work as and to own the models (default 1000)
"""

from __future__ import annotations

import io
import json
import os
import socket
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request

import align
import pdf

MODELS_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models"
SAMPLE_RATE = 16000
# Exit code for "no speech model"; the server's `aligner.rs` knows it.
NO_MODEL = 3
# And the one for "asked to read scans only, but Tesseract is not installed".
NO_TESSERACT = 4


def log(*parts):
    print(time.strftime("%H:%M:%S"), *parts, file=sys.stderr, flush=True)


class Stopped(Exception):
    """The server says this job is no longer ours."""


# ------------------------------------------------------------------- server


class Server:
    def __init__(self, base: str, token: str):
        self.base = base.rstrip("/")
        self.token = token

    @classmethod
    def from_env(cls, keep_in: str | None = None) -> "Server":
        """Sign in, waiting for a server that is not up yet. With a user name
        and password the token is kept in `keep_in`, so that each restart
        does not add another device to the account."""
        base = os.environ.get("BOOKS_SERVER", "").rstrip("/")
        if not base:
            sys.exit("BOOKS_SERVER is not set")
        token = os.environ.get("BOOKS_TOKEN")
        if token:
            return cls(base, token)
        user, password = os.environ.get("BOOKS_USER"), os.environ.get("BOOKS_PASSWORD")
        if not (user and password):
            sys.exit("set BOOKS_TOKEN, or BOOKS_USER and BOOKS_PASSWORD")
        kept = os.path.join(keep_in, ".token") if keep_in else None
        waited = False
        while True:
            try:
                if kept and os.path.exists(kept):
                    with open(kept) as file:
                        saved = json.load(file)
                    if saved.get("server") == base and saved.get("user") == user:
                        server = cls(base, saved["token"])
                        try:
                            server.json("/api/me")
                            return server
                        except urllib.error.HTTPError as error:
                            if error.code != 401:
                                raise
                request = urllib.request.Request(
                    base + "/api/auth/login",
                    data=json.dumps({
                        "username": user, "password": password,
                        "device_name": f"Aligner on {socket.gethostname()}",
                        "platform": "aligner",
                    }).encode(),
                    headers={"Content-Type": "application/json"},
                )
                with urllib.request.urlopen(request, timeout=30) as response:
                    token = json.load(response)["token"]
                if kept:
                    try:
                        os.makedirs(keep_in, exist_ok=True)
                        with open(os.open(kept, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as file:
                            json.dump({"server": base, "user": user, "token": token}, file)
                    except OSError as error:
                        log("could not keep the sign-in:", error)
                return cls(base, token)
            except urllib.error.HTTPError as error:
                if error.code in (401, 403):
                    log(f"the server at {base} refused the name and password for {user!r}; "
                        "check BOOKS_USER and BOOKS_PASSWORD")
                    time.sleep(60)  # a restart loop must not hammer the sign-in
                    sys.exit(1)
                log(f"the server at {base} answered {error.code}; trying again in 15 s")
            except (urllib.error.URLError, OSError, ValueError) as error:
                if not waited:
                    log(f"cannot reach the server at {base} yet ({error}); waiting for it")
                    waited = True
            time.sleep(15)

    def open(self, path: str, method="GET", body=None):
        request = urllib.request.Request(
            self.base + path,
            method=method,
            data=None if body is None else json.dumps(body).encode(),
            headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"},
        )
        return urllib.request.urlopen(request)

    def json(self, path: str, method="GET", body=None):
        with self.open(path, method, body) as response:
            data = response.read()
            return json.loads(data) if data else None

    def download(self, path: str, destination: str):
        with self.open(path) as response, open(destination, "wb") as out:
            while chunk := response.read(1 << 20):
                out.write(chunk)


# ------------------------------------------------------------------- speech


def fetch(url: str, destination: str, attempts: int = 4):
    """Download to `destination`, saying how far it is and trying again when
    the connection drops. Nothing is left under that name unless it is whole."""
    partial = destination + ".part"
    for attempt in range(1, attempts + 1):
        log("downloading", url)
        try:
            with urllib.request.urlopen(url, timeout=60) as response, open(partial, "wb") as out:
                total = int(response.headers.get("Content-Length") or 0)
                done, said = 0, time.monotonic()
                while chunk := response.read(1 << 20):
                    out.write(chunk)
                    done += len(chunk)
                    if time.monotonic() - said > 10:
                        said = time.monotonic()
                        of = f" of {total >> 20} MB" if total else ""
                        log(f"  {done >> 20} MB{of}")
                if total and done != total:
                    raise OSError(f"the download stopped at {done} of {total} bytes")
            os.replace(partial, destination)
            return
        except (urllib.error.URLError, OSError) as error:
            if isinstance(error, urllib.error.HTTPError) and error.code == 404:
                raise RuntimeError(f"nothing to download at {url}") from error
            if attempt == attempts:
                raise
            log(f"download failed ({error}); trying again in {10 * attempt} s")
            time.sleep(10 * attempt)


MODELS = ("tiny.en", "base.en", "small.en", "medium.en", "tiny", "base", "small", "medium")


def ensure_model(model: str, folder: str) -> tuple[str, str]:
    """Make sure the speech model and the voice detector are in `folder`,
    downloading what is missing. Returns (model prefix, detector path)."""
    os.makedirs(folder, exist_ok=True)
    name = f"sherpa-onnx-whisper-{model}"
    prefix = os.path.join(folder, name, model)
    if not os.path.exists(prefix + "-tokens.txt"):
        archive = os.path.join(folder, name + ".tar.bz2")
        fetch(f"{MODELS_URL}/{name}.tar.bz2", archive)
        log("unpacking", name)
        # Unpacked beside its final place and moved in whole, so that a stop
        # half way never leaves a model that looks complete.
        with tempfile.TemporaryDirectory(dir=folder, prefix="unpacking-") as scratch:
            with tarfile.open(archive) as tar:
                tar.extractall(scratch, filter="data")
            target = os.path.join(folder, name)
            if os.path.isdir(target):
                import shutil

                shutil.rmtree(target)
            os.replace(os.path.join(scratch, name), target)
        os.remove(archive)
    vad = os.path.join(folder, "silero_vad.onnx")
    if not os.path.exists(vad):
        fetch(f"{MODELS_URL}/silero_vad.onnx", vad)
    return prefix, vad


def drop_privileges(folder: str):
    """In the container the worker starts as root only to make the models
    folder its own (a freshly mounted folder belongs to root), then carries
    on as an ordinary user."""
    if os.environ.get("ALIGN_DROP_ROOT") != "1" or not hasattr(os, "getuid") or os.getuid() != 0:
        return
    uid = int(os.environ.get("PUID") or 1000)
    gid = int(os.environ.get("PGID") or 1000)
    os.makedirs(folder, exist_ok=True)
    for root, folders, files in os.walk(folder):
        for entry in [root] + [os.path.join(root, f) for f in files]:
            try:
                os.chown(entry, uid, gid)
            except OSError as error:
                log("cannot take ownership of", entry, error)
    os.setgroups([])
    os.setgid(gid)
    os.setuid(uid)
    os.environ["HOME"] = "/tmp"


# A stretch the voice detector left out is listened to as well when it is at
# least this long and not silent: it misses most speech that has music under it.
MISSED_SECONDS = 1.5
SILENCE = 0.003  # of full scale
# How long to wait for the detector to find something before listening anyway.
PATIENCE_SECONDS = 40
LONGEST_SECONDS = 15


def cut_at_quiet(samples, rate: int, longest: float = LONGEST_SECONDS) -> list[tuple[int, int]]:
    """Cuts a stretch of sound into pieces short enough to recognise, each
    at the quietest moment of its second half, leaving out silent ones."""
    import numpy

    step = rate // 20
    count = len(samples) // step
    if count == 0:
        return []
    frames = numpy.asarray(samples[: count * step]).reshape(count, step)
    loud = numpy.sqrt((frames.astype(numpy.float64) ** 2).mean(axis=1))
    # Judged over a fifth of a second, so as not to cut at the stop of a "t".
    smooth = numpy.convolve(loud, numpy.ones(4) / 4, mode="same")
    most, pieces, start = int(longest * 20), [], 0
    while start < count:
        end = count
        if count - start > most:
            half = start + most // 2
            end = half + int(smooth[half : start + most].argmin()) + 1
        if numpy.quantile(loud[start:end], 0.9) > SILENCE:
            pieces.append((start * step, end * step))
        start = end
    return pieces


class Listener:
    """Whisper behind a voice detector that cuts the audio at pauses."""

    def __init__(self, model: str, folder: str, threads: int):
        import sherpa_onnx  # imported late so --help works without it

        prefix, vad = ensure_model(model, folder)
        self.recognizer = sherpa_onnx.OfflineRecognizer.from_whisper(
            encoder=prefix + "-encoder.int8.onnx",
            decoder=prefix + "-decoder.int8.onnx",
            tokens=prefix + "-tokens.txt",
            num_threads=threads,
        )
        self.sherpa = sherpa_onnx
        self.vad_model = vad

    def transcribe(self, path: str, offset_ms: int, heard: list, tick):
        """Add the words of one audio file to `heard`; returns its length in ms."""
        import av

        config = self.sherpa.VadModelConfig()
        config.silero_vad.model = self.vad_model
        config.silero_vad.min_silence_duration = 0.3
        # Whisper works on at most 30 seconds; short pieces also time better.
        config.silero_vad.max_speech_duration = 15
        config.sample_rate = SAMPLE_RATE
        vad = self.sherpa.VoiceActivityDetector(config, buffer_size_in_seconds=120)
        window = config.silero_vad.window_size

        import numpy

        # The sound not yet listened to; its first sample is number `done`.
        kept = numpy.zeros(0, dtype=numpy.float32)
        done = 0

        def listen(piece, start: int):
            stream = self.recognizer.create_stream()
            stream.accept_waveform(SAMPLE_RATE, piece)
            self.recognizer.decode_stream(stream)
            begin = start * 1000 / SAMPLE_RATE
            heard.extend(
                align.HeardWord(w.norm, w.ms + offset_ms)
                for w in align._spread(stream.result.text, begin, begin + len(piece) * 1000 / SAMPLE_RATE)
            )

        def pass_to(end: int):
            """Goes on to `end`, listening to what the detector left out before it."""
            nonlocal kept, done
            left_out = kept[: max(0, end - done)]
            if len(left_out) >= MISSED_SECONDS * SAMPLE_RATE:
                for a, b in cut_at_quiet(left_out, SAMPLE_RATE):
                    listen(left_out[a:b], done + a)
            kept = kept[len(left_out):]
            done += len(left_out)

        def drain():
            nonlocal kept, done
            while not vad.empty():
                piece = vad.front
                start, found = piece.start, numpy.asarray(piece.samples, dtype=numpy.float32)
                vad.pop()
                pass_to(start)
                found = found[max(0, done - start):]
                if len(found):
                    listen(found, done)
                    kept = kept[len(found):]
                    done += len(found)

        pending = numpy.zeros(0, dtype=numpy.float32)
        samples = 0
        with av.open(path) as container:
            resampler = av.AudioResampler(format="flt", layout="mono", rate=SAMPLE_RATE)
            for frame in container.decode(audio=0):
                for out in resampler.resample(frame):
                    pending = numpy.concatenate([pending, out.to_ndarray().reshape(-1)])
                fresh = []
                while len(pending) >= window:
                    vad.accept_waveform(pending[:window])
                    fresh.append(pending[:window])
                    pending = pending[window:]
                    samples += window
                if fresh:
                    kept = numpy.concatenate([kept, *fresh])
                    drain()
                    if samples - done > PATIENCE_SECONDS * SAMPLE_RATE and not vad.is_speech_detected():
                        # Short of the present: a word may just be beginning.
                        pass_to(samples - SAMPLE_RATE)
                tick(samples * 1000 // SAMPLE_RATE)
        vad.flush()
        drain()
        pass_to(samples)
        return (samples + len(pending)) * 1000 // SAMPLE_RATE


# --------------------------------------------------------------------- jobs


def read_scans(server: Server, name: str, threads: int):
    """Read the words off the pages of scanned PDFs, for as long as the server
    has one nobody has looked at. Quick for a PDF that has words already."""
    if not pdf.can_read_pictures():
        return
    while True:
        try:
            scan = server.json("/api/scans/claim", "POST", {"worker": name})
        except urllib.error.HTTPError as error:
            if error.code in (404, 405):  # a server from before this
                return
            raise
        if not scan:
            return
        edition = scan["edition_id"]
        try:
            with server.open(f"/api/editions/{edition}/file") as response:
                data = response.read()
            answer = {"pages": scan_of(edition, data, threads)}
        except Exception as error:
            log("could not read the pages of", edition, repr(error))
            answer = {"error": str(error) or repr(error)}
        store_scan(server, edition, answer)


def scan_of(edition: str, data: bytes, threads: int, tick=lambda done, of: None) -> list | None:
    """The words of a scanned PDF, or None if it has its own."""
    if not pdf.is_scan(data):
        return None
    log("reading the scanned pages of", edition)
    said = time.monotonic()

    def progress(done: int, of: int):
        nonlocal said
        if time.monotonic() - said > 30:
            said = time.monotonic()
            log(f"  {done} of {of} pages")
        tick(done, of)

    return pdf.read_scan(data, threads, os.environ.get("ALIGN_LANGUAGES") or "eng", progress)


def store_scan(server: Server, edition: str, answer: dict):
    try:
        server.json(f"/api/scans/{edition}", "PUT", answer)
    except urllib.error.HTTPError as error:
        if error.code not in (404, 405):  # the book is gone, or an older server
            raise


def words_of_scan(server: Server, edition: str, data: bytes, threads: int, tick) -> list | None:
    """What a scanned PDF says: as read before, or read now."""
    try:
        return server.json(f"/api/editions/{edition}/scan")["pages"]
    except urllib.error.HTTPError as error:
        if error.code != 404:
            raise
    if not pdf.can_read_pictures():
        return None
    pages = scan_of(edition, data, threads, tick)
    store_scan(server, edition, {"pages": pages})
    return pages


def run_job(server: Server, listener: Listener, job: dict, threads: int = 1):
    job_id = job["id"]
    audio = server.json(f"/api/editions/{job['audio_edition_id']}")
    tracks = audio.get("tracks") or []
    if not tracks:
        raise RuntimeError("the audiobook has no audio files")
    total_ms = sum(t["duration_ms"] for t in tracks) or 1
    last_report = 0.0

    def report(done_ms: int, message: str):
        nonlocal last_report
        if time.monotonic() - last_report < 15:
            return
        last_report = time.monotonic()
        try:
            server.json(
                f"/api/alignments/jobs/{job_id}/progress", "POST",
                # Listening is nearly all of the work.
                {"progress": min(0.98, 0.98 * done_ms / total_ms), "message": message},
            )
        except urllib.error.HTTPError as error:
            if error.code in (404, 409):
                raise Stopped() from error
            raise

    with server.open(f"/api/editions/{job['ebook_edition_id']}/file") as response:
        data = response.read()
    # Before the long part, so that a book that cannot be used says so at once.
    if data[:1024].find(b"%PDF-") >= 0:
        scan = words_of_scan(
            server, job["ebook_edition_id"], data, threads,
            lambda done, of: report(0, f"reading page {done} of {of}"),
        )
        resources = pdf.read_pdf(data, scan)
    else:
        resources = align.read_epub(io.BytesIO(data))
    del data

    heard: list = []
    offset = 0
    with tempfile.TemporaryDirectory() as folder:
        for number, track in enumerate(tracks, 1):
            path = os.path.join(folder, "audio")
            server.download(
                f"/api/editions/{job['audio_edition_id']}/tracks/{track['index']}", path
            )
            message = f"listening to part {number} of {len(tracks)}"
            log(job_id, message)
            listener.transcribe(
                path, offset, heard, lambda ms: report(offset + ms, message)
            )
            # The server's lengths are what audio positions are counted in.
            offset += track["duration_ms"]
            os.remove(path)

    map_ = align.build_map(resources, heard)
    stats = map_["stats"]
    summary = (
        f"{stats['points']} sentences placed; {stats['audio_coverage']:.0%} of the "
        f"narration found in the book"
    )
    log(job_id, summary)
    if not heard:
        raise RuntimeError("no speech was heard in the audiobook")
    if map_.get("loose"):
        # Stored all the same, so that the apps can say so.
        summary += ", so it tells the book too differently to follow it"
    server.json(
        f"/api/alignments/{job['ebook_edition_id']}/{job['audio_edition_id']}",
        "PUT", {"format": align.FORMAT, "map": map_},
    )
    server.json(f"/api/alignments/jobs/{job_id}/finish", "POST", {"message": summary})


def main() -> int:
    if len(sys.argv) > 1:
        print(__doc__)
        return 0
    model = os.environ.get("ALIGN_MODEL") or "base.en"
    folder = os.environ.get("ALIGN_MODEL_DIR") or "models"
    if model not in MODELS:
        log(f"ALIGN_MODEL is {model!r}; it must be one of: {', '.join(MODELS)}")
        return 2
    drop_privileges(folder)
    server = Server.from_env(keep_in=folder)
    threads = int(os.environ.get("ALIGN_THREADS", "0")) or os.cpu_count() or 2
    once = os.environ.get("ALIGN_ONCE") == "1"
    poll = int(os.environ.get("ALIGN_POLL_SECONDS", "30"))
    # Take up every book that has an audiobook, without being asked for each.
    auto = os.environ.get("ALIGN_AUTO", "1") != "0"
    name = os.environ.get("ALIGN_NAME") or socket.gethostname()
    listen = os.environ.get("ALIGN_LISTEN", "1") != "0"
    listener = None

    def look_at_scans() -> bool:
        """Whether the server could be asked."""
        if not auto:
            return True
        try:
            read_scans(server, name, threads)
        except (urllib.error.URLError, OSError) as error:
            log("scanned books:", error)
            return False
        return True

    log(f"aligner started: server {server.base}, model {model}, {threads} threads")
    # First, as it takes minutes where listening takes hours.
    if not listen:
        if not pdf.can_read_pictures():
            log("Tesseract is not installed, so scanned books cannot be read")
            return NO_TESSERACT
        while True:
            reached = look_at_scans()
            if once:
                return 0 if reached else 1
            time.sleep(poll)
    if once:
        look_at_scans()
    # Fetched now rather than with the first book, so that a machine that
    # cannot reach the download says so at once and not hours later.
    try:
        ensure_model(model, folder)
        log("speech model ready; waiting for books to line up")
    except Exception as error:
        if once:
            # Better to leave the books waiting than to fail each of them.
            log("could not fetch the speech model:", error)
            return NO_MODEL
        log("could not fetch the speech model yet:", error, "(it is tried again with the first book)")
    while True:
        look_at_scans()
        try:
            job = server.json("/api/alignments/jobs/claim", "POST", {"worker": name, "auto": auto, "pdf": True})
        except (urllib.error.URLError, OSError) as error:
            log("cannot reach the server:", error)
            job = None
            if once:
                return 1
        if not job:
            if once:
                return 0
            time.sleep(poll)
            continue
        log("job", job["id"], "started")
        try:
            # The model is loaded only when there is work: it takes memory.
            listener = listener or Listener(model, folder, threads)
            run_job(server, listener, job, threads)
            log("job", job["id"], "done")
        except Stopped:
            log("job", job["id"], "was removed; stopping it")
        except Exception as error:  # report anything, then carry on with the next job
            log("job", job["id"], "failed:", repr(error))
            try:
                server.json(
                    f"/api/alignments/jobs/{job['id']}/finish", "POST", {"error": str(error)}
                )
            except Exception as second:
                log("could not report the failure:", second)


if __name__ == "__main__":
    sys.exit(main())
