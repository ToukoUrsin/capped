#!/usr/bin/env python3
"""Liquidation wall: every test position the stage-3 check liquidated (Jun 1 - Dec 5 2026, real Coinbase 1-minute paths),
with the day's price path (15-minute Coinbase closes) and the minute it touched the liquidation price.
Writes web/public/wall.json and data/derived/wall_stats.json (numbers.py copies the stats into numbers.json)."""
import gzip, json, os, time, urllib.request, datetime as dt
R = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ld = lambda f: json.load(gzip.open(os.path.join(R, "data/derived", f), "rt"))
rows = ld("windows.json.gz") + ld("windows_holdout.json.gz")
liq = [r for r in rows if r["touched"]]
PROD = {"SOL": "SOL-USD", "BTC": "BTC-USD", "ETH": "ETH-USD"}
def get(u):
    for i in range(5):
        try:
            return json.load(urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "capped-wall/1.0"}), timeout=20))
        except Exception as e:
            time.sleep(1.5 * (i + 1))
    raise RuntimeError(u)
def close_ts(day):
    # 5 pm New York on that day: EDT (UTC-4) until Nov 1 2026, EST (UTC-5) after
    d = dt.date.fromisoformat(day)
    off = 4 if d < dt.date(2026, 11, 1) else 5
    return int(dt.datetime(d.year, d.month, d.day, 17 + off, tzinfo=dt.timezone.utc).timestamp())
cache = {}
def minutes(asset, a, b):
    out = []
    t = a
    while t < b:
        e = min(b, t + 300 * 60)
        out += get(f"https://api.exchange.coinbase.com/products/{PROD[asset]}/candles?granularity=60&start={dt.datetime.utcfromtimestamp(t).isoformat()}Z&end={dt.datetime.utcfromtimestamp(e).isoformat()}Z")
        t = e
    m = {c[0]: c for c in out}
    return [m[k] for k in sorted(m) if a <= k < b]
tiles = []
for r in sorted(liq, key=lambda r: (r["day"], r["asset"], -r["h"], r["L"], r["side"])):
    end = close_ts(r["day"]); start = end - r["h"] * 3600
    key = (r["asset"], r["day"])
    if key not in cache:
        cache[key] = minutes(r["asset"], end - 24 * 3600, end)
    cs = [c for c in cache[key] if start <= c[0] < end]
    if not cs: continue
    long = r["side"] == "long"
    hit = next((c for c in cs if (c[1] <= r["B"] if long else c[2] >= r["B"])), None)
    step = max(60, (r["h"] * 3600 // 96) // 60 * 60)
    path = [round(c[4], 2 if r["asset"] == "SOL" else 0) for c in cs if (c[0] - start) % step == 0]
    tiles.append({"asset": r["asset"], "day": r["day"], "event": r["event"], "h": r["h"], "L": r["L"], "side": r["side"],
        "entry": r["S"], "liq": round(r["B"], 4), "at": hit[0] if hit else None, "start": start, "end": end,
        "close": r["S_T"], "right": bool(r["ended_right"]), "step": step, "path": path})
json.dump(tiles, open(os.path.join(R, "web/public/wall.json"), "w"), separators=(",", ":"))
stats = {"period": f"{min(t['day'] for t in tiles)}..{max(t['day'] for t in tiles)}", "positions_tested": len(rows), "liquidated": len(tiles),
    "liquidated_but_right_at_5pm": sum(t["right"] for t in tiles), "by_leverage": {str(L): sum(1 for t in tiles if t["L"] == L) for L in (3, 5, 10, 20)},
    "by_asset": {a: sum(1 for t in tiles if t["asset"] == a) for a in PROD}, "days": len({t["day"] for t in tiles})}
json.dump(stats, open(os.path.join(R, "data/derived/wall_stats.json"), "w"), indent=1)
print(json.dumps(stats))
