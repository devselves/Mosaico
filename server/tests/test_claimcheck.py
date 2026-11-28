"""Checks for server/claimcheck.py with a fake Claude and a fake Europe PMC: no network, no model.
Run: python3 server/tests/test_claimcheck.py"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import claimcheck as cc  # noqa: E402

SOURCES = [
    {"title": "Breakfast and weight: a meta-analysis", "year": 2019, "pmid": "111", "doi": "10.1/a",
     "url": "https://europepmc.org/article/MED/111", "type": "meta-analysis", "abstract": "No effect on energy expenditure."},
    {"title": "Breakfast habits: a systematic review", "year": 2021, "pmid": "222", "doi": "10.1/b",
     "url": "https://europepmc.org/article/MED/222", "type": "systematic-review", "abstract": "Little difference."},
]


def fake_search(query):
    return [dict(s) for s in SOURCES]


def fake_ask_factory(rating_answer):
    def ask(prompt):
        if prompt.startswith("List the checkable"):
            return '```json\n{"claims": [{"claim": "Skipping breakfast slows metabolism", "concepts": [["skipping breakfast", "breakfast omission"], ["metabolic rate", "energy expenditure"]]}]}\n```'
        return json.dumps(rating_answer)
    return ask


def main() -> None:
    # A normal answer keeps its citations, without the abstracts.
    items = cc.check_text("text", {"kind": "note", "id": "x"}, ask=fake_ask_factory(
        {"rating": "contradicted", "reason": "Reviews find no effect.", "sources": [1, 2]}), search=fake_search)
    assert len(items) == 1 and items[0]["rating"] == "contradicted"
    assert [e["pmid"] for e in items[0]["evidence"]] == ["111", "222"]
    assert all("abstract" not in e for e in items[0]["evidence"])
    assert items[0]["source"] == {"kind": "note", "id": "x"}

    # Duplicate search hits across the two queries are merged.
    assert len(cc.gather({"claim": "c", "queries": ["a", "b"]}, search=fake_search)) == 2

    # An invented citation (number 7, a string, a bool) is dropped and counted.
    out = cc.settle({"rating": "supported", "reason": "r", "sources": [2, 7, "1", True]}, SOURCES)
    assert [e["pmid"] for e in out["evidence"]] == ["222"] and out["droppedCitations"] == 3

    # A rating with no valid source left becomes insufficient.
    out = cc.settle({"rating": "contradicted", "reason": "r", "sources": [9]}, SOURCES)
    assert out["rating"] == "insufficient" and out["evidence"] == []

    # An unknown rating becomes insufficient; no sources found means insufficient without asking.
    assert cc.settle({"rating": "fake news", "sources": [1]}, SOURCES)["rating"] == "insufficient"
    assert cc.rate("c", [], ask=lambda p: (_ for _ in ()).throw(AssertionError("must not ask")))["rating"] == "insufficient"

    # No claims, no items.
    assert cc.check_text("a recipe", {"kind": "note", "id": "y"}, ask=lambda p: '{"claims": []}', search=fake_search) == []

    # Europe PMC parsing: tags stripped, records without an abstract skipped, type and link derived.
    page = {"resultList": {"result": [
        {"pmid": "333", "doi": "10.1/c", "source": "MED", "id": "333", "title": "T", "pubYear": "2020",
         "abstractText": "<h4>Results</h4> Fewer <i>colds</i>.", "pubTypeList": {"pubType": ["Systematic Review"]}},
        {"pmid": "444", "title": "No abstract", "pubYear": "2018"}]}}
    recs = cc.europe_pmc("vitamin c", fetch=lambda url: page)
    assert len(recs) == 1 and recs[0]["abstract"] == "Results Fewer colds ." and recs[0]["type"] == "systematic-review"
    assert recs[0]["url"] == "https://europepmc.org/article/MED/333" and recs[0]["year"] == 2020

    # A failed search is recorded, and with no sources at all the claim is not rated.
    def broken(q):
        raise cc.CheckError("Europe PMC search failed: HTTP Error 503")
    items = cc.check_text("t", {"kind": "note", "id": "z"}, ask=fake_ask_factory({}), search=broken)
    assert items[0]["rating"] == "insufficient" and items[0]["searchErrors"] and items[0]["evidence"] == []
    calls = []
    def flaky(q):
        calls.append(q)
        if len(calls) == 1:
            raise cc.CheckError("503")
        return fake_search(q)
    items = cc.check_text("t", {"kind": "note", "id": "z"}, ask=fake_ask_factory(
        {"rating": "mixed", "reason": "r", "sources": [1]}), search=flaky)
    assert items[0]["rating"] == "mixed" and len(items[0]["searchErrors"]) == 1

    # The code, not the model, writes the search syntax.
    concepts = cc.clean_concepts([['skipping "breakfast") OR (x', "breakfast omission"], ["body weight"], "obesity", 7])
    assert concepts == [["skipping breakfast x", "breakfast omission"], ["body weight"], ["obesity"]], concepts
    q = cc.build_queries([["vitamin C"], ["common cold", "colds"]])
    assert q[0] == '(TITLE:"vitamin C") AND ("common cold" OR "colds")' and q[1] == '("vitamin C") AND ("common cold" OR "colds")', q

    # A model answer without JSON is an error, not a silent pass.
    try:
        cc.parse_json_object("I think it is fine")
        raise AssertionError("expected CheckError")
    except cc.CheckError:
        pass
    print("claimcheck: all checks passed")


if __name__ == "__main__":
    main()
