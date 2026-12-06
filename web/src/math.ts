// Same formulas as data/evaluate.py (the tested method).
export const MM = 0.005;
const N = (x: number) => 0.5 * (1 + erf(x / Math.SQRT2));
function erf(x: number) {
  // Abramowitz-Stegun 7.1.26 (|error| < 1.5e-7)
  const s = Math.sign(x); x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
}
/** Chance a driftless GBM with vol s (annual) starting at S touches B within tau years. */
export function pTouch(S: number, B: number, s: number, tau: number) {
  if (s <= 0 || tau <= 0) return 0;
  const nu = -0.5 * s * s, x = Math.log(B / S), st = s * Math.sqrt(tau);
  const p = B < S
    ? N((x - nu * tau) / st) + Math.exp((2 * nu * x) / (s * s)) * N((x + nu * tau) / st)
    : N((-x + nu * tau) / st) + Math.exp((2 * nu * x) / (s * s)) * N((-x - nu * tau) / st);
  return Math.min(1, Math.max(0, p));
}
/** Round-1 fix: the raw barrier odds were too low under 5% (fat tails). Platt scaling fit on Jan-May 2026 only,
 * tested on Jun 1 - Dec 5 2026 (data/evaluate_recal.py -> data/derived/recal.json). */
export const RECAL = { a: -0.724993, b: 0.575792 };
export function pCard(raw: number) {
  const p = Math.min(Math.max(raw, 1e-5), 1 - 1e-5);
  return 1 / (1 + Math.exp(-(RECAL.a + RECAL.b * Math.log(p / (1 - p)))));
}
export const liqPrice = (S: number, L: number, side: "long" | "short") => (side === "long" ? S * (1 - 1 / L + MM) : S * (1 + 1 / L - MM));
