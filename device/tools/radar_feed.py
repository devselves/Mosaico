#!/usr/bin/env python3
"""Turn reapan's scan.json into the twin radar (docs/contracts.md, section 1). Standard library only.

reapan (~/Projects/Hobby/REA/device-mcp) scans BLE on the Mac and writes scan.json. This reads it and produces
a RadarState: rings, nodes and scannedAt. The node angle and label use reapan's own hashes, so the twin radar
matches the terminal one. No raw Bluetooth address and no advertised name of a stranger's device leaves this
script: nodes carry a short hash label, and a name only when the user registered the device in reapan.

    radar_feed.py                       print one RadarState
    radar_feed.py --out FILE            write it atomically to FILE (the web app reads MOSAICO_RADAR_FILE)
    radar_feed.py --device              also POST it to the device (MOSAICO_URL)
    radar_feed.py --every 2 --out FILE --device    keep going (tools/mosaico-up runs this)

The device shares a small command queue with the voice job, so with --every it is sent only when the picture
changes (a node comes or goes, or moves STEP dB), at most every MIN_GAP seconds, and again every RESEND seconds
in case the device restarted and lost it. The file is written every time.

Reads DEVICE_MCP_STATE (default ~/.local/share/device-mcp), like reapan itself.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

STATE = Path(os.environ.get("DEVICE_MCP_STATE", Path.home() / ".local/share/device-mcp"))
RINGS = [-50, -70, -90]
SHOWN = 20.0         # reapan: a node silent this long leaves the radar
NEW_FOR = 30.0       # reapan: a new node flares this long
NEW_MIN_RSSI = -60   # reapan: a new flare needs a close signal
STALE = 5.0          # reapan: a snapshot older than this means the scanner is offline
MAX_NODES = 24
MIN_GAP = 4.0        # seconds between posts to the device
RESEND = 60.0        # post an unchanged radar again after this long
STEP = 5             # dB: a smaller move of one node is not worth a post


def angle_of(key: str) -> float:
    """reapan radar.angle_of, in degrees."""
    return int(hashlib.sha1(key.encode()).hexdigest()[:8], 16) / 2**32 * 360.0


def label_of(key: str) -> str:
    """reapan ident.node_hash, shortened."""
    return "n" + hashlib.sha256(("reapan:" + key).encode()).hexdigest()[:4]


def read_json(path: Path):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return None


def read_registry() -> dict[str, dict]:
    """id -> {label, category}, from registry.json and the older allowlist.json (which counts as owned)."""
    out: dict[str, dict] = {}
    allow = read_json(STATE / "allowlist.json")
    if isinstance(allow, dict):
        for key, val in allow.items():
            name = val if isinstance(val, str) else (val.get("name") if isinstance(val, dict) else None)
            if isinstance(name, str):
                out[key] = {"label": name, "category": "owned"}
    reg = read_json(STATE / "registry.json")
    entries = reg.get("entries", {}) if isinstance(reg, dict) else {}
    for key, val in entries.items():
        if isinstance(val, dict) and isinstance(val.get("label"), str) and val.get("category") in ("owned", "ambient"):
            out[key] = {"label": val["label"], "category": val["category"]}
    return out


def iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat().replace("+00:00", "Z")


def build(now: float | None = None) -> dict:
    now = time.time() if now is None else now
    snap = read_json(STATE / "scan.json")
    if not isinstance(snap, dict) or now - float(snap.get("at", 0)) > STALE:
        return {"rings": RINGS, "nodes": [], "scannedAt": None}

    registry = read_registry()
    groups: dict[str, dict] = {}
    for d in snap.get("devices", []):
        if not isinstance(d, dict) or now - float(d.get("last", 0)) > SHOWN:
            continue
        key = d.get("grp") or d.get("id")
        g = groups.setdefault(key, {"ids": set(), "rssi": -200.0, "first": now, "new": False})
        g["ids"].add(d.get("id"))
        g["rssi"] = max(g["rssi"], float(d.get("rssi", -200)))
        g["first"] = min(g["first"], float(d.get("first", now)))
        g["new"] = g["new"] or bool(d.get("new"))

    nodes = []
    for key, g in groups.items():
        known = next((registry[i] for i in g["ids"] if i in registry), None)
        node = {"id": label_of(key), "rssi": round(g["rssi"]), "angle": round(angle_of(key))}
        if known:
            node["name"] = known["label"]
            if known["category"] == "owned":
                node["owned"] = True
        if g["new"] and now - g["first"] < NEW_FOR and g["rssi"] >= NEW_MIN_RSSI:
            node["isNew"] = True
        nodes.append(node)

    nodes.sort(key=lambda n: (not n.get("owned"), not n.get("isNew"), -n["rssi"]))
    return {"rings": RINGS, "nodes": nodes[:MAX_NODES], "scannedAt": iso(float(snap["at"]))}


def write_atomic(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data))
    os.replace(tmp, path)


def picture(radar: dict) -> dict:
    """What the device draws: each node's signal and flags, by label."""
    return {n["id"]: (n["rssi"], bool(n.get("owned")), bool(n.get("isNew"))) for n in radar["nodes"]}


def changed(old: dict | None, new: dict) -> bool:
    """A node came, went or changed its flags, or its signal moved by STEP dB or more since it was sent."""
    if old is None or old.keys() != new.keys():
        return True
    return any(old[k][1:] != new[k][1:] or abs(old[k][0] - new[k][0]) >= STEP for k in new)


class Sender:
    """Decides when the device needs the radar again; see the module docstring."""

    def __init__(self) -> None:
        self.sent: dict | None = None
        self.at = float("-inf")

    def due(self, radar: dict, now: float) -> bool:
        if now - self.at < MIN_GAP:
            return False
        return changed(self.sent, picture(radar)) or now - self.at >= RESEND

    def done(self, radar: dict, now: float) -> None:
        self.sent, self.at = picture(radar), now


def post_device(radar: dict) -> tuple[bool, str]:
    base = os.environ.get("MOSAICO_URL", "").rstrip("/")
    if not base:
        return False, "skipped: MOSAICO_URL not set"
    req = urllib.request.Request(base + "/api/lua/twin/radar", data=json.dumps(radar).encode(), method="POST")
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=3) as resp:
            return 200 <= resp.status < 300, f"device {resp.status}"
    except urllib.error.HTTPError as err:
        return False, f"device {err.code}"
    except (urllib.error.URLError, OSError) as err:
        return False, f"device unreachable: {getattr(err, 'reason', err)}"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, help="write the RadarState to this file")
    ap.add_argument("--device", action="store_true", help="POST it to the device's twin app")
    ap.add_argument("--every", type=float, default=0, help="repeat every N seconds")
    args = ap.parse_args()

    sender, last_note = Sender(), None
    while True:
        radar = build()
        if args.out:
            write_atomic(args.out, radar)
        if not args.every:
            if args.device:
                post_device(radar)
            print(json.dumps(radar), flush=True)
            return
        if not args.out and not args.device:
            print(f"{len(radar['nodes'])} nodes", flush=True)
        if args.device and sender.due(radar, time.monotonic()):
            ok, note = post_device(radar)
            if ok:
                sender.done(radar, time.monotonic())
            if note != last_note:       # only changes, so a long run keeps a short log
                print(f"{time.strftime('%H:%M:%S')} {note}", flush=True)
                last_note = note
        time.sleep(max(0.5, args.every))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
