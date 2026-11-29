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
    print("talk: all checks passed")


if __name__ == "__main__":
    main()
