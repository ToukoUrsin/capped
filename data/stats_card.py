#!/usr/bin/env python3
"""Numbers for the risk card, from the windows the stage-3 tests already built (labels = real Coinbase 1-min paths).
right_but_liquidated: liquidated before 5 pm ET although the 5 pm price ended on the trader's side of the entry.
calibration: realised-vol barrier odds (p_textbook) bucketed vs how often liquidation really happened."""
import gzip, json, os
H = os.path.join(os.path.dirname(os.path.abspath(__file__)), "derived")
ld = lambda f: json.load(gzip.open(os.path.join(H, f), "rt"))
kal = ld("windows.json.gz") + ld("windows_holdout.json.gz")      # Jun 1 - Dec 5 2026, days with a Kalshi 5 pm ET event
fresh = ld("windows_fresh.json.gz")                                 # Jan - May 2026
out = {"right_but_liquidated": {}, "calibration": {}}
def rbl(rows):
    liq = [r for r in rows if r["touched"]]
    right = [r for r in liq if r["ended_right"]]
    return {"windows": len(rows), "liquidated": len(liq), "liquidated_but_right_at_5pm": len(right)}
days = sorted({r["day"] for r in kal})
out["right_but_liquidated"]["period"] = f"{days[0]}..{days[-1]}"
out["right_but_liquidated"]["days"] = len(days)
out["right_but_liquidated"]["all"] = rbl(kal)
for L in (3, 5, 10, 20):
    out["right_but_liquidated"][f"L{L}"] = rbl([r for r in kal if r["L"] == L])
for a in ("SOL", "BTC", "ETH"):
    out["right_but_liquidated"][a] = rbl([r for r in kal if r["asset"] == a])
ex = sorted([r for r in kal if r["touched"] and r["ended_right"] and r["asset"] == "SOL"], key=lambda r: (r["day"], -r["h"]))
out["right_but_liquidated"]["sol_examples"] = [{k: r[k] for k in ("day", "event", "h", "L", "side", "S", "B", "S_T", "settle")} for r in ex]
allrows = [dict(r, src="jun-dec") for r in kal] + [dict(r, src="jan-may") for r in fresh]
edges = [0, 0.01, 0.05, 0.15, 0.35, 1.0001]
bk = []
for lo, hi in zip(edges, edges[1:]):
    g = [r for r in allrows if lo <= r["p_textbook"] < hi]
    if g: bk.append({"lo": lo, "hi": min(hi, 1), "n": len(g), "said": sum(r["p_textbook"] for r in g) / len(g), "happened": sum(r["touched"] for r in g) / len(g), "liquidations": sum(r["touched"] for r in g)})
out["calibration"] = {"period": "2026-01-02..2026-12-05", "n": len(allrows), "buckets": bk,
   "said_total": sum(r["p_textbook"] for r in allrows), "happened_total": sum(r["touched"] for r in allrows)}
print(json.dumps(out, indent=1))
json.dump(out, open(os.path.join(H, "card_stats.json"), "w"), indent=1)
