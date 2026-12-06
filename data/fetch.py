#!/usr/bin/env python3
"""Fetch the real public data behind every number in this repo.

Sources (all public, no key):
  Kalshi trade API v2  https://api.elections.kalshi.com/trade-api/v2  (settled crypto price ladders: KXSOLD, KXBTCD, KXETHD)
  Coinbase Exchange    https://api.exchange.coinbase.com              (1-minute candles SOL-USD, BTC-USD, ETH-USD)
Writes data/raw/*.json(.gz). Re-running only fills what is missing.
"""
import json, gzip, os, sys, time, urllib.request, datetime as dt

K = "https://api.elections.kalshi.com/trade-api/v2"
CB = "https://api.exchange.coinbase.com"
OUT = os.path.join(os.path.dirname(__file__), "raw")
os.makedirs(OUT, exist_ok=True)
START = dt.datetime(2026, 9, 28, tzinfo=dt.timezone.utc)
END = dt.datetime(2026, 12, 6, 12, tzinfo=dt.timezone.utc)
if "y2024" in sys.argv:  # risk-card test period (pre-registered 2026-12-06 14:50Z)
    START = dt.datetime(2024, 1, 1, tzinfo=dt.timezone.utc)
    END = dt.datetime(2025, 1, 1, tzinfo=dt.timezone.utc)
    OUT = os.path.join(os.path.dirname(__file__), "raw_2024")
    os.makedirs(OUT, exist_ok=True)
elif "y2025" in sys.argv:  # safe-leverage test period (pre-registered 2026-12-06 14:37Z)
    START = dt.datetime(2025, 1, 1, tzinfo=dt.timezone.utc)
    END = dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc)
    OUT = os.path.join(os.path.dirname(__file__), "raw_2025")
    os.makedirs(OUT, exist_ok=True)
elif "fresh" in sys.argv:  # confirmatory test period (pre-registered 2026-12-06 14:30Z)
    START = dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc)
    END = dt.datetime(2026, 6, 1, tzinfo=dt.timezone.utc)
    OUT = os.path.join(os.path.dirname(__file__), "raw_fresh")
    os.makedirs(OUT, exist_ok=True)
elif "holdout" in sys.argv:  # pre-registered test period for the calibration (see README)
    START = dt.datetime(2026, 6, 1, tzinfo=dt.timezone.utc)
    END = dt.datetime(2026, 9, 27, 23, tzinfo=dt.timezone.utc)
    OUT = os.path.join(os.path.dirname(__file__), "raw_holdout")
    os.makedirs(OUT, exist_ok=True)

def get(url, tries=6):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "research-client"})
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read())
        except Exception as e:
            time.sleep(1.5 * (i + 1))
            err = e
    raise err

def save(name, obj):
    with gzip.open(os.path.join(OUT, name + ".json.gz"), "wt") as f:
        json.dump(obj, f)

def have(name):
    return os.path.exists(os.path.join(OUT, name + ".json.gz"))

def kalshi_events(series):
    name = f"events_{series}"
    if have(name):
        return json.load(gzip.open(os.path.join(OUT, name + ".json.gz"), "rt"))
    evs, cur = [], ""
    while True:
        j = get(f"{K}/events?series_ticker={series}&status=settled&limit=200" + (f"&cursor={cur}" if cur else ""))
        evs += j.get("events", [])
        cur = j.get("cursor")
        last = evs[-1]["strike_date"] if evs else None
        if not cur or not j.get("events") or (last and last < START.isoformat()):
            break
        time.sleep(0.15)
    save(name, evs)
    return evs

def is_5pm_et(strike):
    t = dt.datetime.fromisoformat(strike.replace("Z", "+00:00"))
    # 17:00 New York: 21:00Z during EDT (before 2026-11-01), 22:00Z during EST
    edt = dt.datetime(2026, 3, 8, 7, tzinfo=dt.timezone.utc) <= t < dt.datetime(2026, 11, 1, 6, tzinfo=dt.timezone.utc)
    return t.minute == 0 and t.hour == (21 if edt else 22)

def kalshi_event_data(series, ev):
    et = ev["event_ticker"]
    name = f"ev_{et}"
    if have(name):
        return
    mk = get(f"{K}/markets?event_ticker={et}&limit=500")["markets"]
    close = dt.datetime.fromisoformat(ev["strike_date"].replace("Z", "+00:00"))
    s, e = int((close - dt.timedelta(hours=26)).timestamp()), int(close.timestamp())
    cs = get(f"{K}/series/{series}/events/{et}/candlesticks?start_ts={s}&end_ts={e}&period_interval=60")
    keep = ["ticker", "floor_strike", "cap_strike", "strike_type", "result", "expiration_value", "open_time", "close_time", "rules_primary", "yes_sub_title"]
    save(name, {"event": ev, "markets": [{k: m.get(k) for k in keep} for m in mk], "candles": cs})

def kalshi_event_data_historical(series, ev):
    """Events settled before Kalshi's historical cutoff live under /historical (one candle call per market)."""
    from concurrent.futures import ThreadPoolExecutor
    et = ev["event_ticker"]; name = f"ev_{et}"
    if have(name):
        try:
            if json.load(gzip.open(os.path.join(OUT, name + ".json.gz"), "rt"))["markets"]:
                return
        except Exception:
            pass
    mk, cur = [], ""
    while True:
        j = get(f"{K}/historical/markets?event_ticker={et}&limit=1000" + (f"&cursor={cur}" if cur else ""))
        mk += j.get("markets", []); cur = j.get("cursor")
        if not cur or not j.get("markets"): break
    close = dt.datetime.fromisoformat(ev["strike_date"].replace("Z", "+00:00"))
    s, e = int((close - dt.timedelta(hours=26)).timestamp()), int(close.timestamp())
    def one(m):
        c = get(f"{K}/historical/markets/{m['ticker']}/candlesticks?start_ts={s}&end_ts={e}&period_interval=60").get("candlesticks", [])
        for x in c:  # same shape as the live event endpoint
            for side in ("yes_bid", "yes_ask"):
                if x.get(side) and "close" in x[side]: x[side]["close_dollars"] = x[side]["close"]
        return c
    with ThreadPoolExecutor(8) as ex:
        cs = list(ex.map(one, mk))
    keep = ["ticker", "floor_strike", "cap_strike", "strike_type", "result", "expiration_value", "open_time", "close_time", "rules_primary", "yes_sub_title"]
    save(name, {"event": ev, "markets": [{k: m.get(k) for k in keep} for m in mk],
                "candles": {"market_tickers": [m["ticker"] for m in mk], "market_candlesticks": cs}})

def coinbase(product):
    name = f"cb_{product}"
    if have(name):
        return
    rows, t = {}, START - dt.timedelta(days=8)
    while t < END:
        t2 = min(t + dt.timedelta(minutes=300), END)
        j = get(f"{CB}/products/{product}/candles?granularity=60&start={t.isoformat()}&end={t2.isoformat()}")
        for r in j:
            rows[r[0]] = r  # [time, low, high, open, close, volume]
        t = t2
        time.sleep(0.12)
    save(name, sorted(rows.values()))

if __name__ == "__main__":
    what = [a for a in sys.argv[1:] if a not in ("holdout", "fresh", "y2025", "y2024")] or ["kalshi", "coinbase"]
    if "coinbase" in what:
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(3) as ex:
            for p in ex.map(lambda p: (coinbase(p), p)[1], ["SOL-USD", "BTC-USD", "ETH-USD"]):
                print("coinbase", p, flush=True)
    if "kalshi" in what:
        for series in (os.environ.get("SERIES") or "KXSOLD,KXBTCD,KXETHD").split(","):
            evs = [e for e in kalshi_events(series) if START.isoformat() <= e["strike_date"] <= END.isoformat() and is_5pm_et(e["strike_date"])]
            print(series, len(evs), "5pm events", flush=True)
            for ev in evs:
                (kalshi_event_data_historical if "holdout" in sys.argv else kalshi_event_data)(series, ev)
                time.sleep(0.12)
