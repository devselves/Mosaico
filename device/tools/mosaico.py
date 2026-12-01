#!/usr/bin/env python3
"""Small client for the ESP-Mosaico's ESP-Claw HTTP API. Standard library only.

The device address comes from MOSAICO_URL (for example http://192.168.x.y);
it is never stored in the repository.

    mosaico.py status
    mosaico.py ls /skills
    mosaico.py get /router_rules/router_rules.json [local_file]
    mosaico.py put local_file /skills/mosaico_twin/scripts/twin.lua
    mosaico.py mkdir /skills/mosaico_twin/scripts
    mosaico.py send "/twin start"          chat message to the device (web IM)
    mosaico.py twin GET state              call the twin Lua app
    mosaico.py twin POST face '{"mood":"alert"}'
    mosaico.py deploy                      upload device/skills/mosaico_twin
    mosaico.py boot-rule install|remove    add or remove the rule that starts the twin at boot
    mosaico.py restart                     restart the device (applies router rule changes)
    mosaico.py demo on|off                 upload and switch on (or off) the tap-through simulated demo
    mosaico.py backup-files DIR            copy every file on the device's storage into DIR (keep it out of git)
    mosaico.py levels [N]                  how loud the newest N voice clips are (default 5), never what they say
"""

from __future__ import annotations

import io
import json
import math
import os
import re
import sys
import time
import wave
from array import array
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parent.parent / "skills" / "mosaico_twin"
REMOTE_SKILL = "/skills/mosaico_twin"
TIMEOUT = 20


def base_url() -> str:
    url = os.environ.get("MOSAICO_URL", "").rstrip("/")
    if not url:
        sys.exit("set MOSAICO_URL to the device address, for example http://192.168.x.y")
    return url


def request(method: str, path: str, body: bytes | None = None, content_type: str | None = None,
            timeout: float = TIMEOUT) -> tuple[int, str, bytes]:
    req = urllib.request.Request(base_url() + path, data=body, method=method)
    if content_type:
        req.add_header("Content-Type", content_type)
    req.add_header("Accept-Encoding", "identity")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.headers.get("Content-Type", ""), resp.read()
    except urllib.error.HTTPError as err:
        return err.code, err.headers.get("Content-Type", ""), err.read()


def ok_or_exit(status: int, payload: bytes, what: str) -> bytes:
    if status >= 400:
        sys.exit(f"{what} failed: HTTP {status}: {payload[:300].decode(errors='replace')}")
    return payload


def remote_file_path(path: str) -> str:
    return "/files" + urllib.parse.quote(path)


def cmd_status() -> None:
    status, _, payload = request("GET", "/api/status")
    print(ok_or_exit(status, payload, "status").decode())


def cmd_ls(path: str) -> None:
    status, _, payload = request("GET", "/api/files?path=" + urllib.parse.quote(path))
    data = json.loads(ok_or_exit(status, payload, "ls"))
    for entry in data.get("entries", []):
        kind = "d" if entry.get("is_dir") else "-"
        print(f"{kind} {entry.get('size', 0):>8} {entry['path']}")


def clip_levels(data: bytes, margin_db: float = 12.0) -> dict:
    """How loud one 16-bit WAV clip is, never what it says: seconds, RMS and peak in dBFS, and the share of
    100 ms windows at least `margin_db` above the quietest tenth of them (a rough measure of someone speaking)."""
    with wave.open(io.BytesIO(data)) as w:
        rate, channels, width = w.getframerate(), w.getnchannels(), w.getsampwidth()
        frames = w.readframes(w.getnframes())
    if width != 2:
        return {"error": f"{8 * width}-bit audio, expected 16"}
    samples = array("h")
    samples.frombytes(frames[: len(frames) - len(frames) % 2])
    if sys.byteorder == "big":
        samples.byteswap()
    mono = samples[::channels] if channels > 1 else samples   # the channel the voice job sends for transcription
    if not mono:
        return {"seconds": 0.0, "error": "no samples"}
    db = lambda x: 20 * math.log10(max(x, 1) / 32768)  # noqa: E731
    step = max(rate // 10, 1)
    windows = [math.sqrt(sum(s * s for s in mono[i:i + step]) / len(mono[i:i + step])) for i in range(0, len(mono), step)]
    floor = sorted(windows)[len(windows) // 10]
    threshold = max(floor, 1.0) * 10 ** (margin_db / 20)   # digital silence has a floor of 0
    loud = sum(1 for r in windows if r > threshold)
    return {"seconds": round(len(mono) / rate, 2), "channels": channels,
            "rms_db": round(db(math.sqrt(sum(s * s for s in mono) / len(mono))), 1),
            "peak_db": round(db(max(abs(s) for s in mono)), 1), "floor_db": round(db(floor), 1),
            "voiced": round(loud / len(windows), 2)}


def cmd_levels(count: int) -> None:
    """Loudness of the newest voice clips on the device, to tell a silent microphone from a quiet speaker."""
    status, _, payload = request("GET", "/api/files?path=" + urllib.parse.quote("/voice"))
    entries = json.loads(ok_or_exit(status, payload, "ls /voice")).get("entries", [])
    number = lambda e: int(m.group(1)) if (m := re.search(r"clip-(\d+)\.wav$", e.get("path", ""))) else -1  # noqa: E731
    clips = sorted((e for e in entries if number(e) >= 0), key=number)[-count:]
    if not clips:
        sys.exit("no clips in /voice yet: tap the screen and speak first")
    for entry in clips:
        status, _, data = request("GET", remote_file_path(entry["path"]), timeout=60)
        if status >= 400:
            print(f"{entry['path']}: HTTP {status}")
            continue
        print(entry["path"], " ".join(f"{k}={v}" for k, v in clip_levels(data).items()))


def cmd_get(path: str, out: str | None) -> None:
    status, _, payload = request("GET", remote_file_path(path))
    data = ok_or_exit(status, payload, "get")
    if out:
        Path(out).write_bytes(data)
        print(f"saved {len(data)} bytes to {out}")
    else:
        sys.stdout.buffer.write(data)


def cmd_mkdir(path: str) -> None:
    body = json.dumps({"path": path, "recursive": True}).encode()
    status, _, payload = request("POST", "/api/files/mkdir", body, "application/json")
    ok_or_exit(status, payload, "mkdir")


def cmd_put(local: str, remote: str) -> None:
    data = Path(local).read_bytes()
    status, _, payload = request("POST", "/api/files/upload?path=" + urllib.parse.quote(remote), data,
                                 "application/octet-stream")
    ok_or_exit(status, payload, "upload")
    print(f"uploaded {len(data)} bytes to {remote}")


def cmd_send(text: str, session: str = "mosaico-tools") -> None:
    body = json.dumps({"session": session, "client_message_id": str(uuid.uuid4()), "text": text,
                       "files": []}).encode()
    status, _, payload = request("POST", "/api/webim/send", body, "application/json")
    print(ok_or_exit(status, payload, "send").decode())


def cmd_twin(method: str, route: str, body: str | None) -> None:
    data = body.encode() if body is not None else (b"{}" if method == "POST" else None)
    started = time.monotonic()
    status, ctype, payload = request(method, "/api/lua/twin/" + route.lstrip("/"), data,
                                     "application/json" if data is not None else None)
    elapsed = (time.monotonic() - started) * 1000
    if ctype.startswith(("application/json", "text/")):
        print(f"HTTP {status} {ctype} {elapsed:.0f} ms\n{payload.decode(errors='replace')}")
    else:
        print(f"HTTP {status} {ctype} {elapsed:.0f} ms, {len(payload)} bytes")


def cmd_deploy() -> None:
    for local in sorted(SKILL_DIR.rglob("*")):
        if local.is_dir():
            continue
        remote = REMOTE_SKILL + "/" + local.relative_to(SKILL_DIR).as_posix()
        cmd_mkdir(remote.rsplit("/", 1)[0])
        cmd_put(str(local), remote)


def cmd_backup_files(dest: str, root: str = "/") -> None:
    """Copy every file the device's file API can see (its /nand storage) into dest, keeping the tree."""
    out = Path(dest).expanduser()
    count = total = 0
    stack = [root]
    while stack:
        path = stack.pop()
        status, _, payload = request("GET", "/api/files?path=" + urllib.parse.quote(path))
        for entry in json.loads(ok_or_exit(status, payload, f"list {path}")).get("entries", []):
            if entry.get("is_dir"):
                stack.append(entry["path"])
                continue
            status, _, data = request("GET", remote_file_path(entry["path"]), timeout=120)
            if status >= 400:
                print(f"skipped {entry['path']}: HTTP {status}")
                continue
            target = out / entry["path"].lstrip("/")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            count += 1
            total += len(data)
    print(f"backed up {count} files, {total} bytes, to {out}")


DEMO_DIR = Path(__file__).resolve().parent.parent / "demo"


def cmd_demo(action: str) -> None:
    """on: upload the scripted demo and switch it on; off: switch it off. Restart the device to apply."""
    if action == "on":
        cmd_mkdir("/demo")
        for f in sorted(DEMO_DIR.glob("*")):
            if f.suffix in (".json", ".mp3"):
                cmd_put(str(f), f"/demo/{f.name}")
        status, _, payload = request("POST", "/api/files/upload?path=/demo/on", b"1", "application/octet-stream")
        ok_or_exit(status, payload, "demo on")
        print("demo on; restart the device")
    elif action == "off":
        body = json.dumps({"path": "/demo/on"}).encode()
        for method, path in (("DELETE", "/api/files?path=/demo/on"), ("POST", "/api/files/delete")):
            status, _, payload = request(method, path, body if method == "POST" else None,
                                         "application/json" if method == "POST" else None)
            if status < 400:
                print("demo off; restart the device")
                return
        sys.exit(f"could not remove /demo/on (HTTP {status}); delete it in the device's Files page")
    else:
        sys.exit("demo takes on or off")


RULES_PATH = "/router_rules/router_rules.json"
BOOT_RULE_ID = "mosaico_twin_boot"
BOOT_RULE = {
    "id": BOOT_RULE_ID,
    "description": "Start the Mosaico twin (device/skills/mosaico_twin) once the device finishes booting.",
    "enabled": True,
    "consume_on_match": False,
    "ack": "mosaico twin started",
    "match": {"source_cap": "app_claw", "event_type": "startup", "event_key": "boot_completed",
              "content_type": "trigger"},
    "actions": [{"type": "run_script", "input": {"path": "/nand" + REMOTE_SKILL + "/scripts/twin.lua",
                                                  "args": {}, "async": True}}],
}


def cmd_boot_rule(action: str) -> None:
    """Edit router_rules.json in place: only our rule is added or removed; the others are kept as they are."""
    status, _, payload = request("GET", remote_file_path(RULES_PATH))
    rules = json.loads(ok_or_exit(status, payload, "read rules"))
    if not isinstance(rules, list):
        sys.exit("router_rules.json is not a list; not touching it")
    kept = [r for r in rules if not (isinstance(r, dict) and r.get("id") == BOOT_RULE_ID)]
    if action == "install":
        kept.insert(0, BOOT_RULE)
    elif action != "remove":
        sys.exit("boot-rule takes install or remove")
    data = (json.dumps(kept, indent=2) + "\n").encode()
    status, _, payload = request("POST", "/api/files/upload?path=" + urllib.parse.quote(RULES_PATH), data,
                                 "application/octet-stream")
    ok_or_exit(status, payload, "write rules")
    print(f"{action}ed {BOOT_RULE_ID}: {len(rules)} rules before, {len(kept)} after; restart to apply")


def cmd_restart() -> None:
    try:
        status, _, payload = request("POST", "/api/restart", b"{}", "application/json", timeout=8)
    except (TimeoutError, urllib.error.URLError, ConnectionError):
        print("restart sent; the device went down before answering")
        return
    print(ok_or_exit(status, payload, "restart").decode() or f"HTTP {status}")


def main(argv: list[str]) -> None:
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        return
    cmd, args = argv[0], argv[1:]
    if cmd == "status":
        cmd_status()
    elif cmd == "ls":
        cmd_ls(args[0] if args else "/")
    elif cmd == "get":
        cmd_get(args[0], args[1] if len(args) > 1 else None)
    elif cmd == "put":
        cmd_put(args[0], args[1])
    elif cmd == "mkdir":
        cmd_mkdir(args[0])
    elif cmd == "send":
        cmd_send(" ".join(args))
    elif cmd == "twin":
        cmd_twin(args[0].upper(), args[1], args[2] if len(args) > 2 else None)
    elif cmd == "deploy":
        cmd_deploy()
    elif cmd == "backup-files":
        cmd_backup_files(args[0])
    elif cmd == "demo":
        cmd_demo(args[0] if args else "")
    elif cmd == "boot-rule":
        cmd_boot_rule(args[0] if args else "")
    elif cmd == "restart":
        cmd_restart()
    elif cmd == "levels":
        cmd_levels(int(args[0]) if args else 5)
    else:
        sys.exit(f"unknown command {cmd!r}; see --help")


if __name__ == "__main__":
    main(sys.argv[1:])
