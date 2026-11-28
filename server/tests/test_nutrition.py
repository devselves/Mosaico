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
    print("nutrition: all checks passed")


if __name__ == "__main__":
    main()
