#!/usr/bin/env python3
"""Safe-leverage test: volatility-scaled leverage vs fixed 10x at the same mean leverage. Liquidation rate before 5 pm ET.
Usage: python3 evaluate_leverage.py raw_2025 2025"""
import json, gzip, os, sys, random, datetime as dt
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import evaluate as E
HERE = os.path.dirname(os.path.abspath(__file__))
RAWDIR, YEAR = (sys.argv[1], int(sys.argv[2])) if len(sys.argv) > 2 else ("raw_2025", 2025)
E.RAW = os.path.join(HERE, RAWDIR)
DST = {2025: (dt.date(2025, 3, 9), dt.date(2025, 11, 2)), 2026: (dt.date(2026, 3, 8), dt.date(2026, 11, 1))}
FIXED, LMIN, LMAX = 10, 1, 50

def five_pm_et(d):
    a, b = DST[d.year]
    return int(dt.datetime(d.year, d.month, d.day, 21 if a <= d < b else 22, tzinfo=dt.timezone.utc).timestamp())

def windows():
    out = []
    for prod in ("SOL-USD", "BTC-USD", "ETH-USD"):
        idx = E.cb_index(prod)
        d, end = dt.date(YEAR, 1, 2), dt.date(YEAR, 12, 31)
        while d <= end:
            T = five_pm_et(d)
            for h in E.HORIZONS:
                t = T - h * 3600
                S = E.spot_at(idx, t); rv = E.realised_vol(idx, t)
                lo, hi, n = E.path_minmax(idx, t + 60, T + 60)
                if not S or rv is None or n < h * 50: continue
                out.append({"asset": prod[:3], "day": d.isoformat(), "h": h, "S": S, "rv": rv, "lo": lo, "hi": hi})
            d += dt.timedelta(days=1)
    return out

def liq(w, L, side):
    if side == "long": return int(w["lo"] <= w["S"] * (1 - 1 / L + E.MM))
    return int(w["hi"] >= w["S"] * (1 + 1 / L - E.MM))

def scale(ws):
    for a in {w["asset"] for w in ws}:
        g = [w for w in ws if w["asset"] == a]
        lo, hi = 1e-6, 1e3  # bisection on c so the mean clipped leverage is exactly FIXED
        for _ in range(100):
            c = (lo + hi) / 2
            m = sum(min(LMAX, max(LMIN, c / w["rv"])) for w in g) / len(g)
            lo, hi = (c, hi) if m < FIXED else (lo, c)
        for w in g: w["c"] = c; w["L_safe"] = min(LMAX, max(LMIN, c / w["rv"]))
    rows = []
    for w in ws:
        for side in ("long", "short"):
            rows.append({"day": w["day"], "asset": w["asset"], "h": w["h"], "side": side, "L_safe": w["L_safe"],
                         "liq_fixed": liq(w, FIXED, side), "liq_safe": liq(w, w["L_safe"], side)})
    return rows

def boot(rows, n=2000, seed=7):
    days = sorted({r["day"] for r in rows}); by = {d: [r for r in rows if r["day"] == d] for d in days}
    rnd = random.Random(seed); ds = []
    for _ in range(n):
        s = [r for d in (rnd.choice(days) for _ in days) for r in by[d]]
        ds.append((sum(r["liq_safe"] for r in s) - sum(r["liq_fixed"] for r in s)) / len(s))
    ds.sort(); return ds[int(.025 * n)], ds[int(.975 * n)]

if __name__ == "__main__":
    rows = scale(windows())
    f = sum(r["liq_fixed"] for r in rows) / len(rows); s = sum(r["liq_safe"] for r in rows) / len(rows)
    res = {"period": str(YEAR), "n": len(rows), "days": len({r["day"] for r in rows}), "mean_L_safe": sum(r["L_safe"] for r in rows) / len(rows),
           "liq_rate_fixed10": f, "liq_rate_safe": s, "ci_safe_minus_fixed": boot(rows),
           "by_asset": {a: {"fixed": sum(r["liq_fixed"] for r in rows if r["asset"] == a) / sum(1 for r in rows if r["asset"] == a),
                            "safe": sum(r["liq_safe"] for r in rows if r["asset"] == a) / sum(1 for r in rows if r["asset"] == a)} for a in ("SOL", "BTC", "ETH")},
           "by_h": {h: {"fixed": sum(r["liq_fixed"] for r in rows if r["h"] == h) / max(1, sum(1 for r in rows if r["h"] == h)),
                        "safe": sum(r["liq_safe"] for r in rows if r["h"] == h) / max(1, sum(1 for r in rows if r["h"] == h))} for h in E.HORIZONS}}
    print(json.dumps(res, indent=1))
    json.dump(res, open(os.path.join(HERE, "derived", f"leverage_{YEAR}.json"), "w"), indent=1)
