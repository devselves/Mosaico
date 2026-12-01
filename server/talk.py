#!/usr/bin/env python3
"""Talk to the Mosaico directly: tap the screen, speak, and it answers from its own speaker.

No browser and no Agora call needed. This runs on the Mac and does the thinking:

  tap on the device -> 5 s clip -> Whisper here (processor /v1/audio)
    -> if you asked about what it sees ("what is this", "scan", "how many calories is this"):
         a 4 s pause to turn the camera to the food -> device camera -> barcode or label here (/v1/image) -> Open Food Facts, else Claude names the food (/v1/food-photo)
    -> Claude writes one or two spoken sentences (/v1/ask, Claude Code on this Mac)
    -> macOS `say` -> MP3 -> the device fetches and plays it (POST /api/lua/twin/say)

Hearing takes about a second when the processor keeps Whisper loaded (its default), 4 to 7 s more when it does
not; a reply from Claude takes 3 to 5 s. Run either this or the web app's Agora
bridge, not both, or the device gets two answers. What leaves the Mac: the transcript and, for food photos,
the photo go to Anthropic through Claude Code; a barcode number goes to Open Food Facts.

    MOSAICO_URL=http://<device> MOSAICO_LAN_URL=http://<this mac>:8791 \\
    PROCESSOR_URL=http://127.0.0.1:8787 PROCESSOR_TOKEN=... python3 server/talk.py

With MOSAICO_ASK_URL (the web app's /api/local/ask) a turn is answered as the member the device is linked to:
it knows their day and can log food, set the budget and undo. Unlinked, or with the app down, the answer is a
general one. With MOSAICO_STATE_URL (the web app's /api/local/device-state) and MOSAICO_LOCAL_TOKEN it reads the device's state
from the web app's shared copy instead of the board, and falls back to the board when the app is not running.
"""

from __future__ import annotations

import functools
import http.server
import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import inbox

DEVICE = os.environ.get("MOSAICO_URL", "").rstrip("/")
LAN = os.environ.get("MOSAICO_LAN_URL", "").rstrip("/")
PROCESSOR = os.environ.get("PROCESSOR_URL", "http://127.0.0.1:8787").rstrip("/")
TOKEN = os.environ.get("PROCESSOR_TOKEN", "")
VOICE = os.environ.get("MOSAICO_VOICE", "")   # one voice for every reply; unset, the voice follows the reply's language
# Best first: the Enhanced voices (System Settings > Accessibility > Spoken Content > Manage Voices), then the built-ins.
VOICES = {"ms": ("Amira (Enhanced)", "Amira"), "en": ("Aaron (Enhanced)", "Samantha")}
# Common Malay words, from SekerinShotto's voice (voice/talk.py) plus a few about food: two or more of them, and at least
# one word in eight, make a reply Malay.
MALAY = {"ada", "dan", "yang", "dalam", "untuk", "tidak", "tiada", "nota", "saya", "anda", "dengan", "pada", "ini", "itu",
         "tentang", "tak", "boleh", "kepada", "dari", "atau", "tetapi", "ialah", "satu", "dua", "tiga", "lapan", "tarikh",
         "siaran", "hari", "bulan", "telah", "sudah", "akan", "kalau", "sebab", "mana", "apa", "cari", "jumpa",
         "berapa", "kalori", "makan", "minum", "awak", "kamu", "lagi", "sikit", "banyak"}
REPAIRS = (
    "Sorry, I missed that. Could you say it again, a little closer?",
    "Hmm, I didn't catch that. Once more?",
    "Sorry, say that again?",
    "I couldn't hear you clearly. Try again, close to me.",
)
OFF_AGENT = "mosaico-hackathon/0.1 (diet companion demo)"
STATE_URL = os.environ.get("MOSAICO_STATE_URL", "").rstrip("/")   # http://127.0.0.1:3000/api/local/device-state
SUMMARY_URL = os.environ.get("MOSAICO_SUMMARY_URL", "").rstrip("/")   # http://127.0.0.1:3000/api/local/summary
ASK_URL = os.environ.get("MOSAICO_ASK_URL", "").rstrip("/")           # http://127.0.0.1:3000/api/local/ask
LOCAL_TOKEN = os.environ.get("MOSAICO_LOCAL_TOKEN", "")
HISTORY_TURNS = 4          # earlier exchanges sent along, so "log it" can follow "what is this"
HISTORY_SECONDS = 300      # forgotten after this long without a turn
# (when, role, text, brain): brain is "web" (the linked member's answers) or "local" (general ones). In memory only,
# and cleared when the brain changes, so a general answer after an unlink never sees the member's conversation.
HISTORY: list[tuple[float, str, str, str]] = []
FOLLOW_MAX = 3             # questions in a row the device may listen for without a tap
AIM_SECONDS = 4   # time to point the camera at the food after asking
BEEP = "beep.mp3"

# How Mosaico sounds, after SekerinShotto's voice persona (voice/persona.py), in our own words. The web app's SYSTEM
# (web/lib/agent/llm.ts) carries the same paragraph, so a member's answer and a general one sound alike.
MANNER = (
    "Manner: calm, warm and quietly witty, like a thoughtful companion; brief and precise. Prefer understatement to "
    "enthusiasm, with at most one light remark and only when it costs no extra words. Be candid about limits (for "
    "example 'I can't tell that from here'). When it helps, offer one sensible next step. Never flatter or shame, no "
    "exclamation marks, no emoji, and do not call them sir or madam."
)

SYSTEM = (
    "You are Mosaico, a small diet companion device with a face. You are speaking aloud through a tiny speaker. "
    "Answer in this shape, each label at the start of its own line:\n"
    "SAY: one or two short plain sentences, no lists, no markdown, no emoji.\n"
    "ASK: usually empty. One short question (under 15 words) only when you need their answer to help: to clarify "
    "something you could not tell, or to check a next step you are offering. The device listens for the answer "
    "after it speaks.\n"
    "The transcript comes from "
    "a noisy microphone and may contain errors or be in Malay; answer in the language the person used. "
    "Report what a label or product data says; never say a food is healthy or halal yourself. "
    "A kcal figure from a photo is an estimate: say 'about' and give the range. Give wellness guidance only, "
    "never a diagnosis. " + MANNER
)
LOOK = re.compile(r"\b(scan\w*|what(?:'s| is) (?:this|that|it)|(?:this|that) (?:one|drink|food|can|bottle|thing)|"
                  r"calories?|kcal|kalori|is (?:this|that|it)\b|in (?:this|that|it)\b|ini apa|apa ini|"
                  r"berapa kalori|look at|see (?:this|that)|tengok|can you see)\b", re.I)


def log(line: str) -> None:
    """One line with the local time first, so the gaps between turns can be read from the log afterwards."""
    print(f"{time.strftime('%Y-%m-%dT%H:%M:%S')} {line}", flush=True)


def call(method: str, url: str, body: bytes | None = None, headers: dict | None = None, timeout: float = 30):
    req = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.status, resp.read()


def fetch_file(path: str, tries: int = 4) -> bytes:
    """A file from the device. Its file server cuts downloads short now and then (and another client, such
    as the web app's bridge, may be reading the same clip), so check the length and retry."""
    last: Exception | None = None
    for attempt in range(tries):
        try:
            req = urllib.request.Request(DEVICE + "/files" + urllib.parse.quote(path))
            with urllib.request.urlopen(req, timeout=30) as resp:
                want = int(resp.headers.get("Content-Length") or 0)
                data = resp.read()
            if data and (not want or len(data) == want):
                return data
            last = OSError(f"short read: {len(data)} of {want} bytes")
        except Exception as err:  # http.client.IncompleteRead, timeouts, resets
            last = err
        time.sleep(0.8 * (attempt + 1))
    raise OSError(f"could not fetch {path}: {last}")


def processor(path: str, body: bytes, ctype: str, timeout: float = 120) -> dict:
    _, data = call("POST", PROCESSOR + path, body, {"Authorization": f"Bearer {TOKEN}", "Content-Type": ctype}, timeout)
    return json.loads(data)


def wants_look(text: str) -> bool:
    return bool(LOOK.search(text))


def off_lookup(barcode: str) -> dict | None:
    if not re.fullmatch(r"\d{8,14}", barcode):
        return None
    url = (f"https://world.openfoodfacts.org/api/v2/product/{barcode}"
           "?fields=product_name,brands,quantity,serving_size,nutriments")
    try:
        _, data = call("GET", url, headers={"User-Agent": OFF_AGENT}, timeout=15)
    except (urllib.error.URLError, OSError):
        return None
    d = json.loads(data)
    if d.get("status") != 1:
        return None
    p, n = d.get("product") or {}, (d.get("product") or {}).get("nutriments") or {}
    return {"name": p.get("product_name"), "brand": p.get("brands"), "quantity": p.get("quantity"),
            "servingSize": p.get("serving_size"), "kcalPer100": n.get("energy-kcal_100g"),
            "kcalPerServing": n.get("energy-kcal_serving"), "sugarsPer100": n.get("sugars_100g"), "barcode": barcode}


def describe_view() -> dict:
    """What the device camera sees: a product (barcode), a label, a dish, or nothing readable."""
    call("POST", DEVICE + "/api/lua/twin/capture", b"{}", {"Content-Type": "application/json"}, timeout=20)
    jpeg = fetch_file("/captures/latest.jpg")
    read = processor("/v1/image", jpeg, "image/jpeg", 60)
    for b in read.get("barcodes") or []:
        product = off_lookup(str(b.get("payload") or ""))
        if product:
            return {"kind": "product", "product": product}
    nutrition = read.get("nutrition") or {}
    if nutrition.get("read") not in (None, "none"):
        return {"kind": "label", "nutrition": nutrition}
    food = processor("/v1/food-photo", jpeg, "image/jpeg", 90)
    if food.get("isFood"):
        return {"kind": "dish", "food": {k: food.get(k) for k in ("dish", "items", "kcalLow", "kcalHigh", "confidence")}}
    return {"kind": "nothing"}


def recent_history(brain: str) -> list[tuple[str, str]]:
    """The last few exchanges with this brain, as (role, text). Reading never forgets anything: the web app may
    still turn the turn down (the device is not linked) and the general answer then needs its own history."""
    cutoff = time.time() - HISTORY_SECONDS
    HISTORY[:] = [h for h in HISTORY if h[0] >= cutoff]
    return [(role, text) for _, role, text, b in HISTORY if b == brain][-2 * HISTORY_TURNS:]


def remember(brain: str, said: str, answered: str) -> None:
    """Keep an exchange. Everything from the other brain is forgotten first, so an answer after the link changes
    never sees the conversation from before it."""
    HISTORY[:] = [h for h in HISTORY if h[3] == brain]
    HISTORY.extend([(time.time(), "user", said, brain), (time.time(), "assistant", answered, brain)])


def parse_spoken(text: str) -> tuple[str, str]:
    """The general answer as (say, ask) from its SAY: and ASK: lines; text without labels is all said, nothing asked."""
    parts = re.split(r"(?im)^\s*ASK\s*:", (text or "").strip(), maxsplit=1)
    say = re.sub(r"(?i)^\s*SAY\s*:\s*", "", parts[0])
    ask = parts[1] if len(parts) > 1 else ""
    if re.fullmatch(r"(?i)[\s\-\"'().]*(none|empty|no question|n/?a)?[\s\-\"'().]*", ask):
        ask = ""
    return " ".join(say.split()), " ".join(ask.split())[:160]


def build_prompt(transcript: str, view: dict | None, history: list[tuple[str, str]] | None = None) -> str:
    parts = []
    if history:
        parts.append("Earlier in this conversation:\n" + "\n".join(f"{'Them' if r == 'user' else 'You'}: {t}"
                                                                   for r, t in history))
    parts.append(f"The person said: {transcript!r}")
    if view is not None:
        parts.append("They held something up to your camera. What you found (JSON): " + json.dumps(view, ensure_ascii=False))
        if view.get("kind") == "nothing":
            parts.append("You could not read a barcode, a label or a dish. Ask them to hold it closer and steady.")
    return "\n".join(parts)


def language(text: str) -> str:
    """"ms" when the text reads as Malay, else "en"."""
    words = re.findall(r"[a-zA-Z']+", text.lower())
    hits = sum(w in MALAY for w in words)
    return "ms" if hits >= 2 and hits >= 0.12 * max(len(words), 1) else "en"


@functools.lru_cache(maxsize=1)
def installed_voices() -> frozenset[str]:
    out = subprocess.run(["say", "-v", "?"], capture_output=True, text=True, timeout=10).stdout
    return frozenset(re.split(r"\s{2,}", line.strip())[0] for line in out.splitlines() if line.strip())


def pick_voice(lang: str, have: frozenset[str] | set[str] | None = None) -> str:
    """The best installed voice for the language; the last choice is a built-in one."""
    have = installed_voices() if have is None else have
    return next((v for v in VOICES[lang] if v in have), VOICES[lang][-1])


def spoken(text: str) -> str:
    """Plain words for `say`: links and Markdown out, and a standalone AI spelled as letters (else it sounds like "I")."""
    t = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text or "")
    t = re.sub(r"https?://\S+", "", t)
    t = re.sub(r"[`*_#>|~\[\]{}]+", " ", t)
    t = re.sub(r"\b(?:AI|ai)\b", "A I", t)
    return re.sub(r"\s+", " ", t).strip()


_last_repair: list[str] = []


def repair_line() -> str:
    """What to say when nothing was heard: not the same sentence twice in a row."""
    choice = secrets.choice([r for r in REPAIRS if r not in _last_repair])
    _last_repair[:] = [choice]
    return choice


def speak_file(text: str, folder: Path, run=subprocess.run) -> str:
    """Text to an MP3 in the served folder; returns its file name. The text goes to `say` on stdin, never as an
    argument, so a reply that starts with "-" cannot become an option."""
    text = spoken(text)[:600] or "Sorry, I have no answer."
    name = secrets.token_urlsafe(12)
    aiff, mp3 = folder / f"{name}.aiff", folder / f"{name}.mp3"
    run(["say", "-v", VOICE or pick_voice(language(text)), "-o", str(aiff), "-f", "-"], input=text.encode(),
        check=True, timeout=30)
    run(["ffmpeg", "-v", "error", "-y", "-i", str(aiff), "-ac", "1", "-ar", "16000", "-b:a", "48k", str(mp3)],
        check=True, timeout=30)
    aiff.unlink(missing_ok=True)
    for old in sorted((f for f in folder.glob("*.mp3") if f.name != BEEP), key=lambda p: p.stat().st_mtime)[:-5]:
        old.unlink(missing_ok=True)
    return mp3.name


def beep_file(folder: Path) -> str:
    """A short two-tone beep in the served folder, made once: played just before the photo is taken."""
    if not (folder / BEEP).exists():
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=1320:duration=0.12",
                        "-f", "lavfi", "-i", "sine=frequency=1760:duration=0.2", "-filter_complex", "[0][1]concat=n=2:v=0:a=1",
                        "-ac", "1", "-ar", "16000", "-b:a", "48k", str(folder / BEEP)], check=True, timeout=30)
    return BEEP


def device_say(url: str, follow: bool = False) -> None:
    """Play a reply on the device; with follow, it listens for an answer when the reply ends (a chirp says so)."""
    body = {"url": url, "volume": 85} | ({"follow": True} if follow else {})
    call("POST", DEVICE + "/api/lua/twin/say", json.dumps(body).encode(), {"Content-Type": "application/json"}, timeout=10)


def loader(label: str | None) -> None:
    """Show (or clear, with None) the loader on the device, so a slow answer does not look like a hang."""
    try:
        call("POST", DEVICE + "/api/lua/twin/wait", json.dumps({"on": label is not None, "label": label}).encode(),
             {"Content-Type": "application/json"}, timeout=5)
    except (urllib.error.URLError, OSError):
        pass


def read_state(since: int) -> dict:
    """The device's state and the events after `since`. From the web app's shared copy when it is running, so
    the board is read once a second in all (it slows down with several readers); otherwise from the board."""
    if STATE_URL and LOCAL_TOKEN:
        try:
            _, data = call("GET", f"{STATE_URL}?since={since}", headers={"Authorization": f"Bearer {LOCAL_TOKEN}"}, timeout=6)
            return json.loads(data)
        except urllib.error.HTTPError:
            raise                               # the app is up and says the device is not answering: do not add a reader
        except (urllib.error.URLError, OSError, ValueError):
            pass                                # the app is not running: read the board ourselves
    _, data = call("GET", f"{DEVICE}/api/lua/twin/state?since={since}", timeout=5)
    return json.loads(data)


def linked_member() -> str | None:
    """Who the device is linked to, from the web app; None when nobody, or when it cannot be asked."""
    if not (SUMMARY_URL and LOCAL_TOKEN):
        return None
    try:
        _, data = call("GET", SUMMARY_URL, headers={"Authorization": f"Bearer {LOCAL_TOKEN}"}, timeout=6)
        return (json.loads(data).get("device") or {}).get("linkedTo") or None
    except (urllib.error.URLError, OSError, ValueError):
        return None


def camera_words(view: dict | None) -> str | None:
    """What the camera found, for the web app's model. Direct talk never logs a scan itself, and says so."""
    if view is None:
        return None
    if view.get("kind") == "nothing":
        return "The camera took a photo but found no barcode, no nutrition label and no food it could recognise."
    return json.dumps(view, ensure_ascii=False) + " It was not logged."


def ask_web(transcript: str, view: dict | None, follow_up: bool = False) -> tuple[str, str] | None:
    """The answer from the web app, as the member the device is linked to: it knows their day and can log food,
    set the budget and undo (not on a follow-up: heard without a tap, it may be noise turned into a word).
    -> (say, ask), ask being "" when the model asks nothing back. None when there is no such answer (not set up,
    not linked, or the app is down), and the caller then answers without any member data."""
    if not (ASK_URL and LOCAL_TOKEN):
        return None
    body = {"said": transcript, "history": [{"role": role, "text": text} for role, text in recent_history("web")]}
    if follow_up:
        body["followUp"] = True
    if (words := camera_words(view)) is not None:
        body["camera"] = words
    try:
        _, data = call("POST", ASK_URL, json.dumps(body).encode(),
                       {"Authorization": f"Bearer {LOCAL_TOKEN}", "Content-Type": "application/json"}, timeout=90)
        answer = json.loads(data)
    except (urllib.error.URLError, OSError, ValueError):
        return None
    say = answer.get("say") if isinstance(answer, dict) else None
    if not isinstance(say, str) or not say:
        return None
    ask = answer.get("ask") if isinstance(answer.get("ask"), str) else ""
    remember("web", transcript, " ".join(x for x in (say, ask) if x))
    return say, ask


def should_follow(depth: int, kind: str, private: bool, ask: str) -> bool:
    """Listen for an answer without a tap only after a question, or once after not hearing them; never after the
    owner's notes or money (that tool keeps no conversation, and an answer would be heard as a general turn); and
    not forever."""
    return depth < FOLLOW_MAX and not private and (bool(ask) or (kind == "unheard" and depth == 0))


def handle_clip(path: str, folder: Path, depth: int = 0) -> None:
    """One turn. depth counts the answers in a row the device listened for by itself (0: they tapped)."""
    started = time.monotonic()
    loader("Hearing you")
    try:
        wav = fetch_file(path)
        transcript = (processor("/v1/audio", wav, "audio/wav").get("transcript") or "").strip()
        heard = time.monotonic() - started      # fetching the clip and turning it into text
        private, kind, ask = False, "general", ""
        if len(transcript) < 2 and depth > 0:
            # It listened by itself after asking something, and nobody answered: say nothing, like a person would.
            log(f"follow-up: nothing heard ({time.monotonic() - started:.0f} s)")
            loader(None)
            return
        if not (inbox.ENABLED and inbox.route(transcript)):
            log(f"heard: {transcript!r}")
        if len(transcript) < 2:
            kind, reply = "unheard", repair_line()
        elif inbox.ENABLED and inbox.route(transcript):
            # The owner's notes or finances: nothing heard or answered is printed, only which one and how long.
            kind, private = inbox.route(transcript), True
            who = linked_member() if inbox.OWNER else None
            if not inbox.allowed(who):
                kind, reply = "refused", inbox.REFUSAL      # not linked to the owner, or the link cannot be read
            elif kind == "vault":
                loader("Checking notes")
                with tempfile.NamedTemporaryFile(suffix=".wav") as clip:   # not in the folder served to the network
                    clip.write(wav)
                    clip.flush()
                    reply = inbox.vault_answer(clip.name, who)
            else:
                loader("Checking money")
                reply = inbox.finance_answer(transcript, who)
        else:
            view = None
            if wants_look(transcript):
                kind = "food"
                # They were just speaking into the device, so the camera (on the screen side) faces them,
                # not the food: give them a moment to turn it before the photo.
                loader("Turn me to it")
                time.sleep(AIM_SECONDS - 1)
                try:                              # the screen faces away now, so the cue is a sound
                    device_say(f"{LAN}/{beep_file(folder)}")
                except Exception:
                    pass
                time.sleep(1)
                loader("Looking")
                view = describe_view()
            loader("Thinking")
            if view is not None:
                log(f"saw: {json.dumps(view, ensure_ascii=False)[:200]}")
            answer = ask_web(transcript, view, follow_up=depth > 0)
            if answer is None:                    # nobody to answer as: a general answer, with no member data
                prompt = build_prompt(transcript, view, recent_history("local"))
                text = processor("/v1/ask", json.dumps({"system": SYSTEM, "prompt": prompt}).encode(),
                                 "application/json", 90).get("text") or ""
                answer = parse_spoken(text) if text.strip() else ("Sorry, I have no answer.", "")
                remember("local", transcript, " ".join(x for x in answer if x))
            else:
                kind += "+member"
            reply, ask = answer[0], answer[1]
        follow = should_follow(depth, kind, private, ask)
        spoken_text = " ".join(x for x in (reply, ask) if x)
        log(f"reply ({time.monotonic() - started:.0f} s, heard in {heard:.0f} s) [{kind}]: "
            f"{'(not logged)' if private else spoken_text}")
        device_say(f"{LAN}/{speak_file(spoken_text, folder)}", follow=follow)
    except Exception as err:  # keep listening whatever one turn does
        log(f"turn failed: {type(err).__name__}: {err}")
        loader(None)


def main() -> None:
    if not (DEVICE and LAN and TOKEN):
        sys.exit("set MOSAICO_URL, MOSAICO_LAN_URL (this Mac, with the port to serve replies on) and PROCESSOR_TOKEN")
    port = urllib.parse.urlparse(LAN).port or 8791
    folder = Path(tempfile.mkdtemp(prefix="mosaico-talk-"))
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(folder))
    server = http.server.ThreadingHTTPServer(("0.0.0.0", port), handler)   # replies only: random names, 5 kept
    threading.Thread(target=server.serve_forever, daemon=True).start()
    log(f"talk: listening for taps on {DEVICE}; replies served on port {port}")
    # What this run can do, as key=value: the model panel (tools/model) reads the latest of these lines.
    log(f"features: inbox={'on' if inbox.ENABLED else 'off'} state={'web' if STATE_URL and LOCAL_TOKEN else 'board'} "
        f"gate={'on' if inbox.OWNER and SUMMARY_URL and LOCAL_TOKEN else 'off'} "
        f"brain={'web' if ASK_URL and LOCAL_TOKEN else 'local'}")

    since, uptime, first, depth = 0, None, True, 0
    while True:
        try:
            state = read_state(since)
            if uptime is not None and state.get("uptime", 0) < uptime:
                since = 0                       # the device restarted: its event numbers start again
            uptime = state.get("uptime", 0)
            clips = []
            for ev in state.get("events") or []:
                since = max(since, ev.get("seq", 0))
                if ev.get("type") == "voice" and re.fullmatch(r"/voice/clip-\d{1,9}\.wav", str(ev.get("path"))):
                    clips.append((ev["path"], ev.get("follow") is True))
            if clips and not first:             # clips recorded before this started are not answered
                path, followed = clips[-1]
                depth = depth + 1 if followed else 0     # a tap starts the count again
                handle_clip(path, folder, depth)
            first = False
        except (urllib.error.URLError, OSError, ValueError):
            pass
        time.sleep(0.5)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
