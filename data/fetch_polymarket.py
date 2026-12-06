#!/usr/bin/env python3
"""Polymarket closed markets (public gamma API) with UMA resolution history, for the rules-dispute test."""
import json, gzip, os, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pm")
os.makedirs(OUT, exist_ok=True)
G = "https://gamma-api.polymarket.com/markets"
KEEP = ["id", "question", "description", "resolutionSource", "endDate", "closedTime", "createdAt", "umaResolutionStatuses", "umaResolutionStatus",
        "automaticallyResolved", "volumeNum", "slug", "outcomes", "outcomePrices", "negRisk", "groupItemTitle", "marketType", "resolvedBy", "events"]

def get(url, tries=6):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "research-client"}), timeout=30) as r:
                return json.loads(r.read())
        except Exception as e:
            err = e; time.sleep(1.5 * (i + 1))
    raise err

def window(args):
    lo, hi = args
    out, off = [], 0
    while True:
        try:
            p = get(f"{G}?closed=true&limit=100&offset={off}&end_date_min={lo}&end_date_max={hi}&volume_num_min=1000", tries=3)
        except Exception as e:
            print("stop", lo, off, e, flush=True); break
        for m in p:
            ev = (m.get("events") or [{}])[0]
            m["events"] = [{"slug": ev.get("slug"), "title": ev.get("title")}]
            out.append({k: m.get(k) for k in KEEP})
        if len(p) < 100: break
        off += 100
    return out

if __name__ == "__main__":
    import datetime as dt
    lo, hi = dt.date.fromisoformat(sys.argv[1]), dt.date.fromisoformat(sys.argv[2])
    name = os.path.join(OUT, f"markets_{lo}_{hi}.json.gz")
    wins, d = [], lo
    while d < hi:
        wins.append((f"{d}T00:00:00Z", f"{d}T23:59:59Z")); d += dt.timedelta(days=1)
    rows, seen = [], set()
    with ThreadPoolExecutor(6) as ex:
        for w in ex.map(window, wins):
            for m in w:
                if m["id"] not in seen:
                    seen.add(m["id"]); rows.append(m)
    json.dump(rows, gzip.open(name, "wt"))
    print("saved", len(rows), name)
