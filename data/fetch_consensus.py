#!/usr/bin/env python3
"""Cross-venue test data: Polymarket daily noon-ET "BTC/ETH above $K" markets and the matching Kalshi 12pm-ET strikes.
  python3 fetch_consensus.py polymarket      -> data/pm/consensus_pm.json.gz
  SHARD=6,7 python3 fetch_consensus.py kalshi -> data/pm/consensus_kalshi_6,7.json.gz  (months to fetch)"""
import json, gzip, os, re, sys, time, urllib.request, datetime as dt
from concurrent.futures import ThreadPoolExecutor
HERE = os.path.dirname(os.path.abspath(__file__)); PM = os.path.join(HERE, "pm")
K = "https://api.elections.kalshi.com/trade-api/v2"
CUTOFF = dt.datetime(2026, 10, 7, tzinfo=dt.timezone.utc)  # Kalshi /historical cutoff (GET /historical/cutoff)
MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
RX = re.compile(r"^Will the price of (Bitcoin|Ethereum) be above \$([\d,]+) on ([A-Z][a-z]+) (\d{1,2})\?$")

def get(url, tries=12):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "research-client"}), timeout=30) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code == 404: return None
            err = e; time.sleep(min(2 * (i + 1), 15))
        except Exception as e:
            err = e; time.sleep(min(2 * (i + 1), 15))
    raise err

def noon_et(d):
    edt = dt.date(2026, 3, 8) <= d < dt.date(2026, 11, 1)
    return dt.datetime(d.year, d.month, d.day, 16 if edt else 17, tzinfo=dt.timezone.utc)

def polymarket():
    rows = json.load(gzip.open(os.path.join(PM, "markets_2026-06-01_2026-11-30.json.gz"), "rt"))
    cases = []
    for m in rows:
        x = RX.match(m["question"])
        if not x: continue
        T = dt.datetime.fromisoformat(m["endDate"].replace("Z", "+00:00"))
        if T != noon_et(T.date()): continue
        op = json.loads(m.get("outcomePrices") or "[]")
        if op not in (["1", "0"], ["0", "1"]): continue
        cases.append({"pm_id": m["id"], "question": m["question"], "slug": m["slug"], "asset": "BTC" if x.group(1) == "Bitcoin" else "ETH",
                      "K": float(x.group(2).replace(",", "")), "T": int(T.timestamp()), "date": T.date().isoformat(), "pm_y": int(op == ["1", "0"]),
                      "pm_volume": m["volumeNum"], "pm_rules": m["description"]})
    print("matched questions", len(cases), flush=True)
    ids = [c["pm_id"] for c in cases]; tok = {}
    for i in range(0, len(ids), 40):
        for m in get("https://gamma-api.polymarket.com/markets?closed=true&" + "&".join("id=" + j for j in ids[i:i + 40])) or []:
            tok[m["id"]] = json.loads(m["clobTokenIds"])[0]
    def hist(c):
        t = tok.get(c["pm_id"])
        if not t: return c
        h = get(f"https://clob.polymarket.com/prices-history?market={t}&startTs={c['T'] - 3700}&endTs={c['T']}&fidelity=1") or {}
        c["pm_token"] = t; c["pm_hist"] = [[p["t"], p["p"]] for p in h.get("history", [])]
        return c
    with ThreadPoolExecutor(8) as ex:
        cases = list(ex.map(hist, cases))
    json.dump(cases, gzip.open(os.path.join(PM, "consensus_pm.json.gz"), "wt"))
    print("saved", len(cases), sum(1 for c in cases if c.get("pm_hist")), flush=True)

def kalshi_ticker(c):
    d = dt.date.fromisoformat(c["date"])
    series = "KXBTCD" if c["asset"] == "BTC" else "KXETHD"
    return series, f"{series}-{d.year % 100:02d}{MON[d.month - 1]}{d.day:02d}12-T{c['K'] - 0.01:.2f}"

def kalshi():
    months = [int(x) for x in os.environ.get("SHARD", "6,7,8,9,10,11").split(",")]
    cases = [c for c in json.load(gzip.open(os.path.join(PM, "consensus_pm.json.gz"), "rt")) if int(c["date"][5:7]) in months and c.get("pm_hist")]
    def one(c):
        try:
            return one_(c)
        except Exception as e:
            print("fail", c["pm_id"], e, flush=True)
            return {"pm_id": c["pm_id"], "k_found": False, "error": str(e)}
    def one_(c):
        series, tk = kalshi_ticker(c)
        T = dt.datetime.fromtimestamp(c["T"], dt.timezone.utc)
        old = T < CUTOFF
        m = get(f"{K}/{'historical/' if old else ''}markets/{tk}")
        m = (m or {}).get("market")
        if not m: return {"pm_id": c["pm_id"], "k_ticker": tk, "k_found": False}
        q = f"start_ts={c['T'] - 3600}&end_ts={c['T']}&period_interval=1"
        cs = get(f"{K}/historical/markets/{tk}/candlesticks?{q}" if old else f"{K}/series/{series}/markets/{tk}/candlesticks?{q}") or {}
        out = []
        for x in cs.get("candlesticks", []):
            b, a = x.get("yes_bid") or {}, x.get("yes_ask") or {}
            out.append([x["end_period_ts"], b.get("close_dollars", b.get("close")), a.get("close_dollars", a.get("close"))])
        return {"pm_id": c["pm_id"], "k_ticker": tk, "k_found": True, "k_result": m.get("result"), "k_expiration_value": m.get("expiration_value"),
                "k_rules": m.get("rules_primary"), "k_candles": out}
    with ThreadPoolExecutor(int(os.environ.get("THREADS", "3"))) as ex:
        res = list(ex.map(one, cases))
    name = os.path.join(PM, f"consensus_kalshi_{os.environ.get('SHARD', 'all')}.json.gz")
    json.dump(res, gzip.open(name, "wt"))
    print("saved", len(res), sum(r["k_found"] for r in res), name, flush=True)

if __name__ == "__main__":
    {"polymarket": polymarket, "kalshi": kalshi}[sys.argv[1]]()
