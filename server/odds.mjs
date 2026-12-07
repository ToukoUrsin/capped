// The tested card, server side (same formulas as web/src/math.ts and data/evaluate.py):
// chance the price touches a liquidation price before 5 pm ET (driftless GBM barrier, 24 h realised vol of 1-minute Coinbase closes),
// then the Platt recalibration fit on Jan-May 2026 and tested on Jun 1 - Dec 5 2026.
const N = (x) => 0.5 * (1 + erf(x / Math.SQRT2));
function erf(x) {
  const s = Math.sign(x); x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
}
export function pTouch(S, B, s, tau) {
  if (!(B > 0) || s <= 0 || tau <= 0) return 0;
  const nu = -0.5 * s * s, x = Math.log(B / S), st = s * Math.sqrt(tau);
  const p = B < S
    ? N((x - nu * tau) / st) + Math.exp((2 * nu * x) / (s * s)) * N((x + nu * tau) / st)
    : N((-x + nu * tau) / st) + Math.exp((2 * nu * x) / (s * s)) * N((-x - nu * tau) / st);
  return Math.min(1, Math.max(0, p));
}
export const RECAL = { a: -0.724993, b: 0.575792 };
export function pCard(raw) {
  const p = Math.min(Math.max(raw, 1e-5), 1 - 1e-5);
  return 1 / (1 + Math.exp(-(RECAL.a + RECAL.b * Math.log(p / (1 - p)))));
}
/** Card odds that a position with liquidation price liq is liquidated before endTs (seconds), price now S, annual vol s.
 * Already past the liquidation price -> 1. */
export function liqOdds({ S, liq, side, s, nowTs, endTs }) {
  if (!(liq > 0)) return { raw: 0, card: 0 };
  if ((side === "long" && S <= liq) || (side === "short" && S >= liq)) return { raw: 1, card: 1 };
  const tau = Math.max(0, endTs - nowTs) / (365 * 86400);
  const raw = pTouch(S, liq, s, tau);
  return { raw, card: pCard(raw) };
}
/** Next 5 pm in New York after ts (seconds). */
export function next5pmET(ts = Date.now() / 1000) {
  for (let h = 0; h < 49; h++) {
    const t = (Math.ceil(ts / 3600) + h) * 3600;
    const ny = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "numeric", hour12: false }).format(new Date(t * 1000));
    if (t > ts + 60 && ny === "17:00") return t;
  }
  return ts + 86400;
}
export const etDate = (ts) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ts * 1000));
export const etHM = (ts) => new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts * 1000)).replace(":", "");
