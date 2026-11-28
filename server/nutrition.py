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
