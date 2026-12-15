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
  ALIGN_ONCE        set to 1 to stop when the queue is empty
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

MODELS_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models"
SAMPLE_RATE = 16000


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
    def from_env(cls) -> "Server":
        base = os.environ.get("BOOKS_SERVER", "").rstrip("/")
        if not base:
            sys.exit("BOOKS_SERVER is not set")
        token = os.environ.get("BOOKS_TOKEN")
        if not token:
            user, password = os.environ.get("BOOKS_USER"), os.environ.get("BOOKS_PASSWORD")
            if not (user and password):
                sys.exit("set BOOKS_TOKEN, or BOOKS_USER and BOOKS_PASSWORD")
            request = urllib.request.Request(
                base + "/api/auth/login",
                data=json.dumps({
                    "username": user, "password": password,
                    "device_name": f"Aligner on {socket.gethostname()}", "platform": "aligner",
                }).encode(),
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(request) as response:
                token = json.load(response)["token"]
        return cls(base, token)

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


def fetch(url: str, destination: str):
    log("downloading", url)
    partial = destination + ".part"
    with urllib.request.urlopen(url) as response, open(partial, "wb") as out:
        while chunk := response.read(1 << 20):
            out.write(chunk)
    os.replace(partial, destination)


class Listener:
    """Whisper behind a voice detector that cuts the audio at pauses."""

    def __init__(self, model: str, folder: str, threads: int):
        import sherpa_onnx  # imported late so --help works without it

        os.makedirs(folder, exist_ok=True)
        name = f"sherpa-onnx-whisper-{model}"
        if not os.path.isdir(os.path.join(folder, name)):
            archive = os.path.join(folder, name + ".tar.bz2")
            fetch(f"{MODELS_URL}/{name}.tar.bz2", archive)
            with tarfile.open(archive) as tar:
                tar.extractall(folder, filter="data")
            os.remove(archive)
        vad = os.path.join(folder, "silero_vad.onnx")
        if not os.path.exists(vad):
            fetch(f"{MODELS_URL}/silero_vad.onnx", vad)

        prefix = os.path.join(folder, name, model)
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

        def drain():
            while not vad.empty():
                piece = vad.front
                stream = self.recognizer.create_stream()
                stream.accept_waveform(SAMPLE_RATE, piece.samples)
                self.recognizer.decode_stream(stream)
                start = piece.start * 1000 / SAMPLE_RATE
                end = start + len(piece.samples) * 1000 / SAMPLE_RATE
                heard.extend(
                    align.HeardWord(w.norm, w.ms + offset_ms)
                    for w in align._spread(stream.result.text, start, end)
                )
                vad.pop()

        import numpy

        pending = numpy.zeros(0, dtype=numpy.float32)
        samples = 0
        with av.open(path) as container:
            resampler = av.AudioResampler(format="flt", layout="mono", rate=SAMPLE_RATE)
            for frame in container.decode(audio=0):
                for out in resampler.resample(frame):
                    pending = numpy.concatenate([pending, out.to_ndarray().reshape(-1)])
                while len(pending) >= window:
                    vad.accept_waveform(pending[:window])
                    pending = pending[window:]
                    samples += window
                    drain()
                tick(samples * 1000 // SAMPLE_RATE)
        vad.flush()
        drain()
        return (samples + len(pending)) * 1000 // SAMPLE_RATE


# --------------------------------------------------------------------- jobs


def run_job(server: Server, listener: Listener, job: dict):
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
        resources = align.read_epub(io.BytesIO(response.read()))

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
    if stats["audio_coverage"] < 0.5:
        raise RuntimeError(
            f"only {stats['audio_coverage']:.0%} of the narration was found in the "
            "book: is this the same book, in the same language as the model?"
        )
    server.json(
        f"/api/alignments/{job['ebook_edition_id']}/{job['audio_edition_id']}",
        "PUT", {"format": align.FORMAT, "map": map_},
    )
    server.json(f"/api/alignments/jobs/{job_id}/finish", "POST", {"message": summary})


def main() -> int:
    if len(sys.argv) > 1:
        print(__doc__)
        return 0
    server = Server.from_env()
    model = os.environ.get("ALIGN_MODEL", "base.en")
    threads = int(os.environ.get("ALIGN_THREADS", "0")) or os.cpu_count() or 2
    once = os.environ.get("ALIGN_ONCE") == "1"
    poll = int(os.environ.get("ALIGN_POLL_SECONDS", "30"))
    name = socket.gethostname()
    listener = None
    log(f"aligner started: server {server.base}, model {model}, {threads} threads")
    while True:
        try:
            job = server.json("/api/alignments/jobs/claim", "POST", {"worker": name})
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
            # The model is loaded (and downloaded) only when there is work.
            listener = listener or Listener(
                model, os.environ.get("ALIGN_MODEL_DIR", "models"), threads
            )
            run_job(server, listener, job)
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
