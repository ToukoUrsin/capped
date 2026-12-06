#!/usr/bin/env python3
"""B'' validation: realised-vol liquidation odds vs the trailing 30-day base rate (same asset, leverage, side, horizon)."""
import json, gzip, os, sys, random, datetime as dt
HERE = os.path.dirname(os.path.abspath(__file__))

def run(name):
    rows = json.load(gzip.open(os.path.join(HERE, "derived", name), "rt"))
    days = sorted({r["day"] for r in rows})
    first = dt.date.fromisoformat(days[0])
    by = {}
    for r in rows: by.setdefault((r["asset"], r["L"], r["side"], r["h"]), []).append(r)
    out = []
    for key, rs in by.items():
        for r in rs:
            d = dt.date.fromisoformat(r["day"])
            if (d - first).days < 10: continue
            prev = [x for x in rs if 0 < (d - dt.date.fromisoformat(x["day"])).days <= 30]
            if not prev: continue
            out.append({**r, "p_base": sum(x["touched"] for x in prev) / len(prev)})
    return out

def brier(rs, k): return sum((r[k] - r["touched"]) ** 2 for r in rs) / len(rs)
def boot(rs, a, b, n=2000, seed=7):
    days = sorted({r["day"] for r in rs}); by = {d: [r for r in rs if r["day"] == d] for d in days}
    rnd = random.Random(seed); ds = []
    for _ in range(n):
        s = [r for d in (rnd.choice(days) for _ in days) for r in by[d]]
        ds.append(brier(s, a) - brier(s, b))
    ds.sort(); return ds[int(.025 * n)], ds[int(.975 * n)]

if __name__ == "__main__":
    res = {}
    for label, name in [("test_jun_sep", "windows_holdout.json.gz"), ("oct_dec", "windows.json.gz")]:
        rs = run(name)
        r = {"n": len(rs), "days": len({x["day"] for x in rs}), "rate": sum(x["touched"] for x in rs) / len(rs),
             "brier_method": brier(rs, "p_textbook"), "brier_base": brier(rs, "p_base"), "brier_market": brier(rs, "p_ours_nodrift"),
             "ci_method_minus_base": boot(rs, "p_textbook", "p_base"), "ci_method_minus_market": boot(rs, "p_textbook", "p_ours_nodrift")}
        res[label] = r; print(label, json.dumps(r))
    json.dump(res, open(os.path.join(HERE, "derived", "baserate.json"), "w"), indent=1)
