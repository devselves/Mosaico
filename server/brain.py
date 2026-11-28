"""Claude through Claude Code on this Mac (`claude -p`), with no API key (docs/contracts.md, section 7).

Two uses: answer a text prompt (voice tools, meal suggestions), and name the food in a photo with a kcal
range (unpackaged food, #40). Each call starts a fresh headless session with no MCP servers and no session
kept. Text calls get no tools at all; photo calls may only Read, inside a private temporary folder that
holds nothing but the photo. Unlike the rest of the processor, these calls leave the Mac: the prompt or the
photo goes to Anthropic through the signed-in Claude Code account.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

MODEL = "claude-haiku-5-5"     # measured here: about 4-5 s for a short answer, 6.5 s for a photo
TIMEOUT_S = 60
MAX_PROMPT = 12000

FOOD_PROMPT = (
    "Read the image file ./photo{ext} . It shows food or drink, probably bought in Malaysia. "
    "Answer with one JSON object only, no prose: "
    '{{"isFood": boolean, "dish": string, "items": [string], "kcalLow": number, "kcalHigh": number, '
    '"portion": "small"|"normal"|"large", "confidence": "low"|"medium"|"high"}}. '
    "kcalLow and kcalHigh are an honest range for everything in the photo as one meal; widen it when unsure. "
    'If it is not food or drink, answer {{"isFood": false}}.'
)


class BrainError(RuntimeError):
    pass


def _run(prompt: str, cwd: str, system: str | None, allow_read: bool, max_turns: int, model: str) -> str:
    if not shutil.which("claude"):
        raise BrainError("Claude Code (`claude`) is not installed or not on PATH")
    cfg = Path(cwd) / ".mcp-empty.json"
    cfg.write_text(json.dumps({"mcpServers": {}}))
    cmd = ["claude", "-p", prompt, "--strict-mcp-config", "--mcp-config", str(cfg), "--max-turns", str(max_turns),
           "--no-session-persistence", "--output-format", "json", "--model", model]
    cmd += ["--allowedTools", "Read"] if allow_read else ["--tools", ""]
    if system:
        cmd += ["--append-system-prompt", system]
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=TIMEOUT_S, stdin=subprocess.DEVNULL, cwd=cwd)
    except subprocess.TimeoutExpired:
        raise BrainError("Claude did not answer in time")
    try:
        out = json.loads(p.stdout)
    except json.JSONDecodeError:
        raise BrainError("Claude Code failed to answer")
    if out.get("is_error"):
        raise BrainError("Claude returned an error")
    return str(out.get("result") or "")


def ask(prompt: str, system: str | None = None, model: str = MODEL) -> str:
    """A text answer. No tools, one turn."""
    if not prompt.strip() or len(prompt) > MAX_PROMPT or len(system or "") > MAX_PROMPT:
        raise BrainError(f"prompt and system must be 1 to {MAX_PROMPT} characters")
    with tempfile.TemporaryDirectory(prefix="mosaico-brain-") as tmp:
        return _run(prompt, tmp, system, allow_read=False, max_turns=1, model=model).strip()


def clean_food(data: dict) -> dict:
    """Validate the model's answer; anything out of shape becomes a plain "not recognised"."""
    if not isinstance(data, dict) or data.get("isFood") is not True:
        return {"isFood": False}
    low, high = data.get("kcalLow"), data.get("kcalHigh")
    ok_num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool) and 0 <= v <= 5000
    if not (ok_num(low) and ok_num(high)) or not isinstance(data.get("dish"), str) or not data["dish"].strip():
        return {"isFood": False}
    low, high = sorted((round(low), round(high)))
    items = [str(i)[:80] for i in data.get("items") or [] if isinstance(i, str)][:12]
    return {
        "isFood": True,
        "dish": data["dish"].strip()[:120],
        "items": items,
        "kcalLow": low,
        "kcalHigh": high,
        "portion": data.get("portion") if data.get("portion") in ("small", "normal", "large") else "normal",
        "confidence": data.get("confidence") if data.get("confidence") in ("low", "medium", "high") else "low",
        "estimate": True,           # always an estimate: the UI must show the range and say so
        "source": "claude-vision",
    }


def food_photo(image: bytes, suffix: str, model: str = MODEL, run=_run) -> dict:
    """Name the dish and estimate a kcal range from a photo."""
    with tempfile.TemporaryDirectory(prefix="mosaico-brain-") as tmp:
        (Path(tmp) / f"photo{suffix}").write_bytes(image)
        text = run(FOOD_PROMPT.format(ext=suffix), tmp, None, True, 3, model)
    match = re.search(r"\{.*\}", text, re.S)
    if not match:
        return {"isFood": False}
    try:
        return clean_food(json.loads(match.group(0)))
    except json.JSONDecodeError:
        return {"isFood": False}
