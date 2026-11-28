#!/usr/bin/env python3
"""Write the orbit's knowledge into an Obsidian vault: one note per place and one per food, linked both ways.

Input is the owner's food log (docs/contracts.md, section 6) as a JSON list of entries. Output goes to a
`Mosaico/` folder inside the vault: `Places/<place>.md` and `Foods/<food>.md`, with front matter and
[[links]], so Obsidian's graph shows places with their foods around them, the orbit.

A dry run by default: it prints what it would create or change. Only `--commit` writes, and a second run
on an unchanged log changes nothing. It writes only inside `<vault>/Mosaico/` and never deletes a file.
For the Mac's owner only: do not run it on another member's log.

    obsidian_notes.py --log food_log.json --vault ~/Notes            # dry run
    obsidian_notes.py --log food_log.json --vault ~/Notes --commit
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

FOLDER = "Mosaico"
MARK = "<!-- written by Mosaico; edits above this line are kept, below it are replaced -->"


def slug(name: str) -> str:
    """A file name Obsidian and the file system both accept."""
    clean = re.sub(r'[\\/:*?"<>|#^\[\]]+', " ", name).strip()
    return re.sub(r"\s+", " ", clean)[:80] or "Unnamed"


def summarise(entries: list[dict]) -> tuple[dict, dict]:
    places: dict = defaultdict(lambda: {"visits": set(), "foods": defaultdict(lambda: {"count": 0, "kcal": 0.0}),
                                        "lat": None, "lng": None, "last": ""})
    foods: dict = defaultdict(lambda: {"count": 0, "kcal": 0.0, "places": defaultdict(int), "last": "",
                                       "kcalPerServing": None, "brand": None})
    for e in entries:
        food = e.get("food") or {}
        fname = slug(str(food.get("name") or "Unknown food"))
        kcal = float(e.get("kcal") or 0)
        at = str(e.get("at") or "")
        f = foods[fname]
        f["count"] += 1
        f["kcal"] += kcal
        f["last"] = max(f["last"], at)
        f["kcalPerServing"] = food.get("kcalPerServing", f["kcalPerServing"])
        f["brand"] = food.get("brand", f["brand"])
        place = e.get("place") or {}
        if place.get("name"):
            pname = slug(str(place["name"]))
            p = places[pname]
            p["visits"].add(at[:10])                  # one visit per day
            p["foods"][fname]["count"] += 1
            p["foods"][fname]["kcal"] += kcal
            p["lat"], p["lng"] = place.get("lat", p["lat"]), place.get("lng", p["lng"])
            p["last"] = max(p["last"], at)
            f["places"][pname] += 1
    return places, foods


def place_note(name: str, p: dict) -> str:
    lines = ["---", "type: place", f"visits: {len(p['visits'])}", f"last_seen: {p['last'][:10]}"]
    if p["lat"] is not None and p["lng"] is not None:
        lines.append(f"location: [{p['lat']}, {p['lng']}]")
    lines += ["tags: [mosaico/place]", "---", "", f"# {name}", "", MARK, "",
              f"Visited on {len(p['visits'])} day(s), last on {p['last'][:10]}.", "", "## Bought here", ""]
    for food, s in sorted(p["foods"].items(), key=lambda kv: -kv[1]["count"]):
        lines.append(f"- [[{FOLDER}/Foods/{food}|{food}]]: {s['count']} time(s), {round(s['kcal'])} kcal in all")
    return "\n".join(lines) + "\n"


def food_note(name: str, f: dict) -> str:
    lines = ["---", "type: food", f"times: {f['count']}", f"kcal_total: {round(f['kcal'])}"]
    if f["kcalPerServing"] is not None:
        lines.append(f"kcal_per_serving: {f['kcalPerServing']}")
    if f["brand"]:
        lines.append(f"brand: {json.dumps(f['brand'])}")
    lines += [f"last_seen: {f['last'][:10]}", "tags: [mosaico/food]", "---", "", f"# {name}", "", MARK, "",
              f"Logged {f['count']} time(s), {round(f['kcal'])} kcal in all, last on {f['last'][:10]}.", ""]
    if f["places"]:
        lines += ["## Where", ""]
        for place, n in sorted(f["places"].items(), key=lambda kv: -kv[1]):
            lines.append(f"- [[{FOLDER}/Places/{place}|{place}]]: {n} time(s)")
    return "\n".join(lines) + "\n"


def merge(existing: str | None, generated: str) -> str:
    """Keep anything the person wrote above the marker; replace what follows it."""
    if not existing or MARK not in existing:
        return generated
    head = existing.split(MARK, 1)[0]
    gen_head, gen_tail = generated.split(MARK, 1)
    # Front matter and title come from the generated note; the person's own text sits between title and marker.
    own = head.split("\n# ", 1)[1].split("\n", 1)[1] if "\n# " in head else ""
    return gen_head.rstrip("\n") + "\n" + own.lstrip("\n").rstrip("\n") + ("\n\n" if own.strip() else "\n") + MARK + gen_tail


def plan(entries: list[dict], vault: Path) -> list[tuple[str, Path, str]]:
    places, foods = summarise(entries)
    root = vault / FOLDER
    out = []
    for name, p in places.items():
        out.append(("place", root / "Places" / f"{name}.md", place_note(name, p)))
    for name, f in foods.items():
        out.append(("food", root / "Foods" / f"{name}.md", food_note(name, f)))
    return out


def run(entries: list[dict], vault: Path, commit: bool) -> dict:
    counts = {"create": 0, "update": 0, "unchanged": 0}
    for kind, path, text in plan(entries, vault):
        existing = path.read_text() if path.exists() else None
        new = merge(existing, text)
        action = "create" if existing is None else ("unchanged" if existing == new else "update")
        counts[action] += 1
        if action != "unchanged":
            print(f"{action:9} {kind:5} {path.relative_to(vault)}")
            if commit:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(new)
    print(("written: " if commit else "dry run, nothing written: ") + json.dumps(counts))
    return counts


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--log", type=Path, required=True, help="the owner's food log, a JSON list of entries")
    ap.add_argument("--vault", type=Path, required=True, help="the Obsidian vault folder")
    ap.add_argument("--commit", action="store_true", help="write the notes (default: dry run)")
    args = ap.parse_args()
    if not args.vault.is_dir():
        sys.exit(f"no such vault folder: {args.vault}")
    entries = json.loads(args.log.read_text())
    if not isinstance(entries, list):
        sys.exit("the log must be a JSON list of entries")
    run(entries, args.vault.expanduser(), args.commit)


if __name__ == "__main__":
    main()
