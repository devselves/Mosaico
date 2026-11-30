"""Checks for server/inbox.py with made-up figures; no real tool is run. Run: python3 server/tests/test_inbox.py"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import inbox  # noqa: E402

ROUTES = {
    "what did I save about docker": "vault",
    "any events this week": "vault",
    "search my notes about finance": "vault",       # notes words win over money words
    "give me my briefing": "vault",
    "how much do I owe": "finance",
    "can I afford a car": "finance",
    "is payday done": "finance",
    "berapa hutang saya": "finance",
    "do I have any surplus": "finance",
    "how many calories is this": None,              # food stays with the camera
    "what is this": None,
    "how much is it": None,
    "hello how are you": None,
}

VOICE = """
you: what is the status
say: The vault is in good order: ten items, all read
     cleanly.
  - Failures: none.
  - Backlog: two notes have no topic.
ask: Shall I open the review queue?
[heard 1.0s]
"""


def fake(code: int, data: dict):
    return lambda command: (code, data)


def main() -> None:
    for said, want in ROUTES.items():
        assert inbox.route(said) == want, (said, inbox.route(said))

    # The gate: with an owner named, only a device linked to them is answered; unknown is refused.
    assert inbox.allowed(None) and inbox.allowed("anyone"), "with no owner named there is no check"
    inbox.OWNER = "Owner Name"
    assert inbox.allowed("Owner Name") and not inbox.allowed("Someone Else") and not inbox.allowed(None)
    # The answers check it themselves, before any tool runs, so no caller can skip it.
    inbox.SEKERIN = inbox.PAN = "/nonexistent/should-not-run"
    assert inbox.vault_answer("clip.wav", "Someone Else") == inbox.REFUSAL and inbox.vault_answer("clip.wav", None) == inbox.REFUSAL
    assert inbox.finance_answer("how much do I owe", "Someone Else") == inbox.REFUSAL
    assert inbox.finance_answer("how much do I owe", "Owner Name") == "I could not reach your finances just now."
    inbox.OWNER = ""

    spoken = inbox.parse_voice(VOICE)
    assert spoken == "The vault is in good order: ten items, all read cleanly. Shall I open the review queue?", spoken
    assert inbox.parse_voice("nothing useful") == ""

    debts = {"total_principal": 12345.6, "monthly_installment": 400, "debts": [{}, {}]}
    assert inbox.finance_sentence("how much do I owe", fake(0, debts)) == "You owe 12,346 ringgit across 2 debts, and pay 400 ringgit a month."
    assert inbox.finance_sentence("any loans", fake(0, {"total_principal": 0, "debts": []})) == "You have no debts recorded."
    ratios = {"floor_basis": {"ratio": 41.6}, "facilities_basis": {"ratio": 20.2}}
    assert "42 percent" in inbox.finance_sentence("can I afford it", fake(0, ratios))
    assert inbox.finance_sentence("any surplus", fake(0, {"total": 0})) == "There is no surplus to redirect right now."
    assert "still to be done" in inbox.finance_sentence("money", fake(2, {"payday": 25}))
    assert "is done" in inbox.finance_sentence("money", fake(0, {"payday": 25}))
    assert "No payday" in inbox.finance_sentence("money", fake(1, {}))
    assert "could not" in inbox.finance_sentence("how much do I owe", fake(1, {}))   # a failed read is said, not guessed
    print("inbox: all checks passed")


if __name__ == "__main__":
    main()
