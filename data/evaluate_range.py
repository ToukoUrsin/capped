#!/usr/bin/env python3
"""Risk-card test: 95% worst move against you before 5 pm ET. Volatility method vs 30-day historical simulation.
Usage: python3 evaluate_range.py raw_2024 2024"""
import json, gzip, os, sys, math, random, bisect, datetime as dt
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import evaluate as E
HERE = os.path.dirname(os.path.abspath(__file__))
RAWDIR, YEAR = (sys.argv[1], int(sys.argv[2])) if len(sys.argv) > 2 else ("raw_2024", 2024)
E.RAW = os.path.join(HERE, RAWDIR)
DST = {2024: (dt.date(2024, 3, 10), dt.date(2024, 11, 3)), 2025: (dt.date(2025, 3, 9), dt.date(2025, 11, 2)), 2026: (dt.date(2026, 3, 8), dt.date(2026, 11, 1))}
Z025, Q = -1.959963984540054, 0.05

def five_pm_et(d):
    a, b = DST[d.year]
    return int(dt.datetime(d.year, d.month, d.day, 21 if a <= d < b else 22, tzinfo=dt.timezone.utc).timestamp())

def excursion(idx, t0, h):
    S = E.spot_at(idx, t0)
    lo, hi, n = E.path_minmax(idx, t0 + 60, t0 + h * 3600 + 60)
    if not S or n < h * 50: return None
    return S, lo / S - 1, hi / S - 1

def pinball(y, q, tau):
    return (tau - (y < q)) * (y - q)

def rows():
    out = []
    for prod in ("SOL-USD", "BTC-USD", "ETH-USD"):
        idx = E.cb_index(prod)
        hist = {h: {} for h in E.HORIZONS}  # h -> start hour -> (down, up)
        def ex_at(h, t0):
            k = hist[h]
            if t0 not in k:
                e = excursion(idx, t0, h); k[t0] = None if e is None else (e[1], e[2])
            return k[t0]
        d, end = dt.date(YEAR, 1, 31), dt.date(YEAR, 12, 31)
        while d <= end:
            T = five_pm_et(d)
            for h in E.HORIZONS:
                t = T - h * 3600
                e = excursion(idx, t, h); rv = E.realised_vol(idx, t)
                if e is None or rv is None: continue
                S, down, up = e
                # history: same-horizon windows starting every hour, fully finished before t, previous 30 days
                past = [ex_at(h, t0) for t0 in range(t - 30 * 86400, t - h * 3600 + 1, 3600)]
                past = [p for p in past if p]
                if len(past) < 300: continue
                downs = sorted(p[0] for p in past); ups = sorted(p[1] for p in past)
                hs_down = downs[int(Q * len(downs))]; hs_up = ups[int((1 - Q) * len(ups)) - 1]
                st = rv * math.sqrt(h / 8760)
                m_down = math.exp(Z025 * st) - 1; m_up = math.exp(-Z025 * st) - 1
                out.append({"asset": prod[:3], "day": d.isoformat(), "h": h, "side": "long", "y": down, "method": m_down, "base": hs_down,
                            "loss_method": pinball(down, m_down, Q), "loss_base": pinball(down, hs_down, Q)})
                out.append({"asset": prod[:3], "day": d.isoformat(), "h": h, "side": "short", "y": up, "method": m_up, "base": hs_up,
                            "loss_method": pinball(up, m_up, 1 - Q), "loss_base": pinball(up, hs_up, 1 - Q)})
            d += dt.timedelta(days=1)
    return out

def boot(rs, n=2000, seed=7):
    days = sorted({r["day"] for r in rs}); by = {d: [r for r in rs if r["day"] == d] for d in days}
    rnd = random.Random(seed); ds = []
    for _ in range(n):
        s = [r for d in (rnd.choice(days) for _ in days) for r in by[d]]
        ds.append(sum(r["loss_method"] - r["loss_base"] for r in s) / len(s))
    ds.sort(); return ds[int(.025 * n)], ds[int(.975 * n)]

def breach(rs, k):  # share of windows where the move went beyond the stated 95% worst case
    return sum((r["y"] < r[k]) if r["side"] == "long" else (r["y"] > r[k]) for r in rs) / len(rs)

if __name__ == "__main__":
    rs = rows()
    lm = sum(r["loss_method"] for r in rs) / len(rs); lb = sum(r["loss_base"] for r in rs) / len(rs)
    res = {"period": str(YEAR), "n": len(rs), "days": len({r["day"] for r in rs}), "pinball_method": lm, "pinball_base": lb,
           "improvement": 1 - lm / lb, "ci_method_minus_base": boot(rs), "breach_method": breach(rs, "method"), "breach_base": breach(rs, "base"),
           "by_h": {h: {"method": sum(r["loss_method"] for r in rs if r["h"] == h) / max(1, sum(1 for r in rs if r["h"] == h)),
                        "base": sum(r["loss_base"] for r in rs if r["h"] == h) / max(1, sum(1 for r in rs if r["h"] == h)),
                        "breach_method": breach([r for r in rs if r["h"] == h], "method"), "breach_base": breach([r for r in rs if r["h"] == h], "base")} for h in E.HORIZONS},
           "by_asset": {a: {"method": sum(r["loss_method"] for r in rs if r["asset"] == a) / sum(1 for r in rs if r["asset"] == a),
                            "base": sum(r["loss_base"] for r in rs if r["asset"] == a) / sum(1 for r in rs if r["asset"] == a)} for a in ("SOL", "BTC", "ETH")}}
    print(json.dumps(res, indent=1))
    json.dump(res, open(os.path.join(HERE, "derived", f"range_{YEAR}.json"), "w"), indent=1)
    json.dump(rs, gzip.open(os.path.join(HERE, "derived", f"range_rows_{YEAR}.json.gz"), "wt"))
