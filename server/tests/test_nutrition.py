"""Checks for server/nutrition.py. Run: python3 server/tests/test_nutrition.py"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import nutrition  # noqa: E402


def check(lines, expect):
    got = nutrition.parse(lines)
    for key, value in expect.items():
        assert got.get(key) == value, f"{key}: expected {value!r}, got {got.get(key)!r} from {lines}"
    return got


def main() -> None:
    # Two columns: per 100 g, then per serving.
    check(["Saiz hidangan / Serving size: 28 g", "Per 100 g Per hidangan / serving",
           "Tenaga / Energy 430 kcal 120 kcal", "Gula / Sugar 54 g 15.1 g"],
          {"kcalPer100g": 430, "kcalPerServing": 120, "servingSize": "28 g", "read": "label"})
    # kJ only.
    check(["Energy 1800 kJ 504 kJ"], {"kcalPer100g": 430, "kcalPerServing": 120})
    # One value with a per-100 header and no serving size: per 100 g.
    check(["Nutrition per 100ml", "Tenaga 45 kcal"], {"kcalPer100g": 45, "kcalPerServing": None})
    # One value with a serving size: per serving.
    check(["Serving size 250 ml", "Energy (kcal) 110"], {"kcalPerServing": 110, "servingSize": "250 ml"})
    # Values on the line after the energy label.
    check(["Tenaga / Energy", "350 kcal 98 kcal"], {"kcalPer100g": 350, "kcalPerServing": 98})
    # Comma decimals and "kkal".
    check(["Tenaga 12,5 kkal"], {"kcalPerServing": 13})
    check(["Tenaga 8,5 kkal"], {"kcalPerServing": 8.5})
    # Nothing to read.
    got = check(["Ingredients: sugar, cocoa, milk powder"], {"read": "none"})
    assert "kcalPer100g" not in got and "kcalPerServing" not in got
    # A sugar line mentioning calories elsewhere must not be taken as energy without numbers.
    check(["Low calorie snack"], {"read": "none"})
    # A real can (docs/images/food/food-05-nescafe-can-label.jpg): OCR splits the table into cells and
    # mangles the row label. Boxes are (x, y, w, h) as SekerinShotto gives them.
    boxed = [
        ("( SERVING SIZE: 240ml", (0.313, 0.202, 0.147, 0.024)),
        ("SETIAP HOANGAN/", (0.414, 0.245, 0.106, 0.023)),
        ("37", (0.380, 0.276, 0.027, 0.017)),
        ("Teragy (nergy (kcal)", (0.221, 0.279, 0.092, 0.016)),
        ("89", (0.457, 0.282, 0.027, 0.017)),
        ("Peraga (Energy k.J", (0.221, 0.293, 0.083, 0.018)),
        ("155", (0.374, 0.295, 0.037, 0.016)),
        ("373", (0.450, 0.299, 0.039, 0.019)),
        ("Bermak, Fat kg)", (0.217, 0.311, 0.062, 0.016)),
        ("0,8", (0.372, 0.311, 0.035, 0.017)),
    ]
    got = nutrition.parse_boxed(boxed)
    assert got["kcalPer100g"] == 37 and got["kcalPerServing"] == 89, got
    assert got["servingSize"] == "240 ml" and got["read"] == "label-table" and got["consistent"] is True, got
    # Only the kJ row read: converted.
    no_kcal = [b for b in boxed if b[0] not in ("37", "89", "Teragy (nergy (kcal)")]
    got = nutrition.parse_boxed(no_kcal)
    assert got["kcalPer100g"] == 37 and got["kcalPerServing"] == 89, got
    # The full-size photo: OCR read "89" as "₴9" and the kJ label as "eneg nery kJ".
    full = [
        ("Teraga/ Enery (kcal)", (0.220, 0.276, 0.095, 0.021)),
        ("37", (0.380, 0.278, 0.027, 0.016)),
        ("₴9", (0.459, 0.282, 0.027, 0.017)),
        ("eneg nery kJ", (0.220, 0.289, 0.086, 0.027)),
        ("155", (0.374, 0.295, 0.037, 0.016)),
        ("373", (0.452, 0.299, 0.039, 0.019)),
        ("( SERVING SIZE: 240ml", (0.313, 0.202, 0.147, 0.024)),
    ]
    got = nutrition.parse_boxed(full)
    assert got["kcalPer100g"] == 37 and got["kcalPerServing"] == 89 and got["kcalMatchesKj"] is True, got
    assert got["consistent"] is True, got
    # A wrong column pairing is flagged, not hidden.
    bad = [b if b[0] != "89" else ("189", b[1]) for b in boxed]
    assert nutrition.parse_boxed(bad)["consistent"] is False
    print("nutrition: all checks passed")


if __name__ == "__main__":
    main()
