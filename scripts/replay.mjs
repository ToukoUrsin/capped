// Builds real replays of past days where a 20x perp was liquidated but the trader was right at 5 pm ET.
// Inputs: numbers.json right_but_liquidated_examples_sol (from data/stats_card.py), Coinbase 1-minute candles, Kalshi markets + 1-minute candlesticks.
// Output: data/derived/replays.json (numbers.py copies it into numbers.json) and web/public/replays.json (the app's Replay).
import fs from "node:fs";
const KAL = "https://api.elections.kalshi.com/trade-api/v2";
const j = async (u) => { for (let i = 0; i < 4; i++) { const r = await fetch(u, { headers: { "user-agent": "capped-replay/1.0" } }); if (r.ok) return r.json(); await new Promise((s) => setTimeout(s, 1500 * (i + 1))); } throw new Error("fetch failed " + u); };
const nums = JSON.parse(fs.readFileSync("numbers.json", "utf8"));
const STAKE = 100;
const out = [];
for (const ex of nums.right_but_liquidated_examples_sol) {
  const ev = (await j(`${KAL}/events/${ex.event}`)).event || {};
  const mk = (await j(`${KAL}/markets?event_ticker=${ex.event}&limit=300`)).markets.filter((m) => m.floor_strike != null && m.cap_strike == null);
  const end = Date.parse(mk[0].expiration_time || mk[0].close_time) / 1000; // 5 pm ET close
  const start = end - ex.h * 3600;
  // Coinbase 1-minute candles start..end (300 per request)
  const rows = [];
  for (let a = start; a < end; a += 300 * 60) {
    const b = Math.min(end, a + 300 * 60);
    rows.push(...(await j(`https://api.exchange.coinbase.com/products/SOL-USD/candles?granularity=60&start=${new Date(a * 1000).toISOString()}&end=${new Date(b * 1000).toISOString()}`)));
  }
  const by = new Map(rows.map((r) => [r[0], r])); const cs = [...by.values()].filter((r) => r[0] >= start && r[0] < end).sort((x, y) => x[0] - y[0]);
  const S = ex.S, B = ex.B, long = ex.side === "long";
  const hit = cs.find((r) => (long ? r[1] <= B : r[2] >= B));
  // Contract the app would show: quoted strike nearest the price at the start (mid 0.08-0.92), long buys YES at the ask, short buys NO at 1 - bid
  const quotes = [];
  for (const m of mk) {
    const k = Number(m.floor_strike);
    if (Math.abs(k - S) / S > 0.04) continue;
    const c = (await j(`${KAL}/series/${ex.event.split("-")[0]}/markets/${m.ticker}/candlesticks?start_ts=${start - 600}&end_ts=${start + 60}&period_interval=1`)).candlesticks || [];
    const last = c.filter((x) => x.end_period_ts <= start + 60).pop();
    if (!last) continue;
    const bid = Number(last.yes_bid.close_dollars), ask = Number(last.yes_ask.close_dollars);
    if (!(bid > 0 && ask > 0 && ask < 1 && ask - bid <= 0.12)) continue;
    const mid = (bid + ask) / 2; if (mid < 0.08 || mid > 0.92) continue;
    quotes.push({ ticker: m.ticker, strike: k, bid, ask, result: m.result, settle: Number(m.expiration_value) });
  }
  const q = quotes.sort((x, y) => Math.abs(x.strike - S) - Math.abs(y.strike - S))[0];
  if (!q || !hit) { console.error("skip", ex.event, !!q, !!hit); continue; }
  const price = long ? q.ask : 1 - q.bid, buy = long ? "yes" : "no", won = q.result === buy;
  const r5 = (x) => Math.round(x * 100) / 100;
  out.push({
    asset: "SOL", event: ex.event, title: ev.title || null, side: ex.side, leverage: ex.L, stake: STAKE,
    start, end, entry: S, liq: Math.round(B * 10000) / 10000, liquidated_at: hit[0], liquidated_px: long ? hit[1] : hit[2],
    close_5pm_coinbase: ex.S_T, kalshi_settle: q.settle,
    contract: { ticker: q.ticker, strike: q.strike, buy, price: r5(price), result: q.result, won, payout: won ? r5(STAKE / price) : 0 },
    perp_pnl: -STAKE, capped_pnl: won ? r5(STAKE / price - STAKE) : -STAKE,
    path: cs.filter((r, i) => i % 2 === 0 || r[0] === hit[0]).map((r) => [r[0], r[4], r[1], r[2]]),
  });
  console.error("ok", ex.event, q.ticker, price, won);
}
fs.mkdirSync("data/derived", { recursive: true });
fs.writeFileSync("data/derived/replays.json", JSON.stringify(out.map(({ path, ...r }) => r), null, 1));
fs.writeFileSync("web/public/replays.json", JSON.stringify(out));
console.log(JSON.stringify(out.map(({ path, ...r }) => r), null, 1));
