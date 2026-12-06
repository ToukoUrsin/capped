#!/usr/bin/env python3
"""Build numbers.json: every number the app, README and film show. Inputs are the stage-3 test outputs in
data/derived (labels = real Coinbase 1-minute paths and Kalshi settlements, not made by this project) and
data/onchain.json (scripts/audit.mjs reads the devnet markets and Kalshi results)."""
import json, os
R = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = lambda f: json.load(open(os.path.join(R, "data", "derived", f)))
base, fresh, lev, rng, card, rc = D("baserate.json"), D("fresh.json"), D("leverage_2025.json"), D("range_2024.json"), D("card_stats.json"), D("recal.json")
oc_path = os.path.join(R, "data", "onchain.json")
onchain = json.load(open(oc_path)) if os.path.exists(oc_path) else None
r5 = lambda x: round(x, 5)
ci = lambda c: [r5(c[0]), r5(c[1])]
liq_tests = [
  {"period": "Jun-Sep 2026", "windows": base["test_jun_sep"]["n"], "days": base["test_jun_sep"]["days"], "liquidated_share": round(base["test_jun_sep"]["rate"], 4),
   "brier_app": r5(base["test_jun_sep"]["brier_method"]), "brier_base_rate": r5(base["test_jun_sep"]["brier_base"]), "brier_kalshi_implied": r5(base["test_jun_sep"]["brier_market"]),
   "ci_app_minus_base_rate": ci(base["test_jun_sep"]["ci_method_minus_base"]), "ci_app_minus_kalshi": ci(base["test_jun_sep"]["ci_method_minus_market"])},
  {"period": "Oct-Dec 2026", "windows": base["oct_dec"]["n"], "days": base["oct_dec"]["days"], "liquidated_share": round(base["oct_dec"]["rate"], 4),
   "brier_app": r5(base["oct_dec"]["brier_method"]), "brier_base_rate": r5(base["oct_dec"]["brier_base"]), "brier_kalshi_implied": r5(base["oct_dec"]["brier_market"]),
   "ci_app_minus_base_rate": ci(base["oct_dec"]["ci_method_minus_base"]), "ci_app_minus_kalshi": ci(base["oct_dec"]["ci_method_minus_market"])},
  {"period": "Jan-May 2026", "windows": fresh["n"], "days": fresh["days"], "liquidated_share": round(fresh["rate"], 4),
   "brier_app": r5(fresh["brier_method"]), "brier_base_rate": r5(fresh["brier_base"]), "brier_kalshi_implied": None,
   "ci_app_minus_base_rate": ci(fresh["ci_method_minus_base"]), "ci_app_minus_kalshi": None},
]
cal = card["calibration"]
rt = rc["test"]
recal = {"method": "Platt scaling on the barrier odds: p = 1/(1+exp(-(a + b*logit(p_raw)))), a and b fit on Jan-May 2026 only (chosen after round-1 review said the raw odds were too low under 5%)",
  "a": round(rc["a"], 6), "b": round(rc["b"], 6), "fit_period": rc["train"]["period"], "fit_windows": rc["train"]["n"],
  "test": {"period": rt["period"], "windows": rt["n"], "days": rt["days"], "brier_card": r5(rt["brier_cal_on_base_rows"]), "brier_base_rate": r5(rt["brier_base"]),
           "brier_raw": r5(rt["brier_raw_on_base_rows"]), "ci_card_minus_base_rate": ci(rt["ci_cal_minus_base"]), "ci_raw_minus_base_rate": ci(rt["ci_raw_minus_base"]), "windows_with_base_rate": rt["n_with_base"]},
  "verdict": "On Jun 1 - Dec 5 2026, months the fit never saw, the card scored better than the 30-day base rate and the 95% interval excludes zero. The edge is small (Brier about 5% lower)."}
cal_new = {"period": rt["period"], "windows": rt["n"], "said_total": round(rt["said_cal"], 1), "happened_total": rt["happened"],
  "buckets": [{"lo": b["lo"], "hi": b["hi"], "n": b["n"], "said": round(b["said"], 4), "happened": round(b["happened"], 4)} for b in rt["buckets_cal"]]}
out = {
 "generated_from": "scripts/numbers.py on data/derived/*.json and data/onchain.json",
 "assumptions": {"maintenance_margin": 0.005, "fees_funding_in_perp": False, "horizons_h": [24, 12, 6, 3, 1], "leverages_tested": [3, 5, 10, 20]},
 "liquidation_odds": {
   "method": "chance the price touches your liquidation price before 5 pm ET: barrier formula, zero drift, volatility = last 24 h of 1-minute Coinbase prices, then recalibrated (see recalibrated)",
   "recalibrated": recal,
   "baseline": "trailing 30-day base rate of liquidations for the same asset, leverage, side and horizon",
   "tests": liq_tests,
   "verdict": "Before recalibration (tests below): better than the base rate in all three periods, but no 95% interval excluded zero. Against odds implied by Kalshi's own ladder: a tie.",
   "calibration": cal_new,
   "calibration_raw": {"period": cal["period"], "windows": cal["n"], "said_total": round(cal["said_total"], 1), "happened_total": cal["happened_total"],
     "buckets": [{"lo": b["lo"], "hi": b["hi"], "n": b["n"], "said": round(b["said"], 4), "happened": round(b["happened"], 4)} for b in cal["buckets"]]},
 },
 "worst_move": {"period": rng["period"], "windows": rng["n"], "days": rng["days"], "pinball_app": r5(rng["pinball_method"]), "pinball_history": r5(rng["pinball_base"]),
   "improvement_pct": round(100 * rng["improvement"], 1), "ci_app_minus_history": [round(rng["ci_method_minus_base"][0], 6), round(rng["ci_method_minus_base"][1], 6)],
   "breach_app": round(rng["breach_method"], 4), "breach_history": round(rng["breach_base"], 4),
   "verdict": "5.3% lower loss on average than 30-day history, not significant; the app's 95% bound was crossed 8.5% of the time, so it is not shown in the app."},
 "safe_leverage": {"period": lev["period"], "windows": lev["n"], "liq_rate_vol_scaled": round(lev["liq_rate_safe"], 4), "liq_rate_fixed_10x": round(lev["liq_rate_fixed10"], 4),
   "ci": [round(lev["ci_safe_minus_fixed"][0], 4), round(lev["ci_safe_minus_fixed"][1], 4)], "verdict": "fewer liquidations at the same average leverage, not significant"},
 "right_but_liquidated": {k: card["right_but_liquidated"][k] for k in ("period", "days", "all", "L10", "L20")},
 "right_but_liquidated_examples_sol": card["right_but_liquidated"]["sol_examples"],
 "onchain": onchain,
 "wall": json.load(open(os.path.join(R, "data/derived/wall_stats.json"))) if os.path.exists(os.path.join(R, "data/derived/wall_stats.json")) else None,
 "replays": json.load(open(os.path.join(R, "data/derived/replays.json"))) if os.path.exists(os.path.join(R, "data/derived/replays.json")) else [],
}
json.dump(out, open(os.path.join(R, "numbers.json"), "w"), indent=1)
print(json.dumps({k: out[k] for k in ("liquidation_odds",)}, indent=1)[:1500])
