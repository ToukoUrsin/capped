// Real positions from Solana perp venues, read live: Jupiter Perps (perps-api.jup.ag, positions are on-chain accounts of
// program PERPHjGBq...) and Phoenix perps (perp-api.phoenix.trade trader state, Phoenix's own liquidation price per position).
import { card, getJson, cached } from "./card.mjs";
import { liqOdds, next5pmET } from "./odds.mjs";

const JUP = "https://perps-api.jup.ag/v1", PHX = "https://perp-api.phoenix.trade";
export const isAddress = (a) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(a || ""));

async function market(asset) {
  const c = await card(asset);
  return { spot: c.spot, rv: c.rv, spotAt: c.spotAt };
}

function withOdds(p, m, nowTs, endTs) {
  // The venue's own mark price when it gives one (Jupiter liquidates on its oracle price), else Coinbase spot.
  const S = p.mark > 0 ? p.mark : m.spot;
  const o = p.liq ? liqOdds({ S, liq: p.liq, side: p.side, s: m.rv, nowTs, endTs }) : { card: 0, raw: 0 };
  return { ...p, odds: +o.card.toFixed(5), spot: S, priceSource: p.mark > 0 ? p.venue + " mark price" : "Coinbase", distancePct: p.liq ? +((p.liq / S - 1) * 100).toFixed(2) : null };
}

export async function jupiterPositions(wallet) {
  const j = await cached("jup:" + wallet, 20000, () => getJson(`${JUP}/positions?walletAddress=${wallet}`));
  return (j.dataList || []).filter((p) => ["SOL", "ETH", "BTC"].includes(symOf(p))).map((p) => ({
    venue: "Jupiter Perps", venueKey: "jupiter", asset: symOf(p), side: p.side, position: p.positionPubkey,
    sizeUsd: Number(p.size), collateralUsd: Number(p.collateral), leverage: Number(p.leverage), entry: Number(p.entryPrice),
    mark: Number(p.markPrice), liq: Number(p.liquidationPrice) || null, pnlUsd: Number(p.pnlAfterFeesUsd), openedAt: p.createdTime,
    liqSource: "Jupiter's own liquidation price (perps-api.jup.ag)",
  }));
}
const MINT = { So11111111111111111111111111111111111111112: "SOL", "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": "ETH", "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh": "BTC" };
const symOf = (p) => MINT[p.marketMint] || (p.asset === "WBTC" ? "BTC" : p.asset);

async function phxMarkets() {
  return cached("phx:markets", 600000, async () => {
    const ex = await getJson(`${PHX}/v1/view/exchange/markets`);
    return Object.fromEntries(ex.filter((m) => ["SOL", "BTC", "ETH"].includes(m.symbol)).map((m) => [m.symbol, { baseLotsDecimals: m.baseLotsDecimals, maxLeverage: m.leverageTiers?.[0]?.maxLeverage, maintenanceOfInitial: m.riskFactors?.maintenance, marketPubkey: m.marketPubkey }]));
  }, 3600000);
}

export async function phoenixPositions(wallet) {
  const [mk, st] = await Promise.all([phxMarkets(), cached("phx:" + wallet, 20000, () => getJson(`${PHX}/v1/trader/state/${wallet}`).catch((e) => (/ 404$/.test(e.message) ? null : Promise.reject(e))))]);
  const out = [];
  for (const sub of st?.snapshot?.subaccounts || []) {
    for (const pos of sub.positions || []) {
      if (!mk[pos.symbol]) continue;
      const lots = Number(pos.basePositionLots); if (!lots) continue;
      const qty = Math.abs(lots) / 10 ** mk[pos.symbol].baseLotsDecimals, liq = Number(sub.margin?.positions?.[pos.symbol]?.liquidationPrice?.ui);
      const pv = Math.abs(Number(sub.margin?.positions?.[pos.symbol]?.positionValue?.ui) || 0), equity = Number(sub.margin?.portfolioValue?.ui) || null;
      out.push({
        venue: "Phoenix", venueKey: "phoenix", asset: pos.symbol, side: lots > 0 ? "long" : "short", position: wallet + "#" + sub.subaccountIndex,
        sizeUsd: pv || null, collateralUsd: equity, leverage: pv && equity ? +(pv / equity).toFixed(2) : null, entry: Number(pos.entryPriceUsd), qty,
        liq: liq > 0 ? liq : null, riskState: sub.margin?.riskState, crossMargin: sub.subaccountIndex === 0,
        liqSource: liq > 0 ? "Phoenix's own liquidation price (perp-api.phoenix.trade trader state)" : "Phoenix shows no liquidation price: the account's collateral covers this position",
      });
    }
  }
  return out;
}

/** This wallet's Jupiter Perps liquidations in the last 7 days (Jupiter's own Liquidation orders, each with its transaction). */
export async function jupiterLiquidations(wallet) {
  const since = Math.floor(Date.now() / 1000) - 7 * 86400;
  const j = await cached("jupliq:" + wallet, 60000, () => getJson(`${JUP}/trades?walletAddress=${wallet}&createdAtAfter=${since}&end=50`));
  return (j.dataList || []).filter((t) => t.orderType === "Liquidation").slice(0, 5).map((t) => ({ asset: (t.positionName || "").split("-")[0] || MINT[t.mint] || "?", side: t.side, sizeUsd: Math.abs(Number(t.size)) || null, price: Number(t.price) || null, pnlUsd: t.pnl != null ? Number(t.pnl) : null, time: t.createdTime, tx: t.txHash }));
}

/** Every SOL/ETH/BTC position this wallet holds on Jupiter Perps and Phoenix, each with the card's chance of liquidation before 5 pm ET. */
export async function positionsOf(wallet) {
  if (!isAddress(wallet)) throw Object.assign(new Error("That is not a Solana address. Paste a wallet address (32-44 letters and digits)."), { status: 400 });
  const nowTs = Date.now() / 1000, endTs = next5pmET(nowTs);
  const [jr, pr, lr] = await Promise.allSettled([jupiterPositions(wallet), phoenixPositions(wallet), jupiterLiquidations(wallet)]);
  const ps = [...(jr.status === "fulfilled" ? jr.value : []), ...(pr.status === "fulfilled" ? pr.value : [])];
  const mk = Object.fromEntries(await Promise.all([...new Set(ps.map((p) => p.asset))].map(async (a) => [a, await market(a)])));
  return {
    wallet, at: new Date().toISOString(), end: new Date(endTs * 1000).toISOString(), hoursLeft: +((endTs - nowTs) / 3600).toFixed(2),
    positions: ps.map((p) => withOdds(p, mk[p.asset], nowTs, endTs)).sort((a, b) => b.odds - a.odds),
    recentLiquidations: lr.status === "fulfilled" ? lr.value : [],
    venues: { jupiter: jr.status === "fulfilled" ? "ok" : "unavailable: " + jr.reason?.message, phoenix: pr.status === "fulfilled" ? "ok" : "unavailable: " + pr.reason?.message },
  };
}
