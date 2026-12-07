// Adds the live (real-position) numbers to numbers.json from data/live: node scripts/numbers-live.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIVE = path.join(ROOT, "data", "live");
const rd = (f, d = null) => (fs.existsSync(path.join(LIVE, f)) ? JSON.parse(fs.readFileSync(path.join(LIVE, f))) : d);
const N = JSON.parse(fs.readFileSync(path.join(ROOT, "numbers.json")));
const L = rd("latest.json"), R = rd("results.json", []), P = rd("progress.json");
N.live = {
  generated_from: "scripts/numbers-live.mjs on data/live (written by scripts/live.mjs)",
  board: L && { at: L.at, positions: L.summary.positions, size_usd: L.summary.sizeUsd, by_asset: L.summary.byAsset, expected_liquidations_before_5pm_et: L.summary.expectedLiquidations, over_10pct: L.summary.over10pct, horizon_hours: L.horizonHours,
    accounts_scanned: L.source.accountsScanned, program: L.source.program, formula_check: L.formula, phoenix_sample: { positions: (L.phoenix || []).length, with_liquidation_price: (L.phoenix || []).filter((q) => q.liq).length } },
  forward_test: { protocol: "data/live/PROTOCOL.md", days: R.map((x) => ({ date: x.date, snapshot: x.snapshot, positions: x.positions, expected: x.expected, liquidated: x.liquidated, brier_card: x.brierCard, brier_constant: x.brierConstant, brier_raw: x.brierRaw ?? null, expected_raw: x.expectedRaw ?? null, by_leverage: x.byLeverage || null, buckets: x.buckets })),
    progress: P && { date: P.date, snapshot: P.snapshot, until: P.until, expected_by_5pm: P.expected, liquidated_so_far: P.liquidated } },
};
// Devnet markets (pm-AMM mirrors of Kalshi contracts) as the live app lists them.
try {
  const M = await (await fetch("https://hk-perps-and-prediction-m.fly.dev/api/markets", { signal: AbortSignal.timeout(60000) })).json();
  const ms = M.markets || [], res = ms.filter((m) => m.resolved);
  N.live.devnet = { at: new Date().toISOString(), program: M.programId, builder: M.builder, market_cost_sol: M.marketCostSol, markets: ms.length, resolved: res.length, match_kalshi: res.filter((m) => m.matchesKalshi).length };
} catch (e) { console.error("devnet markets not read: " + e.message); }
fs.writeFileSync(path.join(ROOT, "numbers.json"), JSON.stringify(N, null, 1) + "\n");
console.log(JSON.stringify(N.live, null, 1).slice(0, 1500));
