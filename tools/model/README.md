# Mosaico model panel

One screen that recomputes the model of the system from live readings: how long a turn takes, how the board
is being read, what leaks, what can reach what, and what to build next.

```
ln -sf "$PWD/tools/model/mosaico-model" ~/.local/bin/mosaico-model
panvim new mosaico-model --render 'mosaico-model > "$PANVIM_OUT"' --title 'Mosaico model' --interval 15 --size 90%x90% --commit
panvim popup mosaico-model
```

Nothing about the system is written in the program. It reads `model.json`: `$MOSAICO_MODEL`, else
`~/.config/mosaico/model.json`, else the one in this folder. Copy it there to keep your own values.

| In `model.json` | Means |
|---|---|
| `sources` | where the direct-talk log, the history file and the web app are (`${NAME:-default}` reads the environment) |
| `turns`, `speech`, `board` | the window, the smallest sample to trust, the line that starts a session, the route that means "not heard", the warm speech time, idle times to compare, the board's service rate |
| `assumed` | the config values the panel uses as if measured, listed under BLIND |
| `uncertainty` | the width of the ranges, how many draws make them, and the seed (so the panel does not flicker) |
| `levels`, `resources` | the order of sensitivity and each resource's level |
| `nodes` | each service: how to check it is up (`process`, `tcp`, `web`, `command`, `fact`), what it reads and writes, and `guard_if`: the fact under which it refuses anyone but the owner |
| `entries` | where a request comes in, the highest level its output may carry, and `through`: what it physically needs (a tap needs the board) |
| `edges` | who can call whom, with the facts that must hold (`talk.inbox=on`, `env.NAME`) |
| `candidates`, `capabilities` | what could be built, its cost, the fact that marks it done, and the value of what it enables |

| Section | Formula | Reads |
|---|---|---|
| TURNS | `E[L] = sum p_r * L_r`; sd of every turn (between + within routes); each `p_r` from a Dirichlet(1 + n) posterior; the range of `E[L]` from resampling whole sessions | the direct-talk log: time, duration, route and session of each turn, never the words |
| RETRY | `E[T] = E[L \| heard] + r / (1 - q) * L_unheard`, with `r = P(unheard \| heard before)` and `q = P(unheard \| unheard before)` inside a session | the same log |
| SPEECH | keep the model loaded while the hazard of the next turn `h(θ) > κ / a`; with no gap data, `θ = a / κ` (never worse than 2x the best: the ski-rental bound); the gaps' CV says memoryless (all or nothing) or bursty (a timeout pays); `t = warm + (cold - warm) * P_miss(idle)` per idle time | gaps between turns in the same log; `a` (seconds lost to a cold start) and `κ` (seconds of waiting an hour of held memory is worth) from `speech` |
| BOARD | `rate = 1 / cycle <= service rate / 2` | `GET /api/local/poller` |
| SAFETY | `V` = flows where a resource's level is above the entry's, over every configured edge whether or not it is up; a walk stops at a node whose `guard_if` fact holds; V again with every open candidate, and for each one in NEXT | the graph, the link state, direct talk's `features:` line |
| REACH | Boolean closure of the active edges; an entry is down when a node in its `through` list is | the probes |
| CHOKE | dominators: `Dom(v) = {v} ∪ ⋂ Dom(p)` over v's predecessors, the nodes every path to a resource passes | the configured edges |
| NEXT | Shapley value of each open candidate, per hour | `candidates`, `capabilities` |
| CHANGE | today against the last earlier day saved, numbers and facts gained, lost or newly down; rate and age are left out while every board read fails | the history file (one line a day) |
| ALERTS | what is wrong now: a leak, safety unknown, a candidate that would open a leak, a guard off, a node down, the web app or board not answering (with why: this Mac off the board's network, or on it but refused), reads over budget, turns that failed before answering (time and error type only) | everything above, `turns.failure_marker` |
| BLIND | what the panel cannot see: small samples, no turns under the current setup, no gaps, κ unset, entries whose turns are not logged, nodes with no probe, facts from a process that is not running, values that come from the config | everything above, `turns.logged_entries`, `assumed` |

`mosaico-model --check` prints only the alerts and exits 1 when there is one, for a scheduler or a hook.

`speech.kappa_seconds_per_hour` is left empty on purpose: it is a judgment, not a measurement. Until it is set the
panel shows θ for the example values.

Facts come from three places: the latest `features:` line direct talk logs when it starts (`talk.<key>=<value>`),
environment names that are set (`env.<NAME>`, the value is never read into the output), and the web app's
summary (`board.online`, `link.set`, `web.<feature>=on` from its `features`, and `team.signed_in` while the linked member is signed in). The values and costs are opinions: the panel recomputes from them but
nothing measures them.
