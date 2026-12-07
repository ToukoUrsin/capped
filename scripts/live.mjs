// Daily forward test on real Solana positions (Jupiter Perps, mainnet) + a sample of Phoenix perps positions.
//   node scripts/live.mjs snapshot [--keep]   every open SOL/ETH/BTC Jupiter position, its liquidation price, and the card's
//                                            chance it is liquidated before 5 pm ET today. --keep stores the full snapshot
//                                            under data/live/<ET date>/<HHMM>.json (committed before 5 pm by the workflow).
//   node scripts/live.mjs resolve <ET date> <HHMM>   after 5 pm ET: which of those positions Jupiter actually liquidated
//                                            (Jupiter's own liquidation orders), next to what the card said.
// Needs HELIUS_API_KEY (free plan) for Solana mainnet reads.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { scan, rpc, PROGRAM, CUSTODY } from "./jup-scan.mjs";
import { card } from "../server/card.mjs";
import { liqOdds, next5pmET, etDate, etHM } from "../server/odds.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const LIVE = process.env.LIVE_DIR || path.join(ROOT, "data", "live");
const RPC = `https://mainnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY}`;
const JUP = "https://perps-api.jup.ag/v1";
const PHX = "https://perp-api.phoenix.trade";
// Jupiter liquidation price from on-chain fields: liquidated when collateral - close fee (0.06%) - borrow fee - losses
// falls to 0.21% of size. Checked against Jupiter's own API liquidation price (numbers in the snapshot's "formulaCheck").
export const JUP_MM = 0.0021, JUP_CLOSE = 0.0006;
const STABLE = { G18jKKXQwBbrHeiK3C9MRXhkHsLHf7XgCSisykV46EZa: "USDC", "4vkNeXiYEUizLdrpdPS1eC2mccyM4NUPRtERrk6ZETkk": "USDT" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { accept: "application/json", "user-agent": "capped-demo/1.0" }, signal: AbortSignal.timeout(20000) });
      if (r.status === 429) throw new Error("429");
      if (!r.ok) throw new Error(url + " " + r.status);
      return await r.json();
    } catch (e) { if (i + 1 >= tries) throw e; await sleep(1500 * (i + 1)); }
  }
}

export function jupLiq(p, cum) {
  const key = p.side === "long" ? p.custody : p.collateralCustody;
  const borrow = cum[key] != null && p.cumSnap != null ? Math.max(0, (cum[key] - p.cumSnap) * p.sizeRaw / 1e9 / 1e6) : 0;
  const room = (p.collateralUsd - JUP_CLOSE * p.sizeUsd - borrow - JUP_MM * p.sizeUsd) / p.sizeUsd * p.entry;
  return { liq: p.side === "long" ? p.entry - room : p.entry + room, borrow };
}

/** Current cumulative borrow rate per custody, read back from Jupiter's API borrow fee on a few open positions. */
async function cumRates(positions) {
  const keys = {}, cum = {}, check = [];
  for (const p of positions) { const k = p.side === "long" ? p.custody : p.collateralCustody; (keys[k] ??= []).push(p); }
  for (const [k, ps] of Object.entries(keys)) {
    const est = [];
    for (const p of ps.sort((a, b) => b.sizeUsd - a.sizeUsd).slice(0, 3)) {
      const j = await getJson(`${JUP}/positions?walletAddress=${p.owner}`).catch(() => null);
      const q = j?.dataList?.find((x) => x.positionPubkey === p.pubkey);
      if (q && p.cumSnap != null) { est.push(p.cumSnap + Number(q.borrowFeesUsd) * 1e6 * 1e9 / p.sizeRaw); check.push({ p, liqApi: Number(q.liquidationPrice), mark: Number(q.markPrice) }); }
      await sleep(250);
    }
    if (est.length) cum[k] = est.sort((a, b) => a - b)[Math.floor(est.length / 2)];
  }
  return { cum, check };
}

async function phoenixSample(maxTraders = 120) {
  const ex = await getJson(`${PHX}/v1/view/exchange/markets`);
  const mk = Object.fromEntries(ex.filter((m) => ["SOL", "BTC", "ETH"].includes(m.symbol)).map((m) => [m.symbol, m]));
  const signers = new Set();
  for (const m of Object.values(mk)) {
    const sigs = await rpc(RPC, "getSignaturesForAddress", [m.marketPubkey, { limit: 60 }]).catch(() => []);
    for (const s of sigs.filter((x) => !x.err).slice(0, 40)) {
      const tx = await rpc(RPC, "getTransaction", [s.signature, { maxSupportedTransactionVersion: 0, encoding: "json" }]).catch(() => null);
      const k = tx?.transaction?.message?.accountKeys?.[0]; if (k) signers.add(k);
      if (signers.size >= maxTraders) break;
    }
  }
  const out = [];
  for (const a of signers) {
    const st = await getJson(`${PHX}/v1/trader/state/${a}`).catch(() => null);
    for (const sub of st?.snapshot?.subaccounts || []) {
      for (const pos of sub.positions || []) {
        if (!mk[pos.symbol]) continue;
        const lots = Number(pos.basePositionLots); if (!lots) continue;
        const qty = lots / 10 ** mk[pos.symbol].baseLotsDecimals, liq = Number(sub.margin?.positions?.[pos.symbol]?.liquidationPrice?.ui);
        out.push({ venue: "phoenix", authority: a, subaccount: sub.subaccountIndex, asset: pos.symbol, side: lots > 0 ? "long" : "short", qty: Math.abs(qty), entry: Number(pos.entryPriceUsd), liq: liq > 0 ? liq : null, portfolioUsd: Number(sub.margin?.portfolioValue?.ui), riskState: sub.margin?.riskState });
      }
    }
    await sleep(120);
  }
  return out;
}

export async function snapshot({ keep = false, phoenix = true } = {}) {
  const t0 = Date.now() / 1000;
  const sc = await scan(RPC, (m) => console.error(m));
  const at = Date.parse(sc.at) / 1000, endTs = next5pmET(at);
  const [{ cum, check }, ...cards] = await Promise.all([cumRates(sc.positions), card("SOL"), card("ETH"), card("BTC")]);
  const mkt = Object.fromEntries(cards.map((c) => [c.asset, { spot: c.spot, rv: c.rv, spotAt: c.spotAt }]));
  const rows = sc.positions.map((p) => {
    const { liq } = jupLiq(p, cum), m = mkt[p.asset];
    const o = liqOdds({ S: m.spot, liq, side: p.side, s: m.rv, nowTs: at, endTs });
    return [p.pubkey, p.owner, p.asset, p.side, +p.entry.toFixed(6), +p.sizeUsd.toFixed(2), +p.collateralUsd.toFixed(2), +liq.toFixed(6), +o.card.toFixed(6), p.updateTime];
  });
  const fc = check.map(({ p, liqApi, mark }) => { const l = jupLiq(p, cum).liq; return Math.abs(l - liqApi) / Math.abs(mark - liqApi); }).sort((a, b) => a - b);
  const phx = phoenix ? await phoenixSample().catch((e) => { console.error("phoenix", e.message); return []; }) : [];
  for (const q of phx) { const m = mkt[q.asset]; q.sizeUsd = +(q.qty * m.spot).toFixed(2); q.card = q.liq ? +liqOdds({ S: m.spot, liq: q.liq, side: q.side, s: m.rv, nowTs: at, endTs }).card.toFixed(6) : 0; }
  const expected = rows.reduce((s, r) => s + r[8], 0);
  const snap = {
    at: sc.at, forDate: etDate(endTs), etTime: etHM(at), endTs, end: new Date(endTs * 1000).toISOString(), horizonHours: +((endTs - at) / 3600).toFixed(2),
    source: { program: PROGRAM, custodies: CUSTODY, accountsScanned: sc.accounts, rpc: "getProgramAccountsV2 (Helius free plan), Solana mainnet" },
    market: mkt, cumRates: cum, formula: { maintenance: JUP_MM, closeFee: JUP_CLOSE, checked: fc.length, medianErrorOfDistance: fc[Math.floor(fc.length / 2)] ?? null, maxErrorOfDistance: fc[fc.length - 1] ?? null },
    columns: ["position", "owner", "asset", "side", "entry", "sizeUsd", "collateralUsd", "liqPrice", "cardOdds", "updateTime"],
    summary: { positions: rows.length, sizeUsd: Math.round(rows.reduce((s, r) => s + r[5], 0)), expectedLiquidations: +expected.toFixed(2), byAsset: Object.fromEntries(["SOL", "ETH", "BTC"].map((a) => [a, rows.filter((r) => r[2] === a).length])), over10pct: rows.filter((r) => r[8] >= 0.1).length },
    rows, phoenix: phx, tookSeconds: Math.round(Date.now() / 1000 - t0),
  };
  fs.mkdirSync(LIVE, { recursive: true });
  if (keep) { const d = path.join(LIVE, snap.forDate); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, snap.etTime + ".json.gz"), zlib.gzipSync(JSON.stringify(snap))); }
  const top = [...rows].sort((a, b) => b[8] - a[8] || b[5] - a[5]).slice(0, 400);
  fs.writeFileSync(path.join(LIVE, "latest.json"), JSON.stringify({ ...snap, rows: top, rowsNote: "the 400 positions with the highest odds; the full list is in the day's snapshot file" }));
  return snap;
}

export async function resolve(date, hhmm, { partial = false } = {}) {
  const f = path.join(LIVE, date, hhmm + ".json.gz");
  const snap = JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));
  const at = Date.parse(snap.at) / 1000, endTs = snap.endTs;
  if (!partial && Date.now() / 1000 < endTs + 300) throw new Error("5 pm ET has not passed yet for " + date);
  const until = partial ? Math.min(endTs, Math.floor(Date.now() / 1000)) : endTs;
  const rows = snap.rows, changed = new Set();
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    const res = await rpc(RPC, "getMultipleAccounts", [chunk.map((r) => r[0]), { encoding: "base64", dataSlice: { offset: 144, length: 25 } }]);
    res.value.forEach((v, j) => {
      const r = chunk[j];
      if (!v) { changed.add(r[1]); return; }
      const b = Buffer.from(v.data[0], "base64");
      const upd = Number(b.readBigInt64LE(0)), size = b.readBigUInt64LE(17);
      if (upd !== r[9] || size === 0n) changed.add(r[1]);
    });
  }
  const liqd = new Map(); let calls = 0;
  for (const owner of changed) {
    const j = await getJson(`${JUP}/trades?walletAddress=${owner}&createdAtAfter=${Math.floor(at)}&createdAtBefore=${until}&end=200`).catch(() => null);
    calls++;
    for (const t of j?.dataList || []) if (t.orderType === "Liquidation" && t.createdTime >= at && t.createdTime < until) liqd.set(t.positionPubkey, { tx: t.txHash, time: t.createdTime, price: Number(t.price), size: Number(t.size) });
    await sleep(220);
  }
  // Secondary score (added 7 Dec 2026 02:40 UTC, before the first day resolved): the raw barrier odds before the Platt
  // recalibration, recomputed from the same committed snapshot (spot, 24 h volatility, liquidation price, time left).
  const rawOf = (r) => { const m = snap.market[r[2]]; return m ? liqOdds({ S: m.spot, liq: r[7], side: r[3], s: m.rv, nowTs: at, endTs }).raw : r[8]; };
  const lab = rows.map((r) => ({ r, y: liqd.has(r[0]) ? 1 : 0, raw: rawOf(r) }));
  const n = lab.length, actual = lab.reduce((s, x) => s + x.y, 0), expected = lab.reduce((s, x) => s + x.r[8], 0);
  const brierRaw = lab.reduce((s, x) => s + (x.raw - x.y) ** 2, 0) / n, expectedRaw = lab.reduce((s, x) => s + x.raw, 0);
  const brier = lab.reduce((s, x) => s + (x.r[8] - x.y) ** 2, 0) / n, base = actual / n, brierBase = lab.reduce((s, x) => s + (base - x.y) ** 2, 0) / n;
  const buckets = [[0, 0.01], [0.01, 0.05], [0.05, 0.15], [0.15, 0.35], [0.35, 1.01]].map(([lo, hi]) => {
    const b = lab.filter((x) => x.r[8] >= lo && x.r[8] < hi);
    return { range: [lo, Math.min(hi, 1)], positions: b.length, expected: +b.reduce((s, x) => s + x.r[8], 0).toFixed(2), liquidated: b.reduce((s, x) => s + x.y, 0) };
  });
  const out = {
    date, snapshot: hhmm, snapshotAt: snap.at, end: snap.end, horizonHours: snap.horizonHours, positions: n, expected: +expected.toFixed(2), liquidated: actual,
    brierCard: +brier.toFixed(6), brierRaw: +brierRaw.toFixed(6), expectedRaw: +expectedRaw.toFixed(2), brierConstant: +brierBase.toFixed(6), constantNote: "the constant baseline uses the day's own liquidation rate (known only afterwards), which favours the baseline",
    buckets, byLeverage: [["3-20x (back-tested range)", 0, 20.0001], ["over 20x (never back-tested)", 20.0001, Infinity]].map(([name, lo, hi]) => {
      const b = lab.filter((x) => { const l = x.r[5] / x.r[6]; return l >= lo && l < hi; });
      const y = b.reduce((s, x) => s + x.y, 0), e = b.reduce((s, x) => s + x.r[8], 0);
      return { leverage: name, positions: b.length, expected: +e.toFixed(2), liquidated: y, brierCard: b.length ? +(b.reduce((s, x) => s + (x.r[8] - x.y) ** 2, 0) / b.length).toFixed(6) : null, expectedRaw: +b.reduce((s, x) => s + x.raw, 0).toFixed(2), brierRaw: b.length ? +(b.reduce((s, x) => s + (x.raw - x.y) ** 2, 0) / b.length).toFixed(6) : null };
    }),
    changedOwnersChecked: changed.size, apiCalls: calls,
    liquidations: lab.filter((x) => x.y).map((x) => ({ position: x.r[0], asset: x.r[2], side: x.r[3], sizeUsd: x.r[5], liqPrice: x.r[7], cardOdds: x.r[8], ...liqd.get(x.r[0]) })).sort((a, b) => b.sizeUsd - a.sizeUsd),
    resolvedAt: new Date().toISOString(), partial, until: new Date(until * 1000).toISOString(), labels: "Jupiter Perps' own liquidation orders (perps-api.jup.ag /v1/trades, orderType Liquidation), each with its Solana transaction",
  };
  if (partial) { fs.writeFileSync(path.join(LIVE, "progress.json"), JSON.stringify({ ...out, liquidations: out.liquidations.slice(0, 40) }, null, 1)); return out; }
  fs.writeFileSync(path.join(LIVE, date, "result-" + hhmm + ".json"), JSON.stringify(out, null, 1));
  const idxF = path.join(LIVE, "results.json"), idx = fs.existsSync(idxF) ? JSON.parse(fs.readFileSync(idxF)) : [];
  const keepIdx = idx.filter((x) => !(x.date === date && x.snapshot === hhmm));
  keepIdx.push({ ...out, liquidations: out.liquidations.slice(0, 25) });
  keepIdx.sort((a, b) => (a.date + a.snapshot).localeCompare(b.date + b.snapshot));
  fs.writeFileSync(idxF, JSON.stringify(keepIdx, null, 1));
  return out;
}

/** Intraday: how today's latest kept snapshot is doing so far (liquidations since the snapshot, up to now). */
export async function progress() {
  const days = fs.existsSync(LIVE) ? fs.readdirSync(LIVE).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)).sort() : [];
  const now = Date.now() / 1000;
  for (const d of days.reverse()) {
    const snaps = fs.readdirSync(path.join(LIVE, d)).filter((x) => /^\d{4}\.json\.gz$/.test(x)).sort();
    if (!snaps.length) continue;
    const hhmm = snaps[snaps.length - 1].slice(0, 4);
    const snap = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(LIVE, d, hhmm + ".json.gz"))));
    if (snap.endTs < now) return { skipped: "latest kept snapshot is already past 5 pm ET: resolve-due handles it" };
    const r = await resolve(d, hhmm, { partial: true });
    return { date: d, snapshot: hhmm, expected: r.expected, liquidatedSoFar: r.liquidated, until: r.until };
  }
  return { skipped: "no kept snapshot" };
}

/** Resolve every kept snapshot whose 5 pm ET has passed and that has no result yet. */
export async function resolveDue() {
  const done = [];
  if (!fs.existsSync(LIVE)) return done;
  for (const d of fs.readdirSync(LIVE).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)).sort()) {
    for (const f of fs.readdirSync(path.join(LIVE, d)).filter((x) => /^\d{4}\.json\.gz$/.test(x))) {
      const hhmm = f.slice(0, 4);
      if (fs.existsSync(path.join(LIVE, d, "result-" + hhmm + ".json"))) continue;
      try { const r = await resolve(d, hhmm); done.push({ date: d, snapshot: hhmm, expected: r.expected, liquidated: r.liquidated }); }
      catch (e) { done.push({ date: d, snapshot: hhmm, skipped: e.message }); }
    }
  }
  return done;
}

if (import.meta.url === "file://" + process.argv[1]) {
  const [cmd, a, b] = process.argv.slice(2);
  const run = cmd === "snapshot" ? snapshot({ keep: process.argv.includes("--keep") }) : cmd === "resolve" ? resolve(a, b) : cmd === "resolve-due" ? resolveDue().then((summary) => ({ summary })) : cmd === "progress" ? progress().then((summary) => ({ summary })) : Promise.reject(new Error("snapshot [--keep] | resolve <date> <HHMM> | resolve-due"));
  run.then((r) => console.log(JSON.stringify(r.summary || { ...r, liquidations: r.liquidations?.slice(0, 5) }, null, 1))).catch((e) => { console.error(e); process.exit(1); });
}
