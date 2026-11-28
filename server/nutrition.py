"""Read kcal and serving size from the OCR lines of a nutrition label. Pure logic, standard library only.

Malaysian labels are bilingual ("Tenaga / Energy", "Saiz hidangan / Serving size") and usually show two
columns, per 100 g (or 100 ml) and per serving, in that order. When only kJ is printed, kcal = kJ / 4.184.
The result says how it was read; a label read by OCR can be wrong, so callers should show it as read,
not as fact.
"""

from __future__ import annotations

import re

KJ_PER_KCAL = 4.184

_ENERGY = re.compile(r"\b(tenaga|energy|energi|kalori|calories?)\b", re.I)
# OCR mangles the bilingual label ("Teragy (nergy (kcal)", "Peraga (Energy k.J"), so rows match loosely.
_ENERGY_LOOSE = re.compile(r"(nergy|nergi|nery|enery|enaga|eraga|kalori|calorie)", re.I)
_UNIT_KCAL = re.compile(r"(k\s?cal|kkal|\bcal\b)", re.I)
_UNIT_KJ = re.compile(r"(k\.?\s?j\b|kilojoule)", re.I)
_CELL = re.compile(r"^\s*(\d+(?:[.,]\d+)?)\s*$")
_KCAL = re.compile(r"(\d+(?:[.,]\d+)?)\s*(?:k\s?cal|kkal)\b", re.I)
_KJ = re.compile(r"(\d+(?:[.,]\d+)?)\s*kj\b", re.I)
_NUMBER = re.compile(r"(?<![\w.])(\d+(?:[.,]\d+)?)(?![\w.])")
_SERVING = re.compile(
    r"(?:saiz\s+hidangan|serving\s+size|per\s+serving|sajian)[^0-9]{0,30}(\d+(?:[.,]\d+)?)\s*(g|ml|gram|ml)\b", re.I)
_PER_100 = re.compile(r"per\s*100\s*(g|ml)", re.I)


def _num(text: str) -> float:
    return float(text.replace(",", "."))


def _round(value: float) -> float:
    """Whole kcal from 10 up, one decimal below; halves round up (12.5 -> 13), as labels do."""
    if value >= 10:
        return int(value + 0.5)
    return int(value * 10 + 0.5) / 10


def _rows(boxed: list[tuple]) -> tuple[list, list]:
    """Split OCR lines (text, box) into label rows and number cells, each with its vertical centre."""
    labels, cells = [], []
    for text, box in boxed:
        if not box or len(box) < 4:
            continue
        x, y, w, h = (float(v) for v in box[:4])
        item = {"text": str(text), "x": x, "cy": y + h / 2, "h": max(h, 1e-6)}
        m = _CELL.match(str(text))
        if m:
            item["value"] = _num(m.group(1))
            cells.append(item)
        else:
            labels.append(item)
    return labels, cells


def _row_values(row: dict, labels: list, cells: list) -> list[float]:
    """Numbers to the right of a label row whose nearest label row is this one, left to right."""
    out = []
    for c in cells:
        if c["x"] <= row["x"]:
            continue
        candidates = [r for r in labels if r["x"] < c["x"]]
        nearest = min(candidates, key=lambda r: abs(r["cy"] - c["cy"]), default=None)
        if nearest is row and abs(row["cy"] - c["cy"]) < 0.9 * max(row["h"], c["h"]):
            out.append(c)
    return [c["value"] for c in sorted(out, key=lambda c: c["x"])]


def parse_table(boxed: list[tuple], serving: str | None = None) -> dict:
    """Read the energy row of a nutrition table from OCR lines with boxes (x, y, w, h, top-left origin)."""
    labels, cells = _rows(boxed)
    kcal_row = next((r for r in labels if _ENERGY_LOOSE.search(r["text"]) and _UNIT_KCAL.search(r["text"])), None)
    kj_row = next((r for r in labels if _ENERGY_LOOSE.search(r["text"]) and _UNIT_KJ.search(r["text"])), None)
    values = _row_values(kcal_row, labels, cells) if kcal_row else []
    line = kcal_row["text"] if kcal_row else None
    kj = [v / KJ_PER_KCAL for v in _row_values(kj_row, labels, cells)] if kj_row else []
    cross = None
    if len(values) < 2 and len(kj) >= 2:
        # OCR lost a kcal cell (it read "89" as "₴9" on a real can); the kJ row has both columns.
        if values:
            cross = any(abs(values[0] - k) <= max(1.5, 0.03 * k) for k in kj[:2])
        values, line = kj, kj_row["text"]
    elif not values and kj:
        values, line = kj, kj_row["text"]
    if not values:
        return {}
    out = {"energyLine": line.strip(), "read": "label-table"}
    if cross is not None:
        out["kcalMatchesKj"] = cross
    if len(values) >= 2:
        out["kcalPer100g"], out["kcalPerServing"] = _round(values[0]), _round(values[1])
    elif serving:
        out["kcalPerServing"] = _round(values[0])
    else:
        out["kcalPer100g"] = _round(values[0])
    return out


def _consistency(out: dict) -> None:
    """When both columns and the serving size are known, check per-100 x size / 100 against per serving."""
    size = re.match(r"([\d.]+)", out.get("servingSize") or "")
    if size and out.get("kcalPer100g") and out.get("kcalPerServing"):
        expected = out["kcalPer100g"] * float(size.group(1)) / 100
        out["consistent"] = abs(expected - out["kcalPerServing"]) <= max(2.0, 0.1 * out["kcalPerServing"])


def parse_boxed(boxed: list[tuple]) -> dict:
    """Text first; if that finds no energy value, read the table by rows. Adds a consistency flag."""
    out = parse([str(t) for t, _ in boxed])
    if out.get("read") == "none":
        table = parse_table(boxed, out.get("servingSize"))
        out.update(table)
    _consistency(out)
    return out


def parse(lines: list[str]) -> dict:
    """-> {kcalPer100g?, kcalPerServing?, servingSize?, energyLine?, read: "label"|"none"}."""
    out: dict = {"read": "none"}
    text = "\n".join(lines)

    serving = _SERVING.search(text)
    if serving:
        out["servingSize"] = f"{_round(_num(serving.group(1)))} {serving.group(2).lower().replace('gram', 'g')}"

    has_per_100 = bool(_PER_100.search(text))
    for i, line in enumerate(lines):
        if not _ENERGY.search(line):
            continue
        # The values may sit on the energy line itself or on the next line (two-row tables).
        window = line + " " + (lines[i + 1] if i + 1 < len(lines) else "")
        kcal = [_num(v) for v in _KCAL.findall(window)]
        if not kcal:
            kj = [_num(v) for v in _KJ.findall(window)]
            kcal = [v / KJ_PER_KCAL for v in kj]
        if not kcal and "kcal" in line.lower():
            kcal = [_num(v) for v in _NUMBER.findall(window)]
        if not kcal:
            continue
        out["energyLine"] = line.strip()
        out["read"] = "label"
        if len(kcal) >= 2:
            out["kcalPer100g"], out["kcalPerServing"] = _round(kcal[0]), _round(kcal[1])
        elif has_per_100 and not serving:
            out["kcalPer100g"] = _round(kcal[0])
        else:
            out["kcalPerServing"] = _round(kcal[0])
        break
    return out
