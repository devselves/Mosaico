"""Checks for tools/model/mosaico-model with a made-up config and log. Run: python3 tools/model/test_model.py"""
import importlib.machinery
import importlib.util
import json
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
loader = importlib.machinery.SourceFileLoader("mosaico_model", str(HERE / "mosaico-model"))
spec = importlib.util.spec_from_loader("mosaico_model", loader)
model = importlib.util.module_from_spec(spec)
loader.exec_module(model)

CFG = {
    "turns": {"window_days": 7, "min_turns": 20, "include_untimed": True, "session_marker": "listening", "retry_route": "unheard",
              "min_runs": 5},
    "uncertainty": {"level": 0.95, "draws": 500, "seed": 1},
    "speech": {"warm_seconds": 2, "idle_minutes": [10], "cold_penalty_seconds": [4, 12], "kappa_seconds_per_hour": None,
               "kappa_examples": [10], "min_gaps": 20, "bursty_cv": 1.2},
    "board": {"service_rate_per_s": 3.0, "stall_seconds": 3.0},
    "levels": ["public", "member", "owner"],
    "resources": {"hw": "public", "DIET": "member", "VAULT": "owner"},
    "nodes": {"A": {"reads": ["hw"]}, "B": {"reads": ["DIET"], "writes": ["DIET"]}, "C": {"reads": ["VAULT"]}},
    "entries": {"TAP": {"clearance": "public", "clearance_if": {"fact": "gate=on", "then": "owner"}}, "UI": {"clearance": "member"}},
    "candidates": {"x": {"cost_hours": 1}, "y": {"cost_hours": 2}, "z": {"cost_hours": 4}},
    "capabilities": {"one": {"value": 8, "needs": ["x"]}, "two": {"value": 6, "needs": ["x", "y"]}, "three": {"value": 9, "needs": ["x", "y", "z"]}},
}


def main() -> None:
    # Reachability and leaks.
    edges = {("TAP", "A"), ("A", "C"), ("UI", "B")}
    table = model.reach_table(CFG, edges)
    assert table["TAP"] == {"hw": "r", "DIET": ".", "VAULT": "r"} and table["UI"]["DIET"] == "W", table
    assert model.leaks(CFG, table, set()) == [("TAP", "VAULT")], "owner data on a public channel is a leak"
    assert model.leaks(CFG, table, {"gate=on"}) == [], "the gate raises what the channel may carry"

    # A guard whose fact holds stops the walk: what lies past it is not a leak. Without the fact it is.
    cfg = {**CFG, "nodes": {**CFG["nodes"], "G": {"guard_if": "guard=on"}}}
    edges = {("TAP", "G"), ("G", "C"), ("UI", "B")}
    assert model.guards(cfg, set()) == frozenset() and model.guards(cfg, {"guard=on"}) == frozenset({"G"})
    assert model.leaks(cfg, model.reach_table(cfg, edges, model.guards(cfg, set())), set()) == [("TAP", "VAULT")]
    assert model.leaks(cfg, model.reach_table(cfg, edges, model.guards(cfg, {"guard=on"})), {"guard=on"}) == []

    # Dominators: the nodes every path to a resource passes, after what the entry physically goes through.
    cfg = {**CFG, "entries": {"TAP": {"clearance": "public", "through": ["BOARD"]}, "UI": {"clearance": "member"}},
           "nodes": {**CFG["nodes"], "D": {}}}
    doms = model.dominators(cfg, {("TAP", "A"), ("A", "D"), ("A", "B"), ("D", "C"), ("B", "C")})
    assert doms["TAP"]["VAULT"] == ["BOARD", "A", "C"], "A is on every path to C; neither B nor D is"
    assert doms["TAP"]["DIET"] == ["BOARD", "A", "B"] and doms["UI"] == {}

    # Shapley: a capability's value is split equally among the candidates it still needs.
    phi, achieved, total = model.shapley(CFG, set())
    assert abs(phi["x"] - (8 + 6 / 2 + 9 / 3)) < 1e-9 and abs(phi["y"] - (6 / 2 + 9 / 3)) < 1e-9 and abs(phi["z"] - 3) < 1e-9, phi
    assert achieved == 0 and total == 23 and abs(sum(phi.values()) - 23) < 1e-9
    phi, achieved, _ = model.shapley(CFG, {"x"})
    assert achieved == 8 and "x" not in phi and abs(phi["y"] - (6 + 9 / 2)) < 1e-9, "a finished candidate leaves the ranking"

    # Turns: rates, the expectation, and gaps from the time stamps; nothing that was said is kept.
    log = Path(tempfile.mkdtemp()) / "talk.log"
    log.write_text("\n".join([
        "reply (10 s): an old line with no time or route",
        "2026-01-01T10:00:00 features: inbox=on state=web",
        "2026-01-01T10:00:20 reply (20 s, heard in 12 s) [general]: secret words",
        "2026-01-01T10:01:00 reply (30 s, heard in 10 s) [food]: more words",
        "2026-01-01T12:00:10 reply (10 s, heard in 8 s) [unheard]: sorry",
    ]))
    turns, features = model.read_turns(log)
    assert features == {"inbox": "on", "state": "web"} and len(turns) == 4 and all("words" not in json.dumps(t) for t in turns)
    now = model.datetime.fromisoformat("2026-01-01T12:01:00").timestamp()
    stats = model.turn_stats(turns, CFG, now)
    assert stats["n"] == 4 and stats["n_timed"] == 3 and abs(stats["E"] - (10 + 20 + 30 + 10) / 4) < 1e-9
    assert stats["gaps"] == [10.0, 7140.0] and abs(stats["heard_mean"] - 10) < 1e-9, stats["gaps"]
    case = model.speech_cases(stats, CFG)[0]
    assert abs(case["miss"] - 2 / 3) < 1e-9, "the first turn and the one after two hours find the model unloaded"
    assert abs(case["held"] - (10 + 600) / 7150) < 1e-9
    assert abs(case["E"] - (stats["E"] - (10 - 2) * (1 / 3))) < 1e-9

    # Speech: θ = a/κ, and with gaps the mean and how bursty they are.
    rule = model.speech_rule(stats, CFG)
    assert rule["theta"] is None and rule["examples"] == [(10, 4 / 10 * 3600, 12 / 10 * 3600)] and rule["n"] == 2
    assert abs(rule["m"] - 3575) < 1e-9 and rule["cv"] > 1.2, "a 10 s gap and a two-hour gap are bursty"
    rule = model.speech_rule(stats, {**CFG, "speech": {**CFG["speech"], "kappa_seconds_per_hour": 4}})
    assert rule["theta"] == (3600, 3 * 3600) and rule["warm_if_memoryless"] == (True, True), "mean gap 60 min < 60 min..180 min"

    # Sessions, the whole spread, ranges, and retries as a two-state chain inside each session.
    log.write_text("\n".join([
        "talk: listening", "reply (10 s) [general]: a", "reply (20 s) [general]: b", "reply (6 s) [unheard]: c",
        "reply (6 s) [unheard]: d", "reply (30 s) [general]: e",
        "talk: listening", "reply (10 s) [general]: f", "reply (6 s) [unheard]: g", "reply (20 s) [general]: h",
    ]))
    turns, _ = model.read_turns(log, "listening")
    assert [t["session"] for t in turns] == [1] * 5 + [2] * 3
    stats = model.turn_stats(turns, CFG, now)
    totals = [10, 20, 6, 6, 30, 10, 6, 20]
    mean = sum(totals) / 8
    assert abs(stats["sd"] - (sum((x - mean) ** 2 for x in totals) / 8) ** 0.5) < 1e-9, "the sd is of every turn, not of route means"
    assert 0 < stats["explained"] < 1 and stats["sessions"] == 2 and stats["E_range"][0] <= stats["E"] <= stats["E_range"][1]
    lo, hi = stats["p_range"]["unheard"]
    assert lo < 3 / 8 < hi
    c = stats["chain"]   # heard->x: g->g, g->u, g->u, u... (session 1: g g u u g; session 2: g u g)
    assert (c["runs"], c["from_heard"], c["from_retry"]) == (2, 3, 3) and abs(c["r"] - 2 / 3) < 1e-9 and abs(c["q"] - 1 / 3) < 1e-9, c
    assert abs(c["T"] - (18 + (2 / 3) / (2 / 3) * 6)) < 1e-9, "useful turns average 18 s, lost ones 6 s"

    # One route only (a fresh log): no range to draw, and nothing to fail on.
    log.write_text("reply (10 s) [general]: a\nreply (12 s) [general]: b")
    stats = model.turn_stats(model.read_turns(log)[0], CFG, now)
    assert stats["p_range"] == {"general": (1.0, 1.0)} and "r" not in stats["chain"]

    # A turn answered as the linked member is tagged route+member; it must be counted, not dropped.
    log.write_text("2026-01-01T10:00:00 reply (18 s, heard in 9 s) [general+member]: a\n"
                   "2026-01-01T10:01:00 reply (40 s, heard in 8 s) [food+member]: b")
    turns, _ = model.read_turns(log)
    assert [t["route"] for t in turns] == ["general+member", "food+member"] and turns[0]["heard"] == 9, turns

    # A turn that died is no reply line, so it is counted apart: time and error type only, inside the window.
    log.write_text("turn failed: OSError: an old line with no time\n"
                   "2026-01-01T09:00:00 turn failed: HTTPError: HTTP Error 503: http://10.0.0.9/secret\n"
                   "2026-01-02T09:00:00 turn failed: HTTPError: HTTP Error 503: Service Unavailable\n")
    since = model.datetime.fromisoformat("2026-01-02T00:00:00").timestamp()
    failed = model.read_failures(log, "turn failed", since)
    assert failed == [{"at": model.datetime.fromisoformat("2026-01-02T09:00:00").timestamp(), "error": "HTTPError"}], failed
    assert len(model.read_failures(log, "turn failed", 0)) == 2 and "secret" not in json.dumps(model.read_failures(log, "turn failed", 0))

    # Board: cycle, rate against half the service rate, stalls.
    polls = [{"at": 1000 * i, "ms": 400, "ok": True} for i in range(5)] + [{"at": 5000, "ms": 3500, "ok": False}]
    b = model.board_stats({"polls": polls}, CFG)
    assert abs(b["cycle"] - 1.0) < 1e-9 and b["stalls"] == 1 and b["budget"] == 1.5 and b["rate"] <= b["budget"]
    assert model.board_stats({"polls": []}, CFG) is None

    # Why the board is unreachable: not on its network at all, or on it but refused (nothing listens on 10.9.9.9:9).
    ifc = "en0: flags\n\tinet 192.168.50.20 netmask 0xffffff00 broadcast 192.168.50.255\nutun4:\n\tinet 100.1.2.3 --> 100.1.2.4 netmask 0xffffffff\n"
    assert "no address on the board's network" in model.board_reason("http://10.9.9.9", ifc)
    assert "name" in model.board_reason("http://board.local", ifc)
    assert "does not connect" in model.board_reason("http://192.168.50.250:9", ifc)

    # ${NAME:-default} and ~ in the config.
    expand = model.expander({"SET": "/x"})
    assert expand("${SET}/a") == "/x/a" and expand("${UNSET:-/d}/a") == "/d/a" and expand("~/a") == str(Path.home() / "a")
    print("model: all checks passed")


if __name__ == "__main__":
    main()
