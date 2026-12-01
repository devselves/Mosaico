"""End-to-end checks for server/processor.py: starts it, sends a rendered nutrition label and a rendered EAN-13
barcode, and checks auth, limits and clean-up. Needs SekerinShotto's Python environment and ImageMagick:

    ~/.local/share/uv/tools/sekerinshotto/bin/python server/tests/test_processor.py
"""

import glob
import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

SERVER = Path(__file__).resolve().parent.parent / "processor.py"
FONT = next((f for f in ("/System/Library/Fonts/Helvetica.ttc", "/System/Library/Fonts/Supplemental/Arial.ttf")
             if os.path.exists(f)), None)

# EAN-13 encoding tables (GS1): left half uses L or G codes chosen by the first digit, right half uses R codes.
L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"]
G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"]
R = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"]
PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"]


def ean13_bits(code: str) -> str:
    d = [int(c) for c in code]
    left = "".join((L if p == "L" else G)[x] for p, x in zip(PARITY[d[0]], d[1:7]))
    right = "".join(R[x] for x in d[7:])
    return "101" + left + "01010" + right + "101"


def ean13_check(first12: str) -> str:
    s = sum(int(c) * (3 if i % 2 else 1) for i, c in enumerate(first12))
    return first12 + str((10 - s % 10) % 10)


def render_barcode(code: str, path: Path) -> None:
    bits, module, quiet = ean13_bits(code), 4, 40
    width = len(bits) * module + 2 * quiet
    draws = []
    for i, bit in enumerate(bits):
        if bit == "1":
            x = quiet + i * module
            draws += ["-draw", f"rectangle {x},20 {x + module - 1},220"]
    subprocess.run(["magick", "-size", f"{width}x260", "xc:white", "-fill", "black", *draws, str(path)], check=True)


def render_label(path: Path) -> None:
    rows = ["MAKLUMAT PEMAKANAN / NUTRITION INFORMATION", "Saiz hidangan / Serving size: 28 g",
            "Per 100 g      Per hidangan / serving", "Tenaga / Energy   430 kcal     120 kcal",
            "Gula / Sugar   54 g   15.1 g"]
    args = ["magick", "-size", "900x420", "xc:white", "-pointsize", "34", "-fill", "black"]
    if FONT:
        args += ["-font", FONT]
    for i, row in enumerate(rows):
        args += ["-annotate", f"+40+{60 + i * 70}", row]
    subprocess.run(args + [str(path)], check=True)


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def call(port, method, path, token=None, body=None, ctype=None, host=None):
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=body, method=method)
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    if ctype:
        req.add_header("Content-Type", ctype)
    if host:
        req.add_header("Host", host)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return resp.status, json.loads(resp.read())
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read() or b"{}")


def main() -> None:
    token, port = secrets.token_urlsafe(24), free_port()
    before = set(glob.glob(os.path.join(tempfile.gettempdir(), "mosaico-proc-*")))
    # No warm Whisper here: these checks send no audio, and loading the model would hold 1.5 GB for nothing.
    env = {**os.environ, "PROCESSOR_TOKEN": token, "PROCESSOR_PORT": str(port), "PROCESSOR_ASR_WARM": "0"}
    proc = subprocess.Popen([sys.executable, str(SERVER)], env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            text=True)
    try:
        line = proc.stdout.readline()
        assert "mosaico processor" in line, f"server did not start: {line!r}"
        with tempfile.TemporaryDirectory() as tmp:
            label, bar = Path(tmp) / "label.png", Path(tmp) / "bar.png"
            render_label(label)
            code = ean13_check("955600123456")
            render_barcode(code, bar)

            assert call(port, "GET", "/v1/health")[0] == 401, "no token: 401"
            assert call(port, "GET", "/v1/health", token="wrong-token-123456")[0] == 401, "wrong token: 401"
            assert call(port, "GET", "/v1/health", token=token, host="evil.example")[0] == 403, "other host: 403"
            status, health = call(port, "GET", "/v1/health", token=token)
            assert status == 200 and health["ok"] and health["ocr"], health

            status, out = call(port, "POST", "/v1/image", token, label.read_bytes(), "image/png")
            assert status == 200, out
            n = out["nutrition"]
            assert n.get("kcalPer100g") == 430 and n.get("kcalPerServing") == 120 and n.get("servingSize") == "28 g", n
            assert "Tenaga" in out["text"]

            status, out = call(port, "POST", "/v1/image", token, bar.read_bytes(), "image/png")
            assert status == 200, out
            payloads = [b["payload"] for b in out["barcodes"]]
            assert code in payloads, f"EAN-13 {code} not read: {out['barcodes']}"

            assert call(port, "POST", "/v1/image", token, b"abc", "text/plain")[0] == 415, "wrong type: 415"
            assert call(port, "POST", "/v1/image", token, b"not an image", "image/png")[0] == 422, "bad image: 422"
            assert call(port, "POST", "/v1/nope", token, b"x", "image/png")[0] == 404
        after = set(glob.glob(os.path.join(tempfile.gettempdir(), "mosaico-proc-*")))
        assert after == before, f"temporary folders left behind: {after - before}"
        print(f"processor: all checks passed (EAN-13 {code})")
    finally:
        proc.terminate()
        proc.wait(timeout=10)


if __name__ == "__main__":
    main()
