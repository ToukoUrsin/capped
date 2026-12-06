#!/usr/bin/env python3
"""Idea A validation: realised-vol fair odds vs the Kalshi mid price, scored on Kalshi's own settlements."""
import json, gzip, os, glob, math, random, datetime as dt, sys
sys.path.insert(0, os.path.dirname(__file__))
from evaluate import RAW, load, cb_index, spot_at, realised_vol, p_above, HORIZONS

def main():
    rows = []
    for series, prod in {"KXSOLD": "SOL-USD", "KXBTCD": "BTC-USD", "KXETHD": "ETH-USD"}.items():
        idx = cb_index(prod)
        for f in sorted(glob.glob(os.path.join(RAW, f"ev_{series}-*.json.gz"))):
            d = load(os.path.basename(f)); ev = d["event"]
            T = int(dt.datetime.fromisoformat(ev["strike_date"].replace("Z", "+00:00")).timestamp())
            byt = {m["ticker"]: m for m in d["markets"]}
            for h in HORIZONS:
                t = T - h * 3600; S = spot_at(idx, t); rv = realised_vol(idx, t)
                if not S or not rv: continue
                tau = h / 8760
                for tk, cs in zip(d["candles"].get("market_tickers") or [], d["candles"].get("market_candlesticks") or []):
                    m = byt.get(tk)
                    if not m or m.get("floor_strike") is None or m.get("cap_strike") is not None or m.get("result") not in ("yes", "no"):
                        continue
                    c = next((c for c in cs if c["end_period_ts"] == t), None)
                    if not c: continue
                    try:
                        b = float(c["yes_bid"]["close_dollars"]); a = float(c["yes_ask"]["close_dollars"])
                    except (KeyError, TypeError, ValueError):
                        continue
                    if a <= 0 or b <= 0 or a - b > 0.12 or a > 1: continue
                    K = float(m["floor_strike"])
                    rows.append({"asset": prod[:3], "event": ev["event_ticker"], "ticker": tk, "day": ev["strike_date"][:10], "h": h,
                                 "K": K, "S": S, "rv": rv, "bid": b, "ask": a, "mid": (a + b) / 2,
                                 "fair": p_above(S, K, S, rv, tau), "y": int(m["result"] == "yes")})
    os.makedirs(os.path.join(os.path.dirname(__file__), "derived"), exist_ok=True)
    json.dump(rows, gzip.open(os.path.join(os.path.dirname(__file__), "derived", "odds.json.gz"), "wt"))
    return rows

def brier(rs, k): return sum((r[k] - r["y"]) ** 2 for r in rs) / len(rs)
def boot(rs, a, b, n=1000, seed=7):
    days = sorted({r["day"] for r in rs}); by = {d: [r for r in rs if r["day"] == d] for d in days}
    rnd = random.Random(seed); ds = []
    for _ in range(n):
        s = [r for d in (rnd.choice(days) for _ in days) for r in by[d]]
        ds.append(brier(s, a) - brier(s, b))
    ds.sort(); return ds[int(.025 * n)], ds[int(.975 * n)]

if __name__ == "__main__":
    rows = main() if "report" not in sys.argv else json.load(gzip.open(os.path.join(os.path.dirname(__file__), "derived", "odds.json.gz"), "rt"))
    print("cases", len(rows), "events", len({r["event"] for r in rows}), "days", len({r["day"] for r in rows}))
    groups = [("all", rows)] + [(f"h={h}", [r for r in rows if r["h"] == h]) for h in HORIZONS] + [(a, [r for r in rows if r["asset"] == a]) for a in ("SOL", "BTC", "ETH")] \
        + [("mid<.15", [r for r in rows if r["mid"] < .15]), ("mid.15-.85", [r for r in rows if .15 <= r["mid"] <= .85]), ("mid>.85", [r for r in rows if r["mid"] > .85])]
    for name, g in groups:
        if g: print(f"{name:10s} n={len(g):6d} yes={sum(r['y'] for r in g)/len(g):.3f} fair={brier(g,'fair'):.4f} mid={brier(g,'mid'):.4f} meanmid={sum(r['mid'] for r in g)/len(g):.3f} meanfair={sum(r['fair'] for r in g)/len(g):.3f}")
    print("fair-mid CI", boot(rows, "fair", "mid"))
