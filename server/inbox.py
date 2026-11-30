"""Personal inbox for direct talk (server/talk.py): the owner's saved notes and their finances, by voice.

Off unless MOSAICO_INBOX=1, because the device has no login: whoever taps it hears the answer aloud. With
MOSAICO_OWNER set it answers only for that member: both answers take `who` (for a tap, the member the device is
linked to, which says who linked it, not who tapped it) and refuse anyone else, so every caller gets the check.
Both sources are command-line tools on this Mac and both are only ever read:

  notes    -> `sekerinshotto voice <clip> --once` (its own speech model and Claude Code, read-only vault;
              stdin is closed, so its "type y to write" step can never happen)
  finance  -> a fixed list of read-only `pan` commands; the sentence is built here from their JSON, so the
              figures never leave the Mac and no model is asked

Nothing from either source is printed or logged. The tools are found by SEKERIN_BIN and PAN_BIN.
"""

from __future__ import annotations

import json
import os
import re
import subprocess

ENABLED = os.environ.get("MOSAICO_INBOX") == "1"
# The member these notes and finances belong to, as the web app names them. With it set, the inbox answers only
# while the device is linked to that member (the web app's "Link to me"); with it empty there is no such check.
OWNER = os.environ.get("MOSAICO_OWNER", "").strip()
REFUSAL = "That is private. Link me to its owner first."
SEKERIN = os.environ.get("SEKERIN_BIN", "sekerinshotto")
PAN = os.environ.get("PAN_BIN", "pan")

# Words that name the notes win over money words ("notes about finance" is a notes question).
VAULT = re.compile(r"\b(vault|inbox|notes?|saved?|screenshots?|search|find|events?|promos?|briefing|posts?|"
                   r"bookmarks?|nota|cari)\b", re.I)
FINANCE = re.compile(r"\b(money|financ\w*|debts?|loans?|owe|payday|salary|afford|surplus|installments?|"
                     r"duit|hutang|gaji)\b", re.I)
FOOD = re.compile(r"\b(calories?|kcal|kalori)\b", re.I)

# The only `pan` commands voice can reach. All are read-only; none takes --commit.
DEBT = re.compile(r"\b(debts?|loans?|owe|installments?|hutang)\b", re.I)
AFFORD = re.compile(r"\bafford\b", re.I)
SWEEP = re.compile(r"\bsurplus\b", re.I)


def allowed(linked: str | None) -> bool:
    """Whether the inbox may answer, given who the device is linked to (None when unknown or nobody)."""
    return not OWNER or linked == OWNER


def route(transcript: str) -> str | None:
    """'vault', 'finance', or None when the question is not for the inbox."""
    if FOOD.search(transcript):
        return None
    if VAULT.search(transcript):
        return "vault"
    if FINANCE.search(transcript):
        return "finance"
    return None


def parse_voice(text: str) -> str:
    """The headline and the closing question from `sekerinshotto voice` output; the key points are left out."""
    parts: dict[str, list[str]] = {"say": [], "ask": []}
    current = None
    for line in text.splitlines():
        head = re.match(r"(say|ask):\s*(.*)", line)
        if head:
            current = head.group(1)
            parts[current].append(head.group(2).strip())
        elif current and line.startswith("     ") and line.strip():
            parts[current].append(line.strip())      # a wrapped line of the same sentence
        else:
            current = None
    return " ".join(parts["say"] + parts["ask"]).strip()


def vault_answer(wav_path: str, who: str | None) -> str:
    if not allowed(who):
        return REFUSAL
    try:
        done = subprocess.run([SEKERIN, "voice", wav_path, "--once"], stdin=subprocess.DEVNULL,
                              capture_output=True, text=True, timeout=150)
    except (OSError, subprocess.TimeoutExpired):
        return "I could not reach your notes just now."
    return parse_voice(done.stderr + "\n" + done.stdout) or "I found nothing to say about that in your notes."


def pan(command: str) -> tuple[int, dict]:
    done = subprocess.run([PAN, command, "--json"], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
    body = json.loads(done.stdout)
    return done.returncode, (body.get("data") or {}) if body.get("ok") else {}


def rm(amount: float) -> str:
    return f"{round(amount):,} ringgit"


def finance_sentence(transcript: str, run=pan) -> str:
    """One or two spoken sentences from a read-only `pan` command chosen by the words used."""
    if AFFORD.search(transcript):
        _, d = run("afford")
        floor, bank = d.get("floor_basis") or {}, d.get("facilities_basis") or {}
        if "ratio" not in floor or "ratio" not in bank:
            return "I could not work out your commitments."
        return (f"Everything you have committed takes {round(floor['ratio'])} percent of your income. "
                f"A bank would count {round(bank['ratio'])} percent. That is a ratio, not a loan decision.")
    if SWEEP.search(transcript):
        _, d = run("sweep")
        total = d.get("total")
        if total is None:
            return "I could not work out your surplus."
        return f"{rm(total)} of surplus can be redirected." if total > 0 else "There is no surplus to redirect right now."
    if DEBT.search(transcript):
        _, d = run("debt")
        debts = d.get("debts") or []
        if "total_principal" not in d:
            return "I could not read your debts."
        if not debts:
            return "You have no debts recorded."
        return (f"You owe {rm(d['total_principal'])} across {len(debts)} debt{'s' if len(debts) != 1 else ''}, "
                f"and pay {rm(d.get('monthly_installment', 0))} a month.")
    code, d = run("due")
    if code == 1 or "payday" not in d:
        return "No payday is set, so there is nothing due."
    state = "is still to be done" if code == 2 else "is done"
    return f"Payday is day {d['payday']} of the month, and this month's allocation {state}."


def finance_answer(transcript: str, who: str | None) -> str:
    if not allowed(who):
        return REFUSAL
    try:
        return finance_sentence(transcript)
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return "I could not reach your finances just now."
