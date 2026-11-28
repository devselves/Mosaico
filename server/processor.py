#!/usr/bin/env python3
"""Mosaico local media processor (docs/contracts.md, section 7).

Reads images (OCR, barcodes and QR codes, URLs, nutrition label kcal) and audio (Malay Whisper) on this Mac
with SekerinShotto's extractor, and answers over HTTP on localhost. It is stateless: each upload goes to a
private temporary folder that is deleted when the request ends; nothing is written to SekerinShotto's vault;
it makes no network calls of its own.

Run it with SekerinShotto's own Python environment, which has the Apple Vision bindings and the speech model:

    PROCESSOR_TOKEN=... ~/.local/share/uv/tools/sekerinshotto/bin/python server/processor.py

Environment: PROCESSOR_TOKEN (required), PROCESSOR_PORT (default 8787).
"""

from __future__ import annotations

import hmac
import json
import os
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


def read_audio(path: Path, work: Path) -> dict:
    _, speech = _ss()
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
    print(f"mosaico processor on http://{HOST}:{PORT} ({json.dumps(health())})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
