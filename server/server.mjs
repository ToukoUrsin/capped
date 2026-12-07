// Capped: live liquidation odds for a perp position + the same direction as a capped-loss contract.
// The contract is a real Kalshi "price at 5 pm ET" market, mirrored as a pm-AMM market on Solana devnet
// and resolved to Kalshi's official result.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { card, ladder, assetOf, kalshiMarket, coinbaseAt, cached, forget, getJson, SERIES } from "./card.mjs";
import { positionsOf, isAddress } from "./venues.mjs";

// The forward test's board and results, committed to the public repo by the scheduled job (scripts/live.mjs).
const RAW = "https://raw.githubusercontent.com/ToukoUrsin/capped/main/data/live/";
async function liveData() {
  return cached("live", 120000, async () => {
    const [latest, results, progress] = await Promise.all([getJson(RAW + "latest.json"), getJson(RAW + "results.json").catch(() => []), getJson(RAW + "progress.json").catch(() => null)]);
    return { latest, results, progress };
  }, 6 * 3600000);
}
/** A real open position from the board, re-read live from its venue: big enough to matter, with odds that are neither ~0 nor ~1. */
async function featured() {
  return cached("featured", 60000, async () => {
    const { latest } = await liveData();
    const C = Object.fromEntries(latest.columns.map((c, i) => [c, i]));
    // Inside the range the odds were back-tested on (3-20x), big enough to matter, odds neither ~0 nor ~1.
    const lev = (r) => r[C.sizeUsd] / r[C.collateralUsd];
    const ok = (r, lo) => r[C.cardOdds] >= lo && r[C.cardOdds] <= 0.85 && r[C.sizeUsd] >= 2000 && lev(r) >= 3 && lev(r) <= 20;
    // Prefer positions still about as far from liquidation as a fresh 3-20x one (effective leverage = spot / distance <= 25),
    // since losses since entry push a 20x position closer to its liquidation price than the back-test assumed.
    const eff = (r) => { const s = latest.market[r[C.asset]]?.spot; return s ? s / Math.abs(s - r[C.liqPrice]) : 999; };
    let picks = latest.rows.filter((r) => ok(r, 0.15));
    if (picks.length < 3) picks = latest.rows.filter((r) => ok(r, 0.05));
    picks.sort((a, b) => (eff(a) <= 25 ? 0 : 1) - (eff(b) <= 25 ? 0 : 1) || b[C.sizeUsd] - a[C.sizeUsd]);
    for (const r of picks.slice(0, 6)) {
      const v = await positionsOf(r[C.owner]).catch(() => null);
      const p = v?.positions.find((x) => x.position === r[C.position]);
      if (p) return { ...v, positions: [p], boardOdds: r[C.cardOdds], snapshotAt: latest.at };
    }
    return null;
  }, 3600000);
}

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const DIST = path.join(ROOT, "web", "dist");
const NUMBERS = JSON.parse(fs.readFileSync(path.join(ROOT, "numbers.json"), "utf8"));
const KEEPER_TOKEN = process.env.KEEPER_TOKEN || "";
let pm = null;
try { pm = require("./pmamm.cjs"); } catch (e) { console.error("pm-AMM disabled:", e.message); }

// Market name on-chain: "<KALSHI_TICKER>|<short question>" so anyone can audit the resolution against Kalshi.
const tickerOf = (m) => m.name.split("|")[0];
const assetOfTicker = (t) => (String(t).startsWith(STANDING_EVENT + "-") ? "SOL" : Object.entries(SERIES).find(([, s]) => t.startsWith(s + "-"))?.[0] || null);
// One long-running market that outlives the daily ones: Kalshi's "SOL price on Jan 1, 2027" (same kind of question as the
// 5 pm contract: only the price at one moment counts). Opened by the keeper when no such market is open, so a buy works on any day.
const STANDING_EVENT = "KXSOLD26-27JAN0100";
const MARKET_SOL = 0.0279;
const shortQ = (asset, strike) => `${asset} >= ${strike >= 1000 ? Math.round(strike).toLocaleString("en-US") : (Math.round(strike * 100) / 100)} at 5pm ET`;

async function devnetMarkets() {
  if (!pm) return [];
  return cached("devnet", 20000, () => pm.listMarkets());
}

let resolving = null;
async function resolveDue() {
  if (!pm) return [];
  if (resolving) return resolving;
  resolving = (async () => {
    const done = [];
    const now = Date.now() / 1000;
    for (const m of await pm.listMarkets()) {
      if (m.resolved || m.endTs > now) continue;
      const k = await kalshiMarket(tickerOf(m)).catch(() => null);
      if (!k?.result) continue;
      try {
        const sig = await pm.resolveMarket(m.pda, k.result);
        done.push({ pda: m.pda, ticker: k.ticker, result: k.result, signature: sig });
      } catch (e) { console.error("resolve", m.pda, e.message); }
    }
    if (done.length) forget("devnet");
    return done;
  })().finally(() => { resolving = null; });
  return resolving;
}

const creating = new Map();
async function mirror(asset, ticker) {
  const lad = await ladder(asset);
  const m = lad.markets.find((x) => x.ticker === ticker);
  if (!m) throw Object.assign(new Error("that Kalshi contract is not in today's 5 pm ET ladder"), { status: 400 });
  const existing = (await devnetMarkets()).find((d) => tickerOf(d) === ticker);
  if (existing) {
    // Visitors trade the pool as it is; only the hourly keeper trades drifted pools back toward Kalshi's mid.
    return { ...existing, reused: true };
  }
  if (!m.quoted) throw Object.assign(new Error("Kalshi has no two-sided quote on that contract right now, so there is no price to open at"), { status: 400 });
  if (creating.has(ticker)) return creating.get(ticker);
  const bb = await pm.builderBalances().catch(() => null);
  if (bb && (bb.sol < 0.03 || bb.usdc < 55)) {
    // Out of devnet SOL for a new market: offer the nearest strike that is already open for the same 5 pm ET event.
    const ev = ticker.split("-").slice(0, 2).join("-"), k = (t) => Number(String(t).split("-T")[1] || NaN);
    const near = (await devnetMarkets()).filter((d) => !d.resolved && tickerOf(d).startsWith(ev + "-") && d.endTs - Date.now() / 1000 > 300)
      .sort((a, b) => Math.abs(k(tickerOf(a)) - k(ticker)) - Math.abs(k(tickerOf(b)) - k(ticker)))[0];
    if (near) return { ...near, reused: true, fallback: { asked: ticker, ticker: tickerOf(near), question: near.name.split("|")[1] || tickerOf(near) } };
    const sm = asset === "SOL" ? await standingMarket() : null;
    if (sm) return { ...sm, reused: true, fallback: { asked: ticker, ticker: tickerOf(sm), question: sm.name.split("|")[1] || tickerOf(sm), standing: true } };
    const last = (await devnetMarkets()).filter((d) => d.resolved && assetOfTicker(tickerOf(d)) === asset).sort((a, b) => b.endTs - a.endTs)[0];
    throw Object.assign(new Error("No devnet market is open for this contract today, and the demo's builder wallet is out of devnet SOL to open one (about 0.028 SOL per market). Solana's public devnet faucets no longer serve scripts, so this cannot top itself up."), { status: 503, extra: last ? { lastRun: { pda: last.pda, ticker: tickerOf(last), question: last.name.split("|")[1] || tickerOf(last), winner: last.winner, endTs: last.endTs } } : {} });
  }
  const name = `${ticker}|${shortQ(asset, m.strike)}`;
  const p = pm.createMarket({ name, endTs: Date.parse(lad.event.closes) / 1000, priceBps: m.mid * 10000, depositUsdc: bb && bb.usdc >= 300 ? 200 : 50 })
    .then((r) => { forget("devnet"); return { ...r, name, initialPriceBps: Math.max(100, Math.min(9900, Math.round(m.mid * 10000))), endTs: Date.parse(lad.event.closes) / 1000, resolved: false, winner: null, price: m.mid, reused: false }; })
    .finally(() => creating.delete(ticker));
  creating.set(ticker, p);
  return p;
}

async function standingMarket() {
  return (await devnetMarkets()).filter((d) => !d.resolved && tickerOf(d).startsWith(STANDING_EVENT + "-") && d.endTs - Date.now() / 1000 > 3600).sort((a, b) => b.endTs - a.endTs)[0] || null;
}
async function openStanding() {
  if (await standingMarket()) return null;
  const bb = await pm.builderBalances().catch(() => null);
  if (!bb || bb.sol < MARKET_SOL + 0.0005 || bb.usdc < 55) return { skipped: "builder holds " + (bb ? bb.sol.toFixed(4) : "?") + " devnet SOL; a market needs " + MARKET_SOL };
  const mk = (await getJson(`https://api.elections.kalshi.com/trade-api/v2/markets?event_ticker=${STANDING_EVENT}&limit=100`)).markets || [];
  const q = mk.map((m) => ({ ticker: m.ticker, strike: Number(m.floor_strike), bid: Number(m.yes_bid_dollars), ask: Number(m.yes_ask_dollars), close: Date.parse(m.close_time) / 1000 }))
    .filter((m) => m.bid > 0 && m.ask > 0 && m.ask < 1 && m.ask - m.bid <= 0.12).map((m) => ({ ...m, mid: (m.bid + m.ask) / 2 }))
    .sort((a, b) => Math.abs(a.mid - 0.5) - Math.abs(b.mid - 0.5));
  const m = q[0];
  if (!m) return { skipped: "no two-sided Kalshi quote on " + STANDING_EVENT };
  const name = `${m.ticker}|SOL >= ${Math.round(m.strike)} on Jan 1, 2027`;
  const r = await pm.createMarket({ name, endTs: m.close, priceBps: m.mid * 10000, depositUsdc: bb.usdc >= 300 ? 200 : 50 });
  forget("devnet");
  return { ...r, name, standing: true };
}

/** Keeper: resolve what is due, and mirror today's at-the-money contract for each asset. Called hourly by a GitHub Actions cron. */
async function keeper() {
  const resolved = await resolveDue();
  // Claim the builder's own tokens on resolved markets: that closes their token accounts and returns the rent (devnet SOL) for tomorrow's markets.
  const reclaimed = await pm.reclaim().catch((e) => ({ error: e.message }));
  // The pm-AMM faucet sometimes has devnet SOL to spare (one claim per wallet per hour); ask it when the builder runs low.
  let faucet = null;
  const b0 = await pm.builderBalances().catch(() => null);
  if (b0 && b0.sol < 0.06) faucet = await fetch("https://pm-amm-devnet.vercel.app/api/faucet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: b0.address, role: "builder" }), signal: AbortSignal.timeout(15000) }).then((r) => r.json()).catch((e) => ({ error: e.message }));
  const opened = [];
  // The long-running market comes first: it keeps the buy step working on days the wallet cannot afford a daily market.
  try { const s = await openStanding(); if (s) opened.push(s); } catch (e) { opened.push({ standing: true, error: e.message }); }
  const bS = await pm.builderBalances().catch(() => null);
  if (!(await standingMarket()) || (bS && bS.sol < 0.06)) return { resolved, reclaimed, faucet, opened, synced: await syncAll(), builder: bS, note: "daily markets wait until a long-running market is open and the wallet holds 0.06 devnet SOL" };
  for (const asset of Object.keys(SERIES)) {
    try {
      const c = await card(asset);
      const lad = c.ladder;
      if (!lad.event || Date.parse(lad.event.closes) / 1000 - Date.now() / 1000 < 1800) continue;
      const q = lad.markets.filter((x) => x.quoted && x.mid >= 0.2 && x.mid <= 0.8);
      if (!q.length) continue;
      const atm = q.reduce((b, x) => (Math.abs(x.strike - c.spot) < Math.abs(b.strike - c.spot) ? x : b));
      const mine = (await devnetMarkets()).filter((d) => tickerOf(d).startsWith(lad.event.ticker + "-"));
      if (mine.length) continue; // one keeper market per asset per day; visitors can open more
      opened.push(await mirror(asset, atm.ticker));
      forget("devnet");
      // Devnet SOL is scarce (public faucets are capped): when the wallet is low, SOL's market comes first and one a day is enough.
      const bb = await pm.builderBalances().catch(() => null);
      if (bb && bb.sol < 0.09) break;
    } catch (e) { opened.push({ asset, error: e.message }); }
  }
  return { resolved, reclaimed, faucet, opened, synced: await syncAll(), builder: await pm?.builderBalances().catch((e) => ({ error: e.message })) };
}

/** Keep every open pool within ~2¢ of Kalshi's mid. */
async function syncAll() {
  const synced = [];
  const bb = await pm?.builderBalances().catch(() => null);
  if (bb && bb.sol < 0.0003) return [{ skipped: "builder wallet too low on devnet SOL for keeper trades" }];
  for (const d of await devnetMarkets()) {
    if (d.resolved || d.endTs - Date.now() / 1000 < 600) continue;
    const asset = assetOfTicker(tickerOf(d)); if (!asset) continue;
    try {
      const km = tickerOf(d).startsWith(STANDING_EVENT + "-") ? await kalshiMarket(tickerOf(d)) : (await ladder(asset)).markets.find((x) => x.ticker === tickerOf(d));
      if (!km?.quoted || Math.abs(d.price - km.mid) <= 0.02) continue;
      // Trades cost only the fee once the builder holds this market's YES/NO accounts; opening them costs rent, so skip when SOL is short.
      if (bb && bb.sol < 0.0045 && !(await pm.atasExist(d.pda).catch(() => false))) { synced.push({ pda: d.pda, skipped: "no token accounts and SOL is short" }); continue; }
      synced.push(await pm.syncPrice(d.pda, km.mid));
    } catch (e) { synced.push({ pda: d.pda, error: e.message }); }
  }
  if (synced.length) forget("devnet");
  return synced;
}

async function marketsView() {
  const ms = await devnetMarkets();
  const now = Date.now() / 1000;
  return Promise.all(ms.map(async (m) => {
    const ticker = tickerOf(m), asset = assetOfTicker(ticker);
    const out = { ...m, ticker, asset, question: m.name.split("|")[1] || m.name };
    if (m.endTs <= now) {
      const [k, cb, rtx] = await Promise.all([
        kalshiMarket(ticker).catch(() => null),
        asset ? coinbaseAt(asset, m.endTs).catch(() => null) : null,
        m.resolved ? cached("rtx:" + m.pda, 3600000, () => pm.resolveTx(m.pda, m.endTs)).catch(() => null) : null,
      ]);
      Object.assign(out, { kalshi: k, coinbase5pm: cb, resolveSig: rtx?.sig || null, resolvedAt: rtx?.time || null, matchesKalshi: m.resolved && k?.result ? m.winner === k.result : null });
    }
    return out;
  }));
}

/** A small card a venue or wallet can drop next to a position: <iframe src="/embed?wallet=..." width="360" height="420">. */
const escH = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
async function embed(wallet) {
  let body;
  try {
    const v = await positionsOf(wallet);
    const pct = (x) => (x < 0.01 ? "under 1%" : Math.round(x * 100) + "%");
    const money = (x) => "$" + Math.round(x).toLocaleString("en-US");
    const price = (x) => "$" + (x >= 1000 ? Math.round(x).toLocaleString("en-US") : x.toFixed(2));
    body = v.positions.length ? v.positions.map((p) => '<div class="p"><div class="h">' + escH(p.asset) + " " + escH(p.side) + (p.sizeUsd ? " · " + money(p.sizeUsd) : "") + " · " + escH(p.venue) + '</div>' +
      (p.liq ? '<div class="o' + (p.odds >= 0.05 ? " r" : "") + '">' + pct(p.odds) + '</div><div class="s">chance of liquidation before 5 pm ET · liquidated at ' + price(p.liq) + " (" + Math.abs(p.distancePct).toFixed(1) + "% away)" + (Math.abs(p.distancePct) < 5 ? "; this close is like over 20× leverage, where the odds were never back-tested" : "") + "</div>" : '<div class="o">none</div><div class="s">no liquidation price on ' + escH(p.venue) + "</div>") + "</div>").join("")
      : '<div class="s">No open SOL, ETH or BTC perp on Jupiter Perps or Phoenix for this wallet.</div>';
  } catch (e) { body = '<div class="s">' + escH(e.message) + "</div>"; }
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Capped</title><style>body{margin:0;font:14px/1.35 system-ui,sans-serif;background:#f5f3ee;color:#1a1a1a}.w{padding:12px}.p{background:#fff;border-radius:10px;padding:10px 12px;margin-bottom:8px}.h{font-weight:600}.o{font-size:30px;font-weight:700;margin:2px 0}.r{color:#b3261e}.s{color:#555;font-size:12px}a{color:#1a5f3f}</style><div class="w">' + body +
    '<div class="s">Live from Solana mainnet. <a href="https://hk-perps-and-prediction-m.fly.dev/?wallet=' + encodeURIComponent(wallet) + '" target="_blank" rel="noopener">Capped: the full card and the capped version</a></div></div>';
}

const demoLog = new Map();
async function demoBuy(b, ip) {
  if (!pm) throw new Error("devnet disabled");
  const side = b.side === "no" ? "no" : b.side === "yes" ? "yes" : null, usdc = Number(b.usdc);
  if (!side || ![2, 5, 10].includes(usdc)) throw Object.assign(new Error("side must be yes or no, size 2, 5 or 10 mUSDC"), { status: 400 });
  const m = (await devnetMarkets()).find((d) => d.pda === String(b.pda || ""));
  if (!m || m.resolved || m.endTs - Date.now() / 1000 < 300) throw Object.assign(new Error("that market is not open for trading"), { status: 400 });
  const hr = Date.now() - 3600000, mine = (demoLog.get(ip) || []).filter((t) => t > hr), all = [...demoLog.values()].flat().filter((t) => t > hr).length;
  if (mine.length >= 6 || all >= 120) throw Object.assign(new Error("Enough test buys from here for this hour; try again later."), { status: 429 });
  demoLog.set(ip, [...mine, Date.now()]);
  const r = await pm.demoBuy(m.pda, side, usdc);
  forget("devnet");
  return r;
}

const fundLog = new Map();
async function fundVisitor(wallet, ip) {
  if (!pm) throw new Error("devnet disabled");
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) throw Object.assign(new Error("not a Solana address"), { status: 400 });
  const key = wallet + "|" + ip, last = fundLog.get(key) || 0;
  if (Date.now() - last < 3600000) throw Object.assign(new Error("this test wallet was topped up in the last hour"), { status: 429 });
  const b = await pm.balancesOf(wallet);
  if (b.usdc >= 10 && b.sol >= 0.003) return { funded: false, reason: "already has test funds", balances: b };
  const bb = await pm.builderBalances().catch(() => null);
  // Devnet SOL is scarce: fund test wallets only while a market is open to trade, so the wallet keeps enough to open the next one.
  if (!(await devnetMarkets()).some((d) => !d.resolved && d.endTs - Date.now() / 1000 > 300)) throw Object.assign(new Error("No devnet market is open to trade right now, so the demo is not handing out test funds. Every market already opened, traded and resolved is on the On Solana page, with its transactions."), { status: 503 });
  if (bb && (bb.sol < 0.006 || bb.usdc < 30)) throw Object.assign(new Error("The public pm-AMM faucet and the demo's builder wallet are both out of devnet SOL right now (Solana's public devnet faucets no longer serve scripts). Every market already opened, traded and resolved is on the On Solana page, with its transactions."), { status: 503 });
  fundLog.set(key, Date.now());
  const sig = await pm.fund(wallet, { sol: b.sol < 0.003 ? 0.0045 : 0, usdc: b.usdc < 10 ? 25 : 0.000001 });
  return { funded: true, signature: sig, balances: await pm.balancesOf(wallet) };
}

function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "content-type": type, "cache-control": type === "application/json" ? "no-store" : "public, max-age=300" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}
async function readBody(req) {
  let s = ""; for await (const c of req) { s += c; if (s.length > 10000) throw Object.assign(new Error("body too large"), { status: 413 }); }
  try { return s ? JSON.parse(s) : {}; } catch { throw Object.assign(new Error("bad JSON"), { status: 400 }); }
}
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".mp4": "video/mp4", ".ico": "image/x-icon", ".woff2": "font/woff2", ".txt": "text/plain" };
const tokenOk = (t) => KEEPER_TOKEN && t && t.length === KEEPER_TOKEN.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(KEEPER_TOKEN));

function serveVideo(req, res, p) {
  const st = fs.statSync(p), range = req.headers.range;
  if (range) {
    const [a, b] = range.replace("bytes=", "").split("-");
    const start = Number(a) || 0, end = b ? Number(b) : st.size - 1;
    res.writeHead(206, { "content-type": "video/mp4", "content-range": `bytes ${start}-${end}/${st.size}`, "accept-ranges": "bytes", "content-length": end - start + 1 });
    return fs.createReadStream(p, { start, end }).on("error", () => res.destroy()).pipe(res);
  }
  res.writeHead(200, { "content-type": "video/mp4", "content-length": st.size, "accept-ranges": "bytes" });
  fs.createReadStream(p).on("error", () => res.destroy()).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const ip = String(req.headers["fly-client-ip"] || req.socket.remoteAddress || "");
  try {
    // Solana Actions (Blink): "your liquidation odds before 5 pm ET" from any Blink client (dial.to, wallets, X).
    if (url.pathname === "/actions.json" || url.pathname.startsWith("/api/actions/")) {
      const H = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,POST,PUT,OPTIONS", "access-control-allow-headers": "Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Action-Version, X-Blockchain-Ids", "access-control-expose-headers": "X-Action-Version, X-Blockchain-Ids", "x-action-version": "2.4", "x-blockchain-ids": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "content-type": "application/json", "cache-control": "no-store" };
      const out = (code, b) => { res.writeHead(code, H); res.end(JSON.stringify(b)); };
      if (req.method === "OPTIONS") return out(200, {});
      if (url.pathname === "/actions.json") return out(200, { rules: [{ pathPattern: "/api/actions/**", apiPath: "/api/actions/**" }] });
      if (url.pathname !== "/api/actions/odds") return out(404, { message: "not found" });
      const base = "https://" + (req.headers["x-forwarded-host"] || req.headers.host || "hk-perps-and-prediction-m.fly.dev");
      const icon = base + "/blink.png";
      if (req.method === "GET") return out(200, { type: "action", icon, title: "Capped: your liquidation odds before 5 pm ET", label: "Check my positions",
        description: "Every SOL, ETH and BTC perp a wallet holds on Jupiter Perps or Phoenix, the venue's own liquidation price, and the chance it is liquidated before 5 pm ET. Read-only: nothing to sign.",
        links: { actions: [{ type: "post", label: "Check my positions", href: "/api/actions/odds" }, { type: "post", label: "Check", href: "/api/actions/odds?wallet={wallet}", parameters: [{ name: "wallet", label: "or any Solana wallet address", required: true }] }] } });
      if (req.method === "POST") {
        const b = await readBody(req).catch(() => ({}));
        const w = String(url.searchParams.get("wallet") || b.account || "").trim();
        let v; try { v = await positionsOf(w); } catch (e) { return out(400, { message: e.message }); }
        const pct = (x) => (x < 0.01 ? "under 1%" : Math.round(x * 100) + "%");
        const lines = v.positions.map((p) => p.asset + " " + p.side + (p.sizeUsd ? " $" + Math.round(p.sizeUsd).toLocaleString("en-US") : "") + " on " + p.venue + ": " + (p.liq ? pct(p.odds) + " (liquidated at $" + (p.liq >= 1000 ? Math.round(p.liq).toLocaleString("en-US") : p.liq.toFixed(2)) + ", " + Math.abs(p.distancePct).toFixed(1) + "% away" + (Math.abs(p.distancePct) < 5 ? "; this close is like over 20× leverage, where the odds were never back-tested" : "") + ")" : "no liquidation price"));
        const top = v.positions.find((p) => p.liq);
        return out(200, { type: "post", message: lines.length ? lines.join("; ") : "No open SOL, ETH or BTC perp on Jupiter Perps or Phoenix.",
          links: { next: { type: "inline", action: { type: "completed", icon, label: "Done",
            title: top ? top.asset + " " + top.side + " on " + top.venue + ": " + pct(top.odds) + " chance of liquidation before 5 pm ET" : lines.length ? "No liquidation price on these positions" : "No open SOL, ETH or BTC perps",
            description: (lines.length ? lines.join(". ") + ". " : "") + "Full card, recent liquidations and the capped version: " + base + "/?wallet=" + encodeURIComponent(w) } } } });
      }
      return out(405, { message: "use GET or POST" });
    }
    const getOnly = ["/api/card", "/api/numbers", "/api/markets", "/api/health", "/api/positions", "/api/live", "/api/featured"], postOnly = ["/api/mirror", "/api/fund", "/api/keeper", "/api/demo-buy"];
    if (postOnly.includes(url.pathname) && req.method !== "POST") return send(res, 405, { error: "use POST" });
    if (getOnly.includes(url.pathname) && req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "use GET" });
    if (url.pathname === "/api/card") {
      const qa = [...url.searchParams].find(([k]) => k.toLowerCase() === "asset")?.[1];
      if (!qa) return send(res, 400, { error: "add ?asset=SOL, BTC or ETH" });
      return send(res, 200, await card(assetOf(qa)));
    }
    if (url.pathname === "/api/numbers" || url.pathname === "/numbers.json") return send(res, 200, NUMBERS);
    if (url.pathname === "/api/positions") return send(res, 200, await positionsOf(String(url.searchParams.get("wallet") || "").trim()));
    if (url.pathname === "/api/live") return send(res, 200, await liveData());
    if (url.pathname === "/api/featured") return send(res, 200, await featured());
    if (url.pathname === "/api/markets") { resolveDue().catch((e) => console.error("resolve", e.message)); return send(res, 200, { markets: await marketsView(), programId: pm?.PROGRAM_ID, usdcMint: pm?.USDC_MINT, builder: pm ? await cached("bb", 60000, () => pm.builderBalances()).catch(() => null) : null, marketCostSol: 0.0278 }); }
    if (url.pathname === "/api/mirror" && req.method === "POST") {
      if (!pm) throw new Error("devnet disabled");
      const b = await readBody(req);
      if (!b.ticker) return send(res, 400, { error: "add a Kalshi ticker, like {\"asset\":\"SOL\",\"ticker\":\"KXSOLD-...\"}" });
      return send(res, 200, await mirror(assetOf(b.asset), String(b.ticker || "")));
    }
    if (url.pathname === "/api/demo-buy" && req.method === "POST") { const b = await readBody(req); return send(res, 200, await demoBuy(b, ip)); }
    if (url.pathname === "/api/fund" && req.method === "POST") { const b = await readBody(req); return send(res, 200, await fundVisitor(String(b.wallet || ""), ip).catch((e) => { if (e.status === 503 || e.status === 429) return { funded: false, error: e.message }; throw e; })); }
    if (url.pathname === "/api/keeper" && req.method === "POST") {
      if (!tokenOk(String(req.headers["x-keeper-token"] || ""))) return send(res, 401, { error: "keeper token required" });
      return send(res, 200, await keeper());
    }
    if (url.pathname === "/api/health") return send(res, 200, { ok: true });
    if (url.pathname === "/embed") return send(res, 200, await embed(String(url.searchParams.get("wallet") || "").trim()), "text/html; charset=utf-8");
    if (url.pathname.startsWith("/api/")) return send(res, 404, { error: "not found" });
    if (url.pathname === "/video" || url.pathname === "/video.mp4") {
      const v = path.join(ROOT, "video", "capped.mp4");
      if (fs.existsSync(v)) return serveVideo(req, res, v);
    }
    if (url.pathname === "/tech-video" && !/video\//.test(String(req.headers.accept || "")) && /text\/html/.test(String(req.headers.accept || ""))) {
      return send(res, 200, '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Capped: technical video</title><style>body{margin:0;background:#111;color:#eee;font:15px/1.4 system-ui,sans-serif}main{max-width:1100px;margin:0 auto;padding:16px}video{width:100%;border-radius:8px;background:#000}a{color:#9fd3b5}</style><main><h1 style="font-size:20px;margin:0 0 10px">Capped: technical video</h1><video controls playsinline preload="metadata" src="/tech-video.mp4"></video><p><a href="/">Open Capped</a> · <a href="/proof">Proof</a> · <a href="https://github.com/ToukoUrsin/capped">Source</a></p></main>', "text/html; charset=utf-8");
    }
    if (url.pathname === "/tech-video" || url.pathname === "/tech-video.mp4") {
      const v = path.join(ROOT, "video", "capped-tech.mp4");
      if (fs.existsSync(v)) return serveVideo(req, res, v);
    }
    let p = path.normalize(path.join(DIST, decodeURIComponent(url.pathname)));
    if (!p.startsWith(DIST)) return send(res, 403, "forbidden", "text/plain");
    let status = 200;
    if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) {
      if (!["/", "/markets", "/proof", "/wall", "/live"].includes(url.pathname.replace(/\/+$/, "") || "/")) status = 404;
      p = path.join(DIST, "index.html");
    }
    const ext = path.extname(p);
    res.writeHead(status, { "content-type": MIME[ext] || "application/octet-stream", "cache-control": p.includes("/assets/") ? "public, max-age=31536000, immutable" : "no-cache" });
    fs.createReadStream(p).on("error", () => res.destroy()).pipe(res);
  } catch (e) {
    console.error(req.url, e.message);
    send(res, e.status || 502, { error: e.message, ...(e.extra || {}) });
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(Number(process.env.PORT || 8080), "0.0.0.0", () => console.log("listening", process.env.PORT || 8080));
}
