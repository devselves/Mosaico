#!/usr/bin/env python3
"""Mosaico local media processor (docs/contracts.md, section 7).

Reads images (OCR, barcodes and QR codes, URLs, nutrition label kcal) and audio (Malay Whisper) on this Mac
with SekerinShotto's extractor, and answers over HTTP on localhost. It is stateless: each upload goes to a
private temporary folder that is deleted when the request ends; nothing is written to SekerinShotto's vault;
it makes no network calls of its own.

Run it with SekerinShotto's own Python environment, which has the Apple Vision bindings and the speech model:

    PROCESSOR_TOKEN=... ~/.local/share/uv/tools/sekerinshotto/bin/python server/processor.py

Environment: PROCESSOR_TOKEN (required), PROCESSOR_PORT (default 8787), PROCESSOR_ASR_WARM (default 1: keep Whisper
loaded, about 1.5 GB of memory for as long as this runs; 0 loads it for each clip, about 11 s more per clip).
"""

from __future__ import annotations

import hmac
import json
import os
import select
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import brain  # noqa: E402
import nutrition  # noqa: E402

HOST = "127.0.0.1"
PORT = int(os.environ.get("PROCESSOR_PORT", "8787"))
TOKEN = os.environ.get("PROCESSOR_TOKEN", "")
MAX_BYTES = {"image": 20 * 1024 * 1024, "audio": 25 * 1024 * 1024, "food": 8 * 1024 * 1024, "ask": 64 * 1024}
IMAGE_TYPES = {"image/jpeg": ".jpg", "image/jpg": ".jpg", "image/png": ".png", "image/heic": ".heic"}
AUDIO_TYPES = {"audio/wav": ".wav", "audio/x-wav": ".wav", "audio/mpeg": ".mp3", "audio/mp4": ".m4a",
               "audio/x-m4a": ".m4a", "audio/aac": ".aac", "audio/ogg": ".ogg", "audio/webm": ".webm"}
HEAVY = threading.Lock()   # one OCR or speech job at a time: Whisper alone needs about 1.5 GB


class UnreadableError(ValueError):
    """The extractor could not read the file (its status is "failed")."""


def _ss():
    """Import SekerinShotto lazily, so --help and the tests of this file run without it."""
    from sekerinshotto import extract, speech
    return extract, speech


def health() -> dict:
    try:
        extract, speech = _ss()
    except ImportError as err:
        return {"ok": False, "ocr": False, "speech": False, "error": f"SekerinShotto not importable: {err}"}
    return {"ok": True, "ocr": True, "speech": bool(speech.available())}


def read_image(path: Path) -> dict:
    extract, _ = _ss()
    ex = extract.extract(path)
    # SekerinShotto marks a photo with no text as failed ("no_text"); for a camera shot that is an empty
    # result, not an error. Only a file it cannot open at all is refused.
    if ex.status == "failed" and str(ex.status_reason or "").startswith("unreadable"):
        raise UnreadableError(ex.status_reason)
    lines = [str(line[0]) for line in ex.lines]
    # SekerinShotto records {symbology, type (what a QR holds: url, payment, wifi, text...), payload, ...}.
    barcodes = [{"symbology": b.get("symbology"), "kind": b.get("type"), "payload": b.get("payload")}
                for b in ex.barcodes or [] if b.get("payload")]
    return {
        "width": ex.width,
        "height": ex.height,
        "status": "empty" if ex.status_reason == "no_text" and not barcodes else ("ok" if lines or barcodes else ex.status),
        "text": "\n".join(lines),
        "lines": [{"text": str(line[0]), "conf": round(float(line[1]), 3)} for line in ex.lines],
        "barcodes": barcodes,
        "urls": [{"url": u.get("url"), "domain": extract.domain_of(u.get("url", ""))} for u in ex.urls or []],
        "nutrition": nutrition.parse_boxed([(line[0], line[2] if len(line) > 2 else None) for line in ex.lines]),
        "secretsRemoved": list(ex.secrets or []),
    }


class WarmError(RuntimeError):
    """The warm helper did not answer in time or at all: the clip is transcribed the cold way instead."""


class WarmWhisper:
    """Whisper kept loaded, so a clip takes about a second instead of loading the 1.5 GB model each time (about 11 s).

    It runs SekerinShotto's own keep-warm helper (`python -m sekerinshotto.voice.hear`): the same model, the same
    language setting (Malay, which also hears English) and the same guards against invented text as
    `speech.transcribe`. One wav path per line in, one JSON line out. The helper exits by itself after 10 minutes
    without a request, so `keep_alive` sends it half a second of silence every few minutes (it answers that in
    milliseconds, before the model runs). Every wait has a deadline: a helper that stops answering is killed and
    the caller falls back to the cold path. Callers hold HEAVY, so one request at a time."""

    START_S = 120          # loading the model: about 11 s, much longer on its first download
    ANSWER_S = 60

    def __init__(self, cmd: list[str] | None = None) -> None:
        self.cmd = cmd
        self.proc: subprocess.Popen | None = None
        self.ready = False

    @staticmethod
    def silence() -> Path:
        """Half a second of silence: the helper's warm-up (it compiles the GPU kernels) and the keep-alive."""
        warm = Path(tempfile.gettempdir()) / "mosaico-processor-warm.wav"
        if not warm.exists():
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "0.5",
                            str(warm)], check=True, timeout=30)
        return warm

    def _default_cmd(self) -> list[str]:
        return [sys.executable, "-m", "sekerinshotto.voice.hear", str(self.silence())]

    def start(self) -> None:
        if self.proc and self.proc.poll() is None:
            return
        self.proc = subprocess.Popen(self.cmd or self._default_cmd(), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.DEVNULL, text=True)
        self.ready = False

    def _line(self, seconds: float) -> str:
        assert self.proc and self.proc.stdout
        readable, _, _ = select.select([self.proc.stdout], [], [], seconds)
        line = self.proc.stdout.readline() if readable else ""
        if not line:
            self.stop()
            raise WarmError("the Whisper helper stopped answering")
        return line

    def transcribe(self, wav: Path) -> str:
        self.start()
        if not self.ready:
            if self._line(self.START_S).strip() != "ready":
                self.stop()
                raise WarmError("the Whisper helper did not start")
            self.ready = True
        try:
            self.proc.stdin.write(str(wav) + "\n")
            self.proc.stdin.flush()
        except (BrokenPipeError, OSError, ValueError):
            self.stop()
            raise WarmError("the Whisper helper has gone")
        try:
            reply = json.loads(self._line(self.ANSWER_S))
        except json.JSONDecodeError:
            reply = {}
        if not isinstance(reply.get("text"), str):
            self.stop()
            raise WarmError("the Whisper helper could not read the clip")
        return reply["text"]

    def keep_alive(self) -> None:
        try:
            self.transcribe(self.silence())
        except (WarmError, OSError, subprocess.SubprocessError):
            pass                                  # started again by the next clip

    def stop(self) -> None:
        proc, self.proc, self.ready = self.proc, None, False
        if proc and proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)


WARM = WarmWhisper() if os.environ.get("PROCESSOR_ASR_WARM", "1") != "0" else None
KEEP_ALIVE_S = 300


def keep_warm() -> None:
    """Background: load the model now and keep it loaded, without making a clip wait for a keep-alive."""
    while WARM:
        if HEAVY.acquire(blocking=False):
            try:
                WARM.keep_alive()
            finally:
                HEAVY.release()
        time.sleep(KEEP_ALIVE_S)


def read_audio(path: Path, work: Path) -> dict:
    _, speech = _ss()
    if WARM:
        try:
            text = WARM.transcribe(path)
            return {"transcript": text, "segments": [{"t": 0.0, "text": text}] if text else [], "model": speech.MODEL,
                    "warm": True}
        except WarmError:
            pass                                  # the cold way below: slower, never wrong
    result = speech.transcribe(path, work)
    segments = result.get("segments", [])
    out = {"transcript": " ".join(s.get("text", "").strip() for s in segments).strip(),
           "segments": segments, "model": result.get("model")}
    if result.get("skipped"):
        out["skipped"] = result["skipped"]
    return out


class Handler(BaseHTTPRequestHandler):
    server_version = "mosaico-processor"

    def log_message(self, fmt, *args):  # keep request lines, never bodies
        sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))

    def _send(self, status: int, body: dict) -> None:
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _allowed(self) -> bool:
        # A local web page cannot add this header without a CORS preflight, which this server never answers,
        # and the Host check stops DNS-rebinding pages from reaching it under another name.
        host = (self.headers.get("Host") or "").split(":")[0]
        if host not in ("127.0.0.1", "localhost"):
            self._send(403, {"error": "localhost only"})
            return False
        auth = self.headers.get("Authorization", "")
        if not TOKEN or not hmac.compare_digest(auth.encode(), f"Bearer {TOKEN}".encode()):
            self._send(401, {"error": "missing or wrong token"})
            return False
        return True

    def do_GET(self):
        if not self._allowed():
            return
        if self.path == "/v1/health":
            self._send(200, health())
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if not self._allowed():
            return
        kind = {"/v1/image": "image", "/v1/audio": "audio", "/v1/food-photo": "food", "/v1/ask": "ask"}.get(self.path)
        if not kind:
            self._send(404, {"error": "not found"})
            return
        if kind in ("food", "ask"):
            self._brain(kind)
            return
        ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        suffix = (IMAGE_TYPES if kind == "image" else AUDIO_TYPES).get(ctype)
        if not suffix:
            self._send(415, {"error": f"unsupported content type for {kind}: {ctype or 'none'}"})
            return
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BYTES[kind]:
            self._send(413 if length > 0 else 400, {"error": f"{kind} must be 1 byte to {MAX_BYTES[kind]} bytes"})
            return
        body = self.rfile.read(length)
        started = time.monotonic()
        with tempfile.TemporaryDirectory(prefix="mosaico-proc-") as tmp:
            os.chmod(tmp, 0o700)
            path = Path(tmp) / ("input" + suffix)
            path.write_bytes(body)
            try:
                with HEAVY:
                    result = read_image(path) if kind == "image" else read_audio(path, Path(tmp) / "work")
            except UnreadableError as err:
                self._send(422, {"error": f"could not read the {kind}: {err}"})
                return
            except Exception as err:  # report, never crash the server
                self._send(422, {"error": f"could not read the {kind}: {type(err).__name__}"})
                return
        result["elapsedMs"] = round((time.monotonic() - started) * 1000)
        self._send(200, result)

    def _brain(self, kind: str) -> None:
        """Claude through Claude Code on this Mac. These two routes send the photo or the prompt to Anthropic."""
        ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BYTES[kind]:
            self._send(413 if length > 0 else 400, {"error": f"body must be 1 byte to {MAX_BYTES[kind]} bytes"})
            return
        body = self.rfile.read(length)
        started = time.monotonic()
        try:
            if kind == "food":
                suffix = {"image/jpeg": ".jpg", "image/jpg": ".jpg", "image/png": ".png"}.get(ctype)
                if not suffix:
                    self._send(415, {"error": "send image/jpeg or image/png"})
                    return
                with HEAVY:
                    result = brain.food_photo(body, suffix)
            else:
                if ctype != "application/json":
                    self._send(415, {"error": "send application/json"})
                    return
                data = json.loads(body)
                if not isinstance(data, dict) or not isinstance(data.get("prompt"), str):
                    self._send(400, {"error": 'expected {"prompt": string, "system"?: string}'})
                    return
                system = data.get("system") if isinstance(data.get("system"), str) else None
                with HEAVY:
                    result = {"text": brain.ask(data["prompt"], system)}
        except json.JSONDecodeError:
            self._send(400, {"error": "bad JSON"})
            return
        except brain.BrainError as err:
            self._send(502, {"error": str(err)})
            return
        result["leftThisMac"] = True
        result["elapsedMs"] = round((time.monotonic() - started) * 1000)
        self._send(200, result)

    def do_OPTIONS(self):
        self._send(405, {"error": "no cross-origin access"})


def main() -> None:
    if "-h" in sys.argv or "--help" in sys.argv:
        print(__doc__)
        return
    if len(TOKEN) < 16:
        sys.exit("set PROCESSOR_TOKEN to a random string of 16 characters or more")
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    status = health()
    if WARM and status.get("speech"):
        threading.Thread(target=keep_warm, daemon=True).start()
    print(f"mosaico processor on http://{HOST}:{PORT} ({json.dumps(status)}, "
          f"whisper {'kept loaded' if WARM and status.get('speech') else 'loaded per clip'})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
