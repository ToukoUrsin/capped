// Reads every pm-AMM market the builder wallet opened on devnet, checks each resolution against Kalshi's
// official result, counts transactions, writes data/onchain.json (feeds numbers.json).
import fs from "node:fs";
import { createRequire } from "node:module";
import { kalshiMarket } from "../server/card.mjs";
const require = createRequire(import.meta.url);
process.env.PMAMM_DEVNET_BUILDER_ADDRESS ||= "8W3JiEhCsnao1T1r7KwiArzwjxBp4TMy7tBy6R9NaWZX";
const pm = require("../server/pmamm.cjs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ms = await pm.listMarkets();
const rows = [];
for (const m of ms) {
  const ticker = m.name.split("|")[0];
  const k = await kalshiMarket(ticker).catch(() => null);
  const txs = await pm.txCount(m.pda).catch(() => null); await sleep(300);
  const rtx = m.resolved ? await pm.resolveTx(m.pda, m.endTs).catch(() => null) : null; await sleep(300);
  rows.push({ pda: m.pda, ticker, question: m.name.split("|")[1], seed_bps: m.initialPriceBps, end: new Date(m.endTs * 1000).toISOString(), resolved: m.resolved, winner: m.winner, kalshi: k?.result || null, kalshi_settle: k?.settle ?? null, matches: m.resolved && k?.result ? m.winner === k.result : null, transactions: txs, resolve_tx: rtx });
}
const out = { at: new Date().toISOString(), program: pm.PROGRAM_ID, builder: process.env.PMAMM_DEVNET_BUILDER_ADDRESS,
  markets: rows.length, resolved: rows.filter((r) => r.resolved).length, matches: rows.filter((r) => r.matches).length,
  transactions: rows.reduce((s, r) => s + (r.transactions || 0), 0), rows };
fs.writeFileSync(new URL("../data/onchain.json", import.meta.url), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ ...out, rows: rows.length }, null, 1));
