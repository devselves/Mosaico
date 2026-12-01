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

    # The general answer's SAY and ASK lines.
    assert talk.parse_spoken("SAY: You have 400 left.\nASK: Want a dinner idea?") == ("You have 400 left.", "Want a dinner idea?")
    assert talk.parse_spoken("SAY: Fine.\nASK: none") == ("Fine.", "")
    assert talk.parse_spoken("SAY: Fine.\nASK:") == ("Fine.", "")
    assert talk.parse_spoken("Just words, no labels.") == ("Just words, no labels.", ""), "no labels: all said, nothing asked"
    assert talk.parse_spoken("SAY: Two\nlines.\nASK: Ok?") == ("Two lines.", "Ok?")

    # History: kept per brain, and forgotten when the brain changes (an unlinked answer never sees a member's talk).
    talk.HISTORY.clear()
    talk.remember("web", "what did I eat", "Nasi lemak. Want to log dinner?")
    assert talk.recent_history("web") == [("user", "what did I eat"), ("assistant", "Nasi lemak. Want to log dinner?")]
    assert talk.recent_history("local") == [], "a general answer does not see the member's history"
    talk.remember("local", "hello", "Hello. Want a snack idea?")
    assert all(h[3] == "local" for h in talk.HISTORY), "answering generally forgets the member's conversation"
    # The app is up but the device is unlinked: ask_web reads the web history, is turned down, and the general
    # answer that follows must still have its own history (the follow-up "yes" needs the question).
    assert talk.recent_history("web") == []
    assert talk.recent_history("local") == [("user", "hello"), ("assistant", "Hello. Want a snack idea?")]
    talk.remember("web", "log it", "Logged.")
    assert talk.recent_history("local") == [], "and a member's answer forgets the general one"
    assert "Earlier in this conversation:\nThem: hi\nYou: Hello." in talk.build_prompt("yes", None, [("user", "hi"), ("assistant", "Hello.")])

    # When the device listens again by itself.
    assert talk.should_follow(0, "general", False, "Want a dinner idea?"), "after a question"
    assert not talk.should_follow(0, "general", False, ""), "not after a plain answer"
    assert talk.should_follow(0, "unheard", False, ""), "once after not hearing them"
    assert not talk.should_follow(1, "unheard", False, ""), "but not again"
    assert not talk.should_follow(0, "vault", True, "Anything else?") and not talk.should_follow(0, "refused", True, ""), \
        "never after the owner's notes, money or a refusal"
    assert not talk.should_follow(talk.FOLLOW_MAX, "general+member", False, "And then?"), "not forever"

    # Never the same repair line twice in a row.
    lines = [talk.repair_line() for _ in range(20)]
    assert all(a != b for a, b in zip(lines, lines[1:])) and set(lines) <= set(talk.REPAIRS)
    print("talk: all checks passed")


if __name__ == "__main__":
    main()
