#!/usr/bin/env python3
"""B''' confirmatory test: realised-vol liquidation odds vs trailing 30-day base rate, 5 pm ET daily windows, Jan-May 2026."""
import json, gzip, os, sys, random, datetime as dt
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import evaluate as E
HERE = os.path.dirname(os.path.abspath(__file__))
E.RAW = os.path.join(HERE, "raw_fresh")

def five_pm_et(d):
    edt = dt.date(2026, 3, 8) <= d < dt.date(2026, 11, 1)
    return int(dt.datetime(d.year, d.month, d.day, 21 if edt else 22, tzinfo=dt.timezone.utc).timestamp())

def windows():
    out = []
    for prod in ("SOL-USD", "BTC-USD", "ETH-USD"):
        idx = E.cb_index(prod)
        d = dt.date(2026, 1, 2)
        while d <= dt.date(2026, 5, 31):
            T = five_pm_et(d)
            for h in E.HORIZONS:
                t = T - h * 3600
                S = E.spot_at(idx, t); rv = E.realised_vol(idx, t)
                lo, hi, n = E.path_minmax(idx, t + 60, T + 60)
                if not S or rv is None or n < h * 50: continue
                tau = h / 8760
                for L in E.LEVS:
                    for side in ("long", "short"):
                        B = S * (1 - 1 / L + E.MM) if side == "long" else S * (1 + 1 / L - E.MM)
                        touched = lo <= B if side == "long" else hi >= B
                        out.append({"asset": prod[:3], "day": d.isoformat(), "h": h, "L": L, "side": side, "S": S, "B": B, "rv": rv,
                                    "p_textbook": E.p_touch(S, B, 0.0, rv, tau), "touched": int(touched)})
            d += dt.timedelta(days=1)
    return out

def with_base(rows):
    first = dt.date.fromisoformat(min(r["day"] for r in rows)); by = {}
    for r in rows: by.setdefault((r["asset"], r["L"], r["side"], r["h"]), []).append(r)
    out = []
    for rs in by.values():
        for r in rs:
            d = dt.date.fromisoformat(r["day"])
            if (d - first).days < 10: continue
            prev = [x for x in rs if 0 < (d - dt.date.fromisoformat(x["day"])).days <= 30]
            if prev: out.append({**r, "p_base": sum(x["touched"] for x in prev) / len(prev)})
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
    rs = with_base(windows())
    res = {"n": len(rs), "days": len({r["day"] for r in rs}), "rate": sum(r["touched"] for r in rs) / len(rs),
           "brier_method": brier(rs, "p_textbook"), "brier_base": brier(rs, "p_base"), "ci_method_minus_base": boot(rs, "p_textbook", "p_base")}
    for L in E.LEVS:
        g = [r for r in rs if r["L"] == L]; res[f"L{L}"] = {"n": len(g), "rate": sum(r["touched"] for r in g) / len(g), "brier_method": brier(g, "p_textbook"), "brier_base": brier(g, "p_base")}
    print(json.dumps(res, indent=1))
    json.dump(res, open(os.path.join(HERE, "derived", "fresh.json"), "w"), indent=1)
    json.dump(rs, gzip.open(os.path.join(HERE, "derived", "windows_fresh.json.gz"), "wt"))
