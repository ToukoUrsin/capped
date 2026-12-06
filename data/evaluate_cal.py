#!/usr/bin/env python3
"""Idea A' validation: Platt-calibrated Kalshi price vs the raw Kalshi mid.
Fit on data/raw (2026-09-28..12-05), test on data/raw_holdout (2026-06-01..09-27, pre-registered, unseen when the method was fixed).
Labels: Kalshi settlement results. Writes data/derived/calibration.json."""
import json, gzip, os, glob, math, random, sys, datetime as dt
HERE = os.path.dirname(os.path.abspath(__file__))
HORIZONS = [24, 12, 6, 3, 1]
EPS = 0.005

def lg(p): p = min(max(p, EPS), 1 - EPS); return math.log(p / (1 - p))
def sig(x): return 1 / (1 + math.exp(-x))

def cases(rawdir):
    rows = []
    for f in sorted(glob.glob(os.path.join(HERE, rawdir, "ev_*.json.gz"))):
        d = json.load(gzip.open(f, "rt")); ev = d["event"]
        T = int(dt.datetime.fromisoformat(ev["strike_date"].replace("Z", "+00:00")).timestamp())
        byt = {m["ticker"]: m for m in d["markets"]}
        for tk, cs in zip(d["candles"].get("market_tickers") or [], d["candles"].get("market_candlesticks") or []):
            m = byt.get(tk)
            if not m or m.get("floor_strike") is None or m.get("cap_strike") is not None or m.get("result") not in ("yes", "no"):
                continue
            for h in HORIZONS:
                c = next((c for c in cs if c["end_period_ts"] == T - h * 3600), None)
                if not c: continue
                try:
                    b = float(c["yes_bid"]["close_dollars"]); a = float(c["yes_ask"]["close_dollars"])
                except (KeyError, TypeError, ValueError):
                    continue
                if a <= 0 or b <= 0 or a - b > 0.12 or a > 1: continue
                rows.append({"series": ev["series_ticker"], "event": ev["event_ticker"], "ticker": tk, "day": ev["strike_date"][:10],
                             "h": h, "bid": b, "ask": a, "mid": (a + b) / 2, "y": int(m["result"] == "yes")})
    return rows

def fit_platt(rows, iters=200):
    a, b = 0.0, 1.0
    for _ in range(iters):  # Newton on log-loss
        ga = gb = haa = hab = hbb = 0.0
        for r in rows:
            x = lg(r["mid"]); p = sig(a + b * x); e = p - r["y"]; w = p * (1 - p)
            ga += e; gb += e * x; haa += w; hab += w * x; hbb += w * x * x
        det = haa * hbb - hab * hab
        da = (hbb * ga - hab * gb) / det; db = (haa * gb - hab * ga) / det
        a -= da; b -= db
        if abs(da) + abs(db) < 1e-10: break
    return a, b

def brier(rs, k): return sum((r[k] - r["y"]) ** 2 for r in rs) / len(rs)
def logloss(rs, k): return -sum(math.log(min(max(r[k], 1e-6), 1 - 1e-6)) if r["y"] else math.log(1 - min(max(r[k], 1e-6), 1 - 1e-6)) for r in rs) / len(rs)
def boot(rs, a, b, f=brier, n=2000, seed=7):
    days = sorted({r["day"] for r in rs}); by = {d: [r for r in rs if r["day"] == d] for d in days}
    rnd = random.Random(seed); ds = []
    for _ in range(n):
        s = [r for d in (rnd.choice(days) for _ in days) for r in by[d]]
        ds.append(f(s, a) - f(s, b))
    ds.sort(); return ds[int(.025 * n)], ds[int(.975 * n)]

def fee(p): return 0.07 * p * (1 - p)

def trades(rs, edge=0.02):
    """Buy the side whose calibrated chance beats price + taker fee by >= edge. PnL per $1 contract."""
    out = []
    for r in rs:
        ya, na = r["ask"], 1 - r["bid"]  # price of YES, price of NO
        ey = r["cal"] - ya - fee(ya); en = (1 - r["cal"]) - na - fee(na)
        if max(ey, en) < edge: continue
        if ey >= en: out.append({"day": r["day"], "side": "yes", "price": ya, "pnl": r["y"] - ya - fee(ya)})
        else: out.append({"day": r["day"], "side": "no", "price": na, "pnl": (1 - r["y"]) - na - fee(na)})
    return out

def boot_mean(ts, n=2000, seed=7):
    days = sorted({t["day"] for t in ts}); by = {d: [t for t in ts if t["day"] == d] for d in days}
    rnd = random.Random(seed); ms = []
    for _ in range(n):
        s = [t for d in (rnd.choice(days) for _ in days) for t in by[d]]
        ms.append(sum(t["pnl"] for t in s) / len(s))
    ms.sort(); return ms[int(.025 * n)], ms[int(.975 * n)]

def buckets(rs, k="mid"):
    edges = [0, .05, .10, .15, .30, .50, .70, .85, .90, .95, 1.01]; out = []
    for lo, hi in zip(edges, edges[1:]):
        g = [r for r in rs if lo <= r[k] < hi]
        if g: out.append({"lo": lo, "hi": min(hi, 1), "n": len(g), "price": sum(r[k] for r in g) / len(g),
                          "won": sum(r["y"] for r in g) / len(g), "cal": sum(r["cal"] for r in g) / len(g)})
    return out

if __name__ == "__main__":
    train, test = cases("raw"), cases("raw_holdout")
    a, b = fit_platt(train)
    for r in train + test: r["cal"] = sig(a + b * lg(r["mid"]))
    print(f"platt a={a:.4f} b={b:.4f}  train n={len(train)} test n={len(test)} days={len({r['day'] for r in test})} events={len({r['event'] for r in test})}")
    for name, g in [("test all", test)] + [(f"h={h}", [r for r in test if r["h"] == h]) for h in HORIZONS] + [(s, [r for r in test if r["series"] == s]) for s in ("KXSOLD", "KXBTCD", "KXETHD")] + [("mid<.15", [r for r in test if r["mid"] < .15]), ("mid>.85", [r for r in test if r["mid"] > .85])]:
        if g: print(f"{name:9s} n={len(g):6d} brier cal={brier(g,'cal'):.5f} mid={brier(g,'mid'):.5f}  logloss cal={logloss(g,'cal'):.4f} mid={logloss(g,'mid'):.4f}")
    ci = boot(test, "cal", "mid"); cil = boot(test, "cal", "mid", logloss)
    print("TEST brier cal-mid CI", ci, " logloss CI", cil)
    for x in buckets(test): print(x)
    ts = trades(test); pnl = sum(t["pnl"] for t in ts) / max(len(ts), 1); pci = boot_mean(ts) if ts else (None, None)
    print("TRADES", len(ts), "yes", sum(t["side"] == "yes" for t in ts), "mean pnl/contract", pnl, "CI", pci)
    json.dump({"platt": {"a": a, "b": b, "fit_on": "2026-09-28..2026-12-05", "n_train": len(train)},
               "test": {"period": "2026-06-01..2026-09-27", "n": len(test), "days": len({r['day'] for r in test}), "events": len({r['event'] for r in test}),
                        "brier_cal": brier(test, "cal"), "brier_mid": brier(test, "mid"), "brier_diff_ci95": ci,
                        "logloss_cal": logloss(test, "cal"), "logloss_mid": logloss(test, "mid"), "logloss_diff_ci95": cil,
                        "buckets": buckets(test),
                        "trades": {"n": len(ts), "n_yes": sum(t["side"] == "yes" for t in ts), "mean_pnl": pnl, "mean_pnl_ci95": pci, "rule": "buy the side whose calibrated chance beats price + 0.07p(1-p) fee by >= 2c"}},
               "train_buckets": buckets(train)}, open(os.path.join(HERE, "derived", "calibration.json"), "w"), indent=1)
