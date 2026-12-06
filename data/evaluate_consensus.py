#!/usr/bin/env python3
"""A'' validation: cross-venue consensus (mean of Kalshi mid and Polymarket price) vs the price on your own venue.
Labels: each venue's own settlement. Writes data/derived/consensus.json and data/derived/consensus_rows.json.gz."""
import json, gzip, os, glob, random
HERE = os.path.dirname(os.path.abspath(__file__)); PM = os.path.join(HERE, "pm")
HORIZONS = [50, 40, 30, 20, 10]  # minutes before noon ET

def load():
    cases = {c["pm_id"]: c for c in json.load(gzip.open(os.path.join(PM, "consensus_pm.json.gz"), "rt"))}
    ks = {}
    for f in glob.glob(os.path.join(PM, "consensus_kalshi_*.json.gz")):
        for r in json.load(gzip.open(f, "rt")):
            if r.get("k_found"): ks[r["pm_id"]] = r
    return cases, ks

def rows():
    cases, ks = load(); out = []
    for pid, k in ks.items():
        c = cases[pid]
        if k.get("k_result") not in ("yes", "no"): continue
        ky = int(k["k_result"] == "yes")
        cand = {x[0]: x for x in k["k_candles"]}
        for h in HORIZONS:
            t = c["T"] - h * 60
            x = cand.get(t)
            if not x or x[1] is None or x[2] is None: continue
            b, a = float(x[1]), float(x[2])
            if b <= 0 or a <= 0 or a > 1 or a - b > 0.12: continue
            pts = [p for p in c["pm_hist"] if t - 120 < p[0] <= t]
            if not pts: continue
            km, pp = (a + b) / 2, float(pts[-1][1])
            cons = (km + pp) / 2
            base = {"day": c["date"], "asset": c["asset"], "K": c["K"], "h": h, "pm_id": pid, "k_ticker": k["k_ticker"], "k_mid": km, "pm_p": pp, "cons": cons}
            out.append({**base, "venue": "kalshi", "own": km, "y": ky})
            out.append({**base, "venue": "polymarket", "own": pp, "y": c["pm_y"]})
    return out

def brier(rs, k): return sum((r[k] - r["y"]) ** 2 for r in rs) / len(rs)
def boot(rs, a, b, n=2000, seed=7):
    days = sorted({r["day"] for r in rs}); by = {d: [r for r in rs if r["day"] == d] for d in days}
    rnd = random.Random(seed); ds = []
    for _ in range(n):
        s = [r for d in (rnd.choice(days) for _ in days) for r in by[d]]
        ds.append(brier(s, a) - brier(s, b))
    ds.sort(); return ds[int(.025 * n)], ds[int(.975 * n)]

if __name__ == "__main__":
    rs = rows()
    pairs = len(rs) // 2
    print("scored rows", len(rs), "pairs", pairs, "markets", len({r["pm_id"] for r in rs}), "days", len({r["day"] for r in rs}))
    groups = [("all", rs)] + [(v, [r for r in rs if r["venue"] == v]) for v in ("kalshi", "polymarket")] + [(f"h={h}", [r for r in rs if r["h"] == h]) for h in HORIZONS] + [(a, [r for r in rs if r["asset"] == a]) for a in ("BTC", "ETH")]
    res = {}
    for name, g in groups:
        if not g: continue
        res[name] = {"n": len(g), "brier_cons": brier(g, "cons"), "brier_own": brier(g, "own")}
        print(f"{name:10s} n={len(g):6d} cons={brier(g,'cons'):.5f} own={brier(g,'own'):.5f}")
    ci = boot(rs, "cons", "own"); print("PRIMARY cons-own CI", ci)
    for v in ("kalshi", "polymarket"):
        g = [r for r in rs if r["venue"] == v]; res[v]["ci"] = boot(g, "cons", "own"); print(v, "CI", res[v]["ci"])
    gap = [abs(r["k_mid"] - r["pm_p"]) for r in rs if r["venue"] == "kalshi"]
    gap.sort(); print("venue gap median", gap[len(gap)//2], "p90", gap[int(.9*len(gap))])
    res["primary_ci95"] = ci
    os.makedirs(os.path.join(HERE, "derived"), exist_ok=True)
    json.dump(res, open(os.path.join(HERE, "derived", "consensus.json"), "w"), indent=1)
    json.dump(rs, gzip.open(os.path.join(HERE, "derived", "consensus_rows.json.gz"), "wt"))
