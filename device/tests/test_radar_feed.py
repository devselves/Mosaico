"""Checks for device/tools/radar_feed.py against a fake reapan state folder. Run: python3 device/tests/test_radar_feed.py"""
import importlib.util
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time

TOOL = pathlib.Path(__file__).resolve().parent.parent / "tools" / "radar_feed.py"


def run(state: str) -> tuple[dict, str]:
    out = subprocess.run([sys.executable, str(TOOL)], env={**os.environ, "DEVICE_MCP_STATE": state},
                         capture_output=True, text=True, check=True).stdout
    return json.loads(out), out


def main() -> None:
    d = tempfile.mkdtemp()
    now = time.time()
    devices = [
        {"id": "AA:BB:CC:00:00:01", "grp": "AA:BB:CC:00:00:01", "rssi": -45.2, "first": now - 100, "last": now - 1,
         "new": False, "name": "Stranger phone"},
        {"id": "AA:BB:CC:00:00:02", "grp": "AA:BB:CC:00:00:02", "rssi": -58, "first": now - 5, "last": now - 1, "new": True},
        {"id": "AA:BB:CC:00:00:03", "grp": "AA:BB:CC:00:00:02", "rssi": -70, "first": now - 10, "last": now - 2, "new": False},
        {"id": "AA:BB:CC:00:00:04", "grp": "AA:BB:CC:00:00:04", "rssi": -80, "first": now - 500, "last": now - 60, "new": False},
    ]
    pathlib.Path(d, "scan.json").write_text(json.dumps({"at": now, "devices": devices}))
    pathlib.Path(d, "registry.json").write_text(json.dumps(
        {"entries": {"AA:BB:CC:00:00:01": {"label": "My headphones", "category": "owned"}}}))

    radar, raw = run(d)
    assert radar["rings"] == [-50, -70, -90]
    assert len(radar["nodes"]) == 2, "a rotated address joins its group, and a silent node leaves"
    assert "AA:BB" not in raw and "Stranger phone" not in raw, "no address and no stranger's name leaves"
    owned, new = radar["nodes"]
    assert owned["owned"] and owned["name"] == "My headphones" and owned["rssi"] == -45
    assert new.get("isNew") and new["rssi"] == -58 and "name" not in new
    assert 0 <= new["angle"] < 360 and new["id"].startswith("n")

    pathlib.Path(d, "scan.json").write_text(json.dumps({"at": now - 60, "devices": devices}))
    stale, _ = run(d)
    assert stale["nodes"] == [] and stale["scannedAt"] is None, "an old snapshot means the scanner is offline"
    check_sender(radar)
    print("radar_feed: all checks passed")


def check_sender(radar: dict) -> None:
    """The device gets the radar only when its picture changes, at most every MIN_GAP s, and again after RESEND s."""
    spec = importlib.util.spec_from_file_location("radar_feed", TOOL)
    feed = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(feed)
    s = feed.Sender()
    assert s.due(radar, 0.0), "the first radar is sent"
    s.done(radar, 0.0)
    jitter = {**radar, "nodes": [{**n, "rssi": n["rssi"] + 1} for n in radar["nodes"]]}
    moved = {**radar, "nodes": [{**n, "rssi": n["rssi"] - 12} for n in radar["nodes"]]}
    assert not s.due(moved, feed.MIN_GAP - 0.1), "never twice within MIN_GAP"
    assert not s.due(jitter, feed.MIN_GAP + 1), "a 1 dB wobble is not a change"
    assert s.due(moved, feed.MIN_GAP + 1), "a node that moved a ring is sent"
    assert s.due({**radar, "nodes": []}, feed.MIN_GAP + 1), "an emptied radar is sent"
    assert s.due(radar, feed.RESEND), "an unchanged radar is sent again after RESEND"


if __name__ == "__main__":
    main()
