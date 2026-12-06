#!/usr/bin/env python3
"""Round-1 judges: the card's odds (realised-vol barrier, p_textbook) are too low under 5%.
Fix tested here, fixed before looking at the test period: Platt scaling on logit(p_textbook),
fit ONLY on Jan-May 2026 (windows_fresh), tested on Jun 1 - Dec 5 2026 (windows_holdout + windows), i.e. fit on the past, test on the future.
Compared with: the raw card odds, and the trailing 30-day base rate (same asset, leverage, side, horizon).
Writes data/derived/recal.json."""
import gzip, json, math, os, random, datetime as dt
H = os.path.join(os.path.dirname(os.path.abspath(__file__)), "derived")
ld = lambda f: json.load(gzip.open(os.path.join(H, f), "rt"))
EPS = 1e-5
def lg(p): p = min(max(p, EPS), 1 - EPS); return math.log(p / (1 - p))
def sig(x): return 1 / (1 + math.exp(-x))
def fit(rows, iters=100):
    a, b = 0.0, 1.0
    for _ in range(iters):
        ga = gb = haa = hab = hbb = 0.0
        for r in rows:
            x = lg(r["p_textbook"]); p = sig(a + b * x); e = p - r["touched"]; w = p * (1 - p) + 1e-12
            ga += e; gb += e * x; haa += w; hab += w * x; hbb += w * x * x
        det = haa * hbb - hab * hab; da = (hbb * ga - hab * gb) / det; db = (haa * gb - hab * ga) / det
        a -= da; b -= db
        if abs(da) + abs(db) < 1e-10: break
    return a, b
def base_rate(rows, hist):
    """trailing 30-day base rate for each row, from hist (rows of any period), same key; None if no history."""
    by = {}
    for r in hist: by.setdefault((r["asset"], r["L"], r["side"], r["h"]), []).append(r)
    for r in rows:
        d = dt.date.fromisoformat(r["day"])
        prev = [x for x in by.get((r["asset"], r["L"], r["side"], r["h"]), []) if 0 < (d - dt.date.fromisoformat(x["day"])).days <= 30]
        r["p_base"] = sum(x["touched"] for x in prev) / len(prev) if prev else None
def brier(rs, k): return sum((r[k] - r["touched"]) ** 2 for r in rs) / len(rs)
def boot(rs, a, b, n=2000, seed=7):
    days = sorted({r["day"] for r in rs}); by = {d: [r for r in rs if r["day"] == d] for d in days}
    rnd = random.Random(seed); ds = []
    for _ in range(n):
        s = [r for d in (rnd.choice(days) for _ in days) for r in by[d]]
        ds.append(brier(s, a) - brier(s, b))
    ds.sort(); return [ds[int(.025 * n)], ds[int(.975 * n)]]
def buckets(rs, k):
    edges = [0, 0.01, 0.05, 0.15, 0.35, 1.0001]; out = []
    for lo, hi in zip(edges, edges[1:]):
        g = [r for r in rs if lo <= r[k] < hi]
        if g: out.append({"lo": lo, "hi": min(hi, 1), "n": len(g), "said": sum(r[k] for r in g) / len(g), "happened": sum(r["touched"] for r in g) / len(g)})
    return out
if __name__ == "__main__":
    train = ld("windows_fresh.json.gz"); test = ld("windows_holdout.json.gz") + ld("windows.json.gz")
    a, b = fit(train)
    for r in train + test: r["p_cal"] = sig(a + b * lg(r["p_textbook"]))
    base_rate(test, train + test)
    tb = [r for r in test if r["p_base"] is not None]
    res = {"method": "Platt scaling on logit(realised-vol barrier odds), fit on Jan-May 2026 only", "a": a, "b": b,
           "train": {"period": f"{min(r['day'] for r in train)}..{max(r['day'] for r in train)}", "n": len(train)},
           "test": {"period": f"{min(r['day'] for r in test)}..{max(r['day'] for r in test)}", "n": len(test), "days": len({r['day'] for r in test}),
                    "said_raw": sum(r["p_textbook"] for r in test), "said_cal": sum(r["p_cal"] for r in test), "happened": sum(r["touched"] for r in test),
                    "brier_raw": brier(test, "p_textbook"), "brier_cal": brier(test, "p_cal"), "ci_cal_minus_raw": boot(test, "p_cal", "p_textbook"),
                    "n_with_base": len(tb), "brier_base": brier(tb, "p_base"), "brier_cal_on_base_rows": brier(tb, "p_cal"), "brier_raw_on_base_rows": brier(tb, "p_textbook"),
                    "ci_cal_minus_base": boot(tb, "p_cal", "p_base"), "ci_raw_minus_base": boot(tb, "p_textbook", "p_base"),
                    "buckets_raw": buckets(test, "p_textbook"), "buckets_cal": buckets(test, "p_cal")}}
    for L in (3, 5, 10, 20):
        g = [r for r in tb if r["L"] == L]
        if g: res["test"][f"L{L}"] = {"n": len(g), "brier_cal": brier(g, "p_cal"), "brier_base": brier(g, "p_base"), "brier_raw": brier(g, "p_textbook")}
    print(json.dumps(res, indent=1))
    json.dump(res, open(os.path.join(H, "recal.json"), "w"), indent=1)
