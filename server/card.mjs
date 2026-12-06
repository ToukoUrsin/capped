// Live inputs for the risk card: Coinbase 1-minute prices (last 24 h) and the Kalshi 5 pm ET ladder.
const KALSHI = "https://api.elections.kalshi.com/trade-api/v2";
export const SERIES = { SOL: "KXSOLD", BTC: "KXBTCD", ETH: "KXETHD" };
const COINBASE = { SOL: "SOL-USD", BTC: "BTC-USD", ETH: "ETH-USD" };

const cache = new Map();
export async function cached(key, ms, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ms) return hit.v;
  if (hit && hit.p) return hit.p;
  const p = fn().then((v) => { cache.set(key, { t: Date.now(), v }); return v; }).catch((e) => { if (hit) cache.set(key, hit); else cache.delete(key); throw e; });
  cache.set(key, { ...(hit || { t: 0 }), p });
  return p;
}
export const forget = (key) => cache.delete(key);

export async function getJson(url, tries = 2) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { "user-agent": "capped-demo/1.0", accept: "application/json" }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`${new URL(url).host} ${r.status}`);
      return await r.json();
    } catch (e) { if (i + 1 >= tries) throw e; await new Promise((s) => setTimeout(s, 400)); }
  }
}

export function assetOf(a) {
  const k = String(a || "SOL").toUpperCase();
  if (!SERIES[k]) throw Object.assign(new Error("asset must be SOL, BTC or ETH"), { status: 400 });
  return k;
}

/** 1-minute candles for the last 24 h: [[t, low, high, open, close, vol], ...] ascending. */
async function minutes(asset) {
  return cached("min:" + asset, 55000, async () => {
    const now = Math.floor(Date.now() / 60000) * 60;
    const parts = [];
    for (let k = 0; k < 5; k++) {
      const end = now - k * 300 * 60, start = end - 300 * 60;
      parts.push(getJson(`https://api.exchange.coinbase.com/products/${COINBASE[asset]}/candles?granularity=60&start=${new Date(start * 1000).toISOString()}&end=${new Date(end * 1000).toISOString()}`));
    }
    const rows = (await Promise.all(parts)).flat();
    const by = new Map(rows.map((r) => [r[0], r]));
    return [...by.values()].filter((r) => r[0] > now - 86400).sort((a, b) => a[0] - b[0]);
  });
}

/** Trailing 24 h realised volatility of 1-minute log returns, annualised (same as data/evaluate.py). */
export function realisedVol(rows) {
  const xs = [];
  for (let i = 1; i < rows.length; i++) if (rows[i][0] - rows[i - 1][0] === 60) xs.push(Math.log(rows[i][4] / rows[i - 1][4]));
  if (xs.length < 200) return null;
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length) * Math.sqrt(525600);
}

function is5pmET(iso) {
  const ny = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "numeric", hour12: false }).format(new Date(iso));
  return ny === "17:00";
}

export async function ladder(asset) {
  const series = SERIES[asset];
  return cached("ladder:" + asset, 15000, async () => {
    const evs = (await getJson(`${KALSHI}/events?series_ticker=${series}&status=open&limit=100`)).events || [];
    const now = Date.now();
    const ev = evs.filter((e) => is5pmET(e.strike_date) && Date.parse(e.strike_date) > now + 60000)
      .sort((x, y) => Date.parse(x.strike_date) - Date.parse(y.strike_date))[0];
    if (!ev) return { asset, series, event: null, markets: [] };
    const mk = await getJson(`${KALSHI}/markets?event_ticker=${ev.event_ticker}&limit=500`);
    const markets = (mk.markets || [])
      .filter((m) => m.floor_strike != null && m.cap_strike == null)
      .map((m) => {
        const bid = Number(m.yes_bid_dollars), ask = Number(m.yes_ask_dollars);
        const quoted = bid > 0 && ask > 0 && ask < 1 && ask - bid <= 0.12;
        return { ticker: m.ticker, strike: Number(m.floor_strike), bid, ask, mid: quoted ? (bid + ask) / 2 : null, quoted, volume: Number(m.volume_fp || m.volume || 0), rules: m.rules_primary };
      })
      .sort((x, y) => x.strike - y.strike);
    return { asset, series, event: { ticker: ev.event_ticker, title: ev.title, closes: ev.strike_date, url: `https://kalshi.com/markets/${series.toLowerCase()}` }, markets };
  });
}

export async function card(asset) {
  const [rows, lad] = await Promise.all([minutes(asset), ladder(asset)]);
  if (!rows.length) throw Object.assign(new Error("Coinbase returned no prices"), { status: 502 });
  const last = rows[rows.length - 1];
  const path = rows.filter((r, i) => i === rows.length - 1 || r[0] % 300 === 0).map((r) => [r[0], r[4]]);
  return { asset, spot: last[4], spotAt: new Date(last[0] * 1000 + 60000).toISOString(), rv: realisedVol(rows), nMinutes: rows.length, path, ladder: lad, fetchedAt: new Date().toISOString() };
}

/** Kalshi market: official result (null while open) + strike + settlement value. */
export async function kalshiMarket(ticker) {
  return cached("km:" + ticker, 60000, async () => {
    const m = (await getJson(`${KALSHI}/markets/${ticker}`)).market;
    return { ticker, strike: m.floor_strike != null ? Number(m.floor_strike) : null, result: m.result === "yes" || m.result === "no" ? m.result : null, settle: m.expiration_value ? Number(m.expiration_value) : null, status: m.status, close: m.close_time || m.expiration_time };
  });
}

/** Coinbase 1-minute close for the minute that ends at ts (second, independent look at the 5 pm ET level). */
export async function coinbaseAt(asset, ts) {
  return cached(`cb:${asset}:${ts}`, 86400000, async () => {
    const rows = await getJson(`https://api.exchange.coinbase.com/products/${COINBASE[asset]}/candles?granularity=60&start=${new Date((ts - 300) * 1000).toISOString()}&end=${new Date(ts * 1000).toISOString()}`);
    const r = rows.filter((x) => x[0] < ts).sort((a, b) => b[0] - a[0])[0];
    return r ? r[4] : null;
  });
}
