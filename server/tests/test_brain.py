"""Checks for server/brain.py with a fake Claude: no network, no model. Run: python3 server/tests/test_brain.py"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import brain  # noqa: E402


def main() -> None:
    good = {"isFood": True, "dish": "Nasi ayam", "items": ["chicken", "rice", 7], "kcalLow": 800, "kcalHigh": 550,
            "portion": "huge", "confidence": "high"}
    out = brain.clean_food(good)
    assert out["kcalLow"] == 550 and out["kcalHigh"] == 800, "the range is ordered"
    assert out["items"] == ["chicken", "rice"] and out["portion"] == "normal" and out["estimate"] is True
    for bad in ({"isFood": False}, {"isFood": True, "dish": "x"}, {"isFood": True, "dish": "", "kcalLow": 1, "kcalHigh": 2},
                {"isFood": True, "dish": "x", "kcalLow": -5, "kcalHigh": 10}, {"isFood": True, "dish": "x", "kcalLow": 1, "kcalHigh": 99999},
                {"isFood": "yes", "dish": "x", "kcalLow": 1, "kcalHigh": 2}, "nonsense", None):
        assert brain.clean_food(bad) == {"isFood": False}, bad

    seen = {}
    def fake_run(prompt, cwd, system, allow_read, max_turns, model):
        files = sorted(p.name for p in Path(cwd).iterdir())
        seen.update(prompt=prompt, files=files, allow_read=allow_read, cwd=cwd)
        return '```json\n{"isFood": true, "dish": "Kuih seri muka", "items": ["kuih"], "kcalLow": 180, "kcalHigh": 260}\n```'
    out = brain.food_photo(b"\xff\xd8fake", ".jpg", run=fake_run)
    assert out["dish"] == "Kuih seri muka" and out["confidence"] == "low" and out["source"] == "claude-vision"
    assert seen["files"] == ["photo.jpg"] and "./photo.jpg" in seen["prompt"], "only the photo is in the folder Claude may read"
    assert not Path(seen["cwd"]).exists(), "the temporary folder is deleted"
    assert brain.food_photo(b"x", ".png", run=lambda *a: "I cannot tell") == {"isFood": False}

    for prompt in ("", " ", "x" * (brain.MAX_PROMPT + 1)):
        try:
            brain.ask(prompt)
            raise AssertionError("expected BrainError")
        except brain.BrainError:
            pass
    print("brain: all checks passed")


if __name__ == "__main__":
    main()
