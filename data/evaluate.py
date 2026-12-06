#!/usr/bin/env python3
"""Measure every number the app shows. Reads data/raw (see fetch.py), writes numbers.json.

Question: before you open a leveraged perp, how likely are you to be liquidated before a set time?
Method (the app): read the live Kalshi price ladder for that asset and expiry, fit the market's
implied forward F and volatility s, and compute the chance the price TOUCHES your liquidation
price before expiry (barrier formula, not the endpoint).
Baselines a judge would try:
  b1 'textbook': same barrier formula with trailing 24 h realised volatility from 1-minute prices.
  b2 'endpoint': the ladder's chance the price ENDS beyond the liquidation price (what you get by
      looking up the Kalshi market at your liquidation price).
Label (not made by us): did the real 1-minute Coinbase price path touch the liquidation price
between entry and expiry.
"""
import json, gzip, os, glob, math, random, statistics, datetime as dt

RAW = os.path.join(os.path.dirname(os.path.abspath(__file__)), os.environ.get("RAW", "raw"))
OUTNAME = "windows_holdout.json.gz" if os.environ.get("RAW") == "raw_holdout" else "windows.json.gz"
HORIZONS = [24, 12, 6, 3, 1]
LEVS = [3, 5, 10, 20]
MM = 0.005  # maintenance margin as a share of notional (assumption, stated in README)

def N(x):
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))

def load(name):
    return json.load(gzip.open(os.path.join(RAW, name), "rt"))

def cb_index(product):
    rows = load(f"cb_{product}.json.gz")
    return {r[0]: r for r in rows}  # t -> [t, low, high, open, close, vol]

def spot_at(idx, t):
    for k in range(0, 10):
        r = idx.get(t - 60 * k)
        if r:
            return r[4]
    return None

def path_minmax(idx, t0, t1):
    lo, hi, n = math.inf, -math.inf, 0
    for t in range(t0, t1, 60):
        r = idx.get(t)
        if r:
            lo, hi, n = min(lo, r[1]), max(hi, r[2]), n + 1
    return lo, hi, n

def realised_vol(idx, t, hours=24):
    xs, prev = [], None
    for tt in range(t - hours * 3600, t, 60):
        r = idx.get(tt)
        if r:
            if prev:
                xs.append(math.log(r[4] / prev))
            prev = r[4]
    if len(xs) < 200:
        return None
    return statistics.pstdev(xs) * math.sqrt(525600)

def p_above(S, K, F, s, tau):
    if s <= 0 or tau <= 0:
        return 1.0 if F > K else 0.0
    return N((math.log(F / K) - 0.5 * s * s * tau) / (s * math.sqrt(tau)))

def fit_ladder(S, ladder, tau, s0=0.6):
    """ladder: [(K, mid)]; least squares over forward F and volatility s (scipy)."""
    import numpy as np
    from scipy.optimize import least_squares
    from scipy.special import ndtr
    K = np.array([k for k, _ in ladder]); M = np.array([m for _, m in ladder])
    def res(x):
        F, s = S * math.exp(x[0]), math.exp(x[1])
        return ndtr((np.log(F / K) - 0.5 * s * s * tau) / (s * math.sqrt(tau))) - M
    best = None
    for s_init in (0.3, 0.6, 1.0, 1.6):
        r = least_squares(res, [0.0, math.log(s_init)], bounds=([-0.2, math.log(0.03)], [0.2, math.log(6.0)]))
        if best is None or r.cost < best.cost:
            best = r
    F, s = S * math.exp(best.x[0]), math.exp(best.x[1])
    return F, s, math.sqrt(2 * best.cost / len(ladder))

def p_touch(S, B, mu, s, tau):
    """Chance a GBM with drift mu, vol s starting at S touches level B within tau (years)."""
    if s <= 0 or tau <= 0:
        return 0.0
    nu = mu - 0.5 * s * s
    x = math.log(B / S)
    st = s * math.sqrt(tau)
    if B < S:   # down barrier
        p = N((x - nu * tau) / st) + math.exp(2 * nu * x / (s * s)) * N((x + nu * tau) / st)
    else:       # up barrier
        p = N((-x + nu * tau) / st) + math.exp(2 * nu * x / (s * s)) * N((-x - nu * tau) / st)
    return min(1.0, max(0.0, p))

def candle_at(candles, ticker_idx, t):
    return None

def main():
    out_rows = []
    assets = {"KXSOLD": "SOL-USD", "KXBTCD": "BTC-USD", "KXETHD": "ETH-USD"}
    for series, prod in assets.items():
        try:
            idx = cb_index(prod)
        except FileNotFoundError:
            print("missing", prod); continue
        for f in sorted(glob.glob(os.path.join(RAW, f"ev_{series}-*.json.gz"))):
            d = load(os.path.basename(f))
            ev = d["event"]
            T = int(dt.datetime.fromisoformat(ev["strike_date"].replace("Z", "+00:00")).timestamp())
            tickers = d["candles"].get("market_tickers") or []
            mcs = d["candles"].get("market_candlesticks") or []
            byticker = {m["ticker"]: m for m in d["markets"]}
            S_T = spot_at(idx, T)
            settle = None
            for m in d["markets"]:
                if m.get("expiration_value"):
                    settle = float(m["expiration_value"]); break
            for h in HORIZONS:
                t = T - h * 3600
                S = spot_at(idx, t)
                if not S or not S_T:
                    continue
                ladder = []
                for tk, cs in zip(tickers, mcs):
                    m = byticker.get(tk)
                    if not m or m.get("floor_strike") is None or m.get("cap_strike") is not None:
                        continue
                    c = next((c for c in cs if c["end_period_ts"] == t), None)
                    if not c:
                        continue
                    try:
                        b = float(c["yes_bid"]["close_dollars"]); a = float(c["yes_ask"]["close_dollars"])
                    except (KeyError, TypeError):
                        continue
                    if a - b > 0.12 or a <= 0 or b >= 1:
                        continue
                    mid = (a + b) / 2
                    if 0.03 <= mid <= 0.97:
                        ladder.append((float(m["floor_strike"]), mid, a, tk))
                if len(ladder) < 4:
                    continue
                tau = h / 8760
                F, s, rmse = fit_ladder(S, [(k, m) for k, m, _, _ in ladder], tau)
                mu = math.log(F / S) / tau
                rv = realised_vol(idx, t)
                lo, hi, n = path_minmax(idx, t + 60, T + 60)
                if n < h * 50 or rv is None:
                    continue
                for L in LEVS:
                    for side in ("long", "short"):
                        if side == "long":
                            B = S * (1 - 1 / L + MM); touched = lo <= B; ended_right = S_T > S
                            p_end = 1 - p_above(S, B, F, s, tau)
                        else:
                            B = S * (1 + 1 / L - MM); touched = hi >= B; ended_right = S_T < S
                            p_end = p_above(S, B, F, s, tau)
                        out_rows.append({
                            "asset": prod.split("-")[0], "event": ev["event_ticker"], "day": ev["strike_date"][:10],
                            "h": h, "L": L, "side": side, "S": S, "B": B, "S_T": S_T, "settle": settle,
                            "iv": s, "rv": rv, "F": F, "fit_rmse": rmse, "n_strikes": len(ladder),
                            "p_ours": p_touch(S, B, mu, s, tau),
                            "p_ours_nodrift": p_touch(S, B, 0.0, s, tau),
                            "p_textbook": p_touch(S, B, 0.0, rv, tau),
                            "p_endpoint": p_end,
                            "touched": int(touched), "ended_right": int(ended_right),
                        })
    os.makedirs(os.path.join(os.path.dirname(__file__), "derived"), exist_ok=True)
    with gzip.open(os.path.join(os.path.dirname(__file__), "derived", OUTNAME), "wt") as fh:
        json.dump(out_rows, fh)
    print(len(out_rows), "rows")

def brier(rows, key):
    return sum((r[key] - r["touched"]) ** 2 for r in rows) / len(rows)

def boot_diff(rows, a, b, n=2000, seed=7):
    days = sorted({r["day"] for r in rows})
    by = {d: [r for r in rows if r["day"] == d] for d in days}
    rnd = random.Random(seed)
    diffs = []
    for _ in range(n):
        sample = [r for d in (rnd.choice(days) for _ in days) for r in by[d]]
        diffs.append(brier(sample, a) - brier(sample, b))
    diffs.sort()
    return diffs[int(0.025 * n)], diffs[int(0.975 * n)]

def report():
    rows = json.load(gzip.open(os.path.join(os.path.dirname(__file__), "derived", OUTNAME), "rt"))
    print("windows", len(rows), "days", len({r['day'] for r in rows}), "events", len({r['event'] for r in rows}))
    for name, sel in [("all", rows)] + [(f"h={h}", [r for r in rows if r['h']==h]) for h in HORIZONS] + [(f"L={L}", [r for r in rows if r['L']==L]) for L in LEVS] + [(a, [r for r in rows if r['asset']==a]) for a in sorted({r['asset'] for r in rows})]:
        if not sel: continue
        b = {k: brier(sel, k) for k in ("p_ours", "p_ours_nodrift", "p_textbook", "p_endpoint")}
        base = sum(r['touched'] for r in sel)/len(sel)
        print(f"{name:8s} n={len(sel):5d} rate={base:.3f} ours={b['p_ours']:.4f} nod={b['p_ours_nodrift']:.4f} text={b['p_textbook']:.4f} end={b['p_endpoint']:.4f} meanp ours={sum(r['p_ours'] for r in sel)/len(sel):.3f} text={sum(r['p_textbook'] for r in sel)/len(sel):.3f}")
    lo, hi = boot_diff(rows, "p_ours", "p_textbook", n=500)
    print("ours-textbook brier CI", lo, hi)
    lo, hi = boot_diff(rows, "p_ours_nodrift", "p_textbook", n=500)
    print("nodrift-textbook brier CI", lo, hi)
    lo, hi = boot_diff(rows, "p_textbook", "p_ours_nodrift", n=2000)
    print("PRIMARY textbook-nodrift brier CI (2000 day-block resamples)", lo, hi)
    lo, hi = boot_diff(rows, "p_ours", "p_endpoint", n=500)
    print("ours-endpoint brier CI", lo, hi)

if __name__ == "__main__":
    import sys
    if "report" not in sys.argv:
        main()
    report()
