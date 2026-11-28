"""Checks for server/obsidian_notes.py in a temporary vault. Run: python3 server/tests/test_obsidian_notes.py"""

import contextlib
import io
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import obsidian_notes as on  # noqa: E402

LOG = [
    {"at": "2026-11-26T10:00:00+08:00", "kcal": 120, "food": {"name": "Chocolate malt drink 3-in-1", "brand": "Example",
     "kcalPerServing": 120}, "place": {"name": "Grocer, Jalan Example", "lat": 3.1, "lng": 101.6}},
    {"at": "2026-11-27T18:00:00+08:00", "kcal": 240, "food": {"name": "Chocolate malt drink 3-in-1", "kcalPerServing": 120},
     "servings": 2, "place": {"name": "Grocer, Jalan Example", "lat": 3.1, "lng": 101.6}},
    {"at": "2026-11-27T19:00:00+08:00", "kcal": 644, "food": {"name": "Nasi lemak / bungkus"},
     "place": {"name": "Gerai Pak Ali"}},
    {"at": "2026-11-28T08:00:00+08:00", "kcal": 90, "food": {"name": "Banana"}},
]


def quiet(fn, *a):
    with contextlib.redirect_stdout(io.StringIO()):
        return fn(*a)


def main() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        vault = Path(tmp)
        (vault / "Other").mkdir()
        (vault / "Other" / "keep.md").write_text("mine")

        counts = quiet(on.run, LOG, vault, False)
        assert counts == {"create": 5, "update": 0, "unchanged": 0}, counts
        assert not (vault / "Mosaico").exists(), "a dry run writes nothing"

        quiet(on.run, LOG, vault, True)
        place = (vault / "Mosaico" / "Places" / "Grocer, Jalan Example.md").read_text()
        assert "visits: 2" in place and "location: [3.1, 101.6]" in place
        assert "[[Mosaico/Foods/Chocolate malt drink 3-in-1|Chocolate malt drink 3-in-1]]: 2 time(s), 360 kcal" in place
        food = (vault / "Mosaico" / "Foods" / "Nasi lemak bungkus.md").read_text()
        assert "[[Mosaico/Places/Gerai Pak Ali|Gerai Pak Ali]]" in food, "a slash in a name becomes a safe file name"
        banana = (vault / "Mosaico" / "Foods" / "Banana.md").read_text()
        assert "## Where" not in banana, "a food with no place has no Where section"

        assert quiet(on.run, LOG, vault, True) == {"create": 0, "update": 0, "unchanged": 5}, "a second run changes nothing"

        # The person's own text above the marker survives an update.
        path = vault / "Mosaico" / "Places" / "Gerai Pak Ali.md"
        text = path.read_text().replace(on.MARK, "My own note: best sambal.\n\n" + on.MARK)
        path.write_text(text)
        more = LOG + [{"at": "2026-11-28T19:00:00+08:00", "kcal": 644, "food": {"name": "Nasi lemak / bungkus"},
                       "place": {"name": "Gerai Pak Ali"}}]
        counts = quiet(on.run, more, vault, True)
        after = path.read_text()
        assert "My own note: best sambal." in after and "visits: 2" in after, after
        assert counts["update"] >= 2

        assert (vault / "Other" / "keep.md").read_text() == "mine", "nothing outside Mosaico/ is touched"
    print("obsidian_notes: all checks passed")


if __name__ == "__main__":
    main()
