#!/usr/bin/env python3
"""Claim check: rate health and nutrition claims against research (docs/contracts.md, section 10).

For each text (a SekerinShotto note, a suggestion, or any text):
  1. Claude lists the checkable health or nutrition claims in it, with search terms for each.
  2. Europe PMC is searched for systematic reviews, meta-analyses and guidelines on each claim.
  3. Claude rates each claim (supported, contradicted, mixed, insufficient) from those abstracts only,
     citing them by number. The code keeps only numbers that point at a retrieved record, so a source
     the search did not return cannot appear in the report, and a rating with no valid source becomes
     "insufficient".

It reports and never edits, tags or deletes a note. Claude runs through Claude Code (`claude -p`, no tools,
no MCP servers), the way SekerinShotto itself calls it. Only the text goes to Claude and only search terms
go to Europe PMC.

    claimcheck.py text "Skipping breakfast slows your metabolism"
    claimcheck.py notes --topic health --limit 5 --out ~/.local/share/mosaico/claimcheck   # the owner's notes
    claimcheck.py file samples.json                                                      # [{id, text}]
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

MODEL = "claude-sonnet-5-5"
RATINGS = ("supported", "contradicted", "mixed", "insufficient")
EPMC = "https://www.ebi.ac.uk/europepmc/webservices/rest/search"
USER_AGENT = "mosaico-claimcheck/0.1 (hackathon project)"
EVIDENCE_TYPES = '(PUB_TYPE:"systematic-review" OR PUB_TYPE:"meta-analysis" OR PUB_TYPE:"guideline" OR PUB_TYPE:"review")'
MAX_TEXT = 6000
MAX_CLAIMS = 3
MAX_SOURCES = 6
ABSTRACT_CHARS = 1100

SYSTEM = ("You check health and nutrition claims for a personal diet companion. You are careful and literal. "
          "You answer with one JSON object only, no prose around it.")


class CheckError(RuntimeError):
    pass


# Claude -----------------------------------------------------------------------------------------------
def claude_ask(prompt: str, model: str = MODEL, timeout: int = 240) -> str:
    """One headless Claude Code call with no tools and no MCP servers. Returns the text of the answer."""
    if not shutil.which("claude"):
        raise CheckError("Claude Code (`claude`) is not installed or not on PATH")
    with tempfile.TemporaryDirectory(prefix="mosaico-claimcheck-") as td:
        cfg = Path(td) / "mcp.json"
        cfg.write_text(json.dumps({"mcpServers": {}}))
        cmd = ["claude", "-p", prompt, "--tools", "", "--strict-mcp-config", "--mcp-config", str(cfg),
               "--append-system-prompt", SYSTEM, "--max-turns", "1", "--no-session-persistence",
               "--output-format", "json", "--model", model]
        try:
            p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL, cwd=td)
        except subprocess.TimeoutExpired:
            raise CheckError("Claude did not answer in time")
    try:
        out = json.loads(p.stdout)
    except json.JSONDecodeError:
        raise CheckError(f"claude failed: {(p.stderr or p.stdout).strip()[-300:]}")
    if out.get("is_error"):
        raise CheckError(f"claude error: {str(out.get('result'))[:300]}")
    return str(out.get("result") or "")


def parse_json_object(text: str) -> dict:
    """The first JSON object in a model answer (tolerates code fences)."""
    match = re.search(r"\{.*\}", text, re.S)
    if not match:
        raise CheckError("no JSON object in the answer")
    try:
        return json.loads(match.group(0))
    except json.JSONDecodeError as err:
        raise CheckError(f"bad JSON in the answer: {err}")


# Steps ------------------------------------------------------------------------------------------------
def extract_claims(text: str, ask=claude_ask) -> list[dict]:
    prompt = (
        "List the checkable health or nutrition claims in the text below: statements about what food, drink, "
        "diet, exercise, supplements or habits do to health or weight, that research could support or contradict. "
        "Skip opinions, recipes, prices, personal stories and anything not about health. "
        f"At most {MAX_CLAIMS} claims, the most important first, each rewritten as one plain sentence in English. "
        "For each, give one or two short literature search phrases in English (keywords, not sentences). "
        'Answer exactly: {"claims": [{"claim": "...", "queries": ["...", "..."]}]} and {"claims": []} if none.\n\n'
        "TEXT:\n" + text[:MAX_TEXT])
    data = parse_json_object(ask(prompt))
    claims = []
    for item in data.get("claims") or []:
        if isinstance(item, dict) and isinstance(item.get("claim"), str) and item["claim"].strip():
            queries = [q for q in item.get("queries") or [] if isinstance(q, str) and q.strip()][:2]
            claims.append({"claim": item["claim"].strip()[:300], "queries": queries or [item["claim"][:120]]})
    return claims[:MAX_CLAIMS]


def _fetch_json(url: str, tries: int = 3) -> dict:
    """GET with a short backoff: Europe PMC answers 503 now and then."""
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.loads(resp.read())
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as err:
            if attempt == tries - 1:
                raise CheckError(f"Europe PMC search failed: {err}")
            time.sleep(2 * (attempt + 1))
    return {}


def europe_pmc(query: str, page_size: int = 5, fetch=None) -> list[dict]:
    """Systematic reviews, meta-analyses, guidelines and reviews matching the query, with abstracts."""
    # No "sort" parameter: sort=RELEVANCE makes the service answer 503 every time (2026-11-28), and
    # relevance is its default order anyway.
    params = {"query": f"({query}) AND {EVIDENCE_TYPES}", "format": "json", "resultType": "core",
              "pageSize": str(page_size)}
    url = EPMC + "?" + urllib.parse.urlencode(params)
    data = (fetch or _fetch_json)(url)
    out = []
    for r in (data.get("resultList") or {}).get("result") or []:
        abstract = re.sub(r"<[^>]+>", " ", r.get("abstractText") or "")
        abstract = re.sub(r"\s+", " ", abstract).strip()
        if not abstract:
            continue
        pmid, doi = r.get("pmid"), r.get("doi")
        src, ext = r.get("source") or "MED", r.get("id") or pmid
        types = [t.lower() for t in ((r.get("pubTypeList") or {}).get("pubType") or [])]
        kind = next((k for k in ("systematic-review", "meta-analysis", "guideline", "review")
                     if any(k.replace("-", " ") in t.replace("-", " ") for t in types)), "review")
        out.append({"title": (r.get("title") or "").strip(), "year": int(r["pubYear"]) if str(r.get("pubYear", "")).isdigit() else None,
                    "pmid": pmid, "doi": doi, "url": f"https://europepmc.org/article/{src}/{ext}", "type": kind,
                    "abstract": abstract[:ABSTRACT_CHARS]})
    return out


def gather(claim: dict, search=europe_pmc, errors: list | None = None) -> list[dict]:
    seen, sources = set(), []
    for q in claim["queries"]:
        try:
            found = search(q)
        except CheckError as err:  # one failed search must not sink the claim
            if errors is not None:
                errors.append(str(err))
            continue
        for rec in found:
            key = rec.get("pmid") or rec.get("doi") or rec["url"]
            if key not in seen:
                seen.add(key)
                sources.append(rec)
    return sources[:MAX_SOURCES]


def rate(claim: str, sources: list[dict], ask=claude_ask) -> dict:
    if not sources:
        return {"rating": "insufficient", "reason": "No systematic review, meta-analysis or guideline was found.",
                "evidence": []}
    listing = "\n\n".join(f"[{i}] {s['title']} ({s.get('year') or 'n.d.'}, {s['type']})\n{s['abstract']}"
                          for i, s in enumerate(sources, 1))
    prompt = (
        "Rate the CLAIM using only the numbered SOURCES (abstracts of reviews and guidelines). "
        "supported: the sources mostly agree with the claim. contradicted: the sources mostly disagree. "
        "mixed: they disagree with each other or only support part of it. insufficient: they do not address it. "
        "Do not use outside knowledge. Cite only source numbers from the list that you relied on. "
        "The reason is one plain sentence a non-scientist understands, without calling anyone wrong. "
        'Answer exactly: {"rating": "supported|contradicted|mixed|insufficient", "reason": "...", "sources": [1, 2]}\n\n'
        f"CLAIM: {claim}\n\nSOURCES:\n{listing}")
    data = parse_json_object(ask(prompt))
    return settle(data, sources)


def settle(data: dict, sources: list[dict]) -> dict:
    """Keep only citations that point at retrieved sources; a rating with none left becomes insufficient."""
    rating = data.get("rating") if data.get("rating") in RATINGS else "insufficient"
    picked, dropped = [], 0
    for n in data.get("sources") or []:
        if isinstance(n, int) and not isinstance(n, bool) and 1 <= n <= len(sources):
            rec = {k: v for k, v in sources[n - 1].items() if k != "abstract"}
            if rec not in picked:
                picked.append(rec)
        else:
            dropped += 1
    reason = str(data.get("reason") or "").strip()[:400]
    if rating != "insufficient" and not picked:
        rating, reason = "insufficient", "The rating had no source from the search behind it, so it is not shown."
    out = {"rating": rating, "reason": reason, "evidence": picked}
    if dropped:
        out["droppedCitations"] = dropped
    return out


def check_text(text: str, source: dict, ask=claude_ask, search=europe_pmc) -> list[dict]:
    items = []
    for claim in extract_claims(text, ask=ask):
        errors: list = []
        sources = gather(claim, search=search, errors=errors)
        if errors and not sources:
            items.append({"source": source, "claim": claim["claim"], "rating": "insufficient",
                          "reason": "The research search failed, so this claim was not checked.", "evidence": [],
                          "searchErrors": errors})
            continue
        result = rate(claim["claim"], sources, ask=ask)
        item = {"source": source, "claim": claim["claim"], **result}
        if errors:
            item["searchErrors"] = errors
        items.append(item)
    return items


# Inputs -----------------------------------------------------------------------------------------------
def sekerinshotto(*args: str) -> dict:
    p = subprocess.run(["sekerinshotto", *args, "--json"], capture_output=True, text=True, timeout=120)
    try:
        out = json.loads(p.stdout)
    except json.JSONDecodeError:
        raise CheckError(f"sekerinshotto {' '.join(args)} failed: {p.stderr.strip()[-200:]}")
    if not out.get("ok"):
        raise CheckError(f"sekerinshotto {' '.join(args)}: {out.get('error') or out}")
    return out["data"]


def owner_notes(topic: str, limit: int) -> list[dict]:
    """Read-only: list and show, nothing else."""
    listed = sekerinshotto("list", "--topic", topic, "--limit", str(limit))
    notes = []
    for row in listed.get("results") or []:
        full = sekerinshotto("show", row["id"])
        notes.append({"id": row["id"], "text": full.get("text") or ""})
    return notes


def report(items: list[dict]) -> dict:
    return {"checkedAt": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
            "items": items}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    t = sub.add_parser("text")
    t.add_argument("text")
    t.add_argument("--source", default="suggestion", choices=("suggestion", "note"))
    n = sub.add_parser("notes")
    n.add_argument("--topic", default="health")
    n.add_argument("--limit", type=int, default=5)
    f = sub.add_parser("file")
    f.add_argument("path", type=Path)
    for p in (t, n, f):
        p.add_argument("--out", type=Path, help="write the report into this folder (outside the repository)")
    args = ap.parse_args()

    if args.cmd == "text":
        inputs = [({"kind": args.source, "id": None}, args.text)]
    elif args.cmd == "notes":
        inputs = [({"kind": "note", "id": x["id"]}, x["text"]) for x in owner_notes(args.topic, args.limit)]
    else:
        inputs = [({"kind": "note", "id": x.get("id")}, x["text"]) for x in json.loads(args.path.read_text())]

    items, started = [], time.monotonic()
    for source, text in inputs:
        try:
            items += check_text(text, source)
        except Exception as err:  # one bad text must not stop the run
            items.append({"source": source, "error": f"{type(err).__name__}: {err}"[:300]})
        print(f"checked {source.get('id') or source['kind']}: {len(items)} item(s) so far", file=sys.stderr)
    rep = report(items)
    rep["elapsedS"] = round(time.monotonic() - started)
    text = json.dumps(rep, indent=2, ensure_ascii=False)
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
        path = args.out / f"claimcheck-{datetime.now().strftime('%Y%m%d-%H%M%S')}.json"
        path.write_text(text + "\n")
        print(f"report: {path}", file=sys.stderr)
    print(text)


if __name__ == "__main__":
    try:
        main()
    except CheckError as err:
        sys.exit(f"claimcheck: {err}")
