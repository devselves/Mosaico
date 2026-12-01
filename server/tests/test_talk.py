"""Checks for the pure parts of server/talk.py. Run: python3 server/tests/test_talk.py"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import talk  # noqa: E402


def main() -> None:
    for yes in ("what is this", "Scan this please", "how many calories is this drink", "ini apa", "berapa kalori",
                "How many calories is this?", "what's in this", "can you see this", "scanning now"):
        assert talk.wants_look(yes), yes
    for no in ("hello how are you", "what did I eat today", "good morning"):
        assert not talk.wants_look(no), no
    assert talk.off_lookup("12; rm -rf") is None and talk.off_lookup("123") is None, "only 8-14 digits are looked up"
    p = talk.build_prompt("what is this", {"kind": "product", "product": {"name": "100 PLUS", "kcalPer100": 20}})
    assert "100 PLUS" in p and "'what is this'" in p
    assert "hold it closer" in talk.build_prompt("scan", {"kind": "nothing"})
    assert "camera" not in talk.build_prompt("hello", None)
    assert talk.camera_words(None) is None and "It was not logged." in talk.camera_words({"kind": "product"})
    assert "no barcode" in talk.camera_words({"kind": "nothing"})
    assert talk.ask_web("hello", None) is None, "with no web app configured there is no member answer"

    # The voice follows the reply's language; the Enhanced voice when installed, else the built-in one.
    assert talk.language("Ada dua ratus kalori dalam nasi lemak ini") == "ms"
    assert talk.language("You have about two hundred kcal left today") == "en"
    assert talk.language("ini") == "en", "one Malay word is not enough"
    have = {"Amira (Enhanced)", "Amira", "Samantha"}
    assert talk.pick_voice("ms", have) == "Amira (Enhanced)" and talk.pick_voice("en", have) == "Samantha"
    assert talk.pick_voice("en", set()) == "Samantha", "the built-in voice is the last resort"
    assert talk.spoken("**Done** see [this](https://x.y) about AI") == "Done see this about A I"

    # The reply reaches `say` on stdin, never as an argument.
    calls = []
    import tempfile
    with tempfile.TemporaryDirectory() as td:
        talk.speak_file("-v Bad --help", Path(td), run=lambda cmd, **kw: calls.append((cmd, kw)))
    say_cmd, say_kw = calls[0]
    assert say_cmd[-2:] == ["-f", "-"] and "-v Bad --help" not in say_cmd and say_kw["input"] == b"-v Bad --help"

    # Never the same repair line twice in a row.
    lines = [talk.repair_line() for _ in range(20)]
    assert all(a != b for a, b in zip(lines, lines[1:])) and set(lines) <= set(talk.REPAIRS)
    print("talk: all checks passed")


if __name__ == "__main__":
    main()
