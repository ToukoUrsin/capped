// Every test position the liquidation check liquidated, Jun-Dec 2026, on real Coinbase prices (scripts/wall.py).
type T = { asset: string; day: string; event: string; h: number; L: number; side: "long" | "short"; entry: number; liq: number; at: number; start: number; end: number; close: number; right: boolean; step: number; path: number[] };
const ET = (t: number, o: Intl.DateTimeFormatOptions) => new Date(t * 1000).toLocaleString("en-US", { timeZone: "America/New_York", ...o });
let cache: T[] | null = null;
export async function wallData(): Promise<T[]> { if (!cache) cache = await (await fetch("/wall.json")).json(); return cache!; }

function tile(t: T, i: number) {
  const W = 120, H = 54, P = 3;
  const vals = t.path.concat([t.liq]);
  const lo = Math.min(...vals), hi = Math.max(...vals), sp = hi - lo || 1;
  const X = (k: number) => P + (k / (t.path.length - 1)) * (W - 2 * P), Y = (v: number) => P + (1 - (v - lo) / sp) * (H - 2 * P);
  const d = t.path.map((v, k) => (k ? "L" : "M") + X(k).toFixed(1) + "," + Y(v).toFixed(1)).join("");
  const kHit = Math.min(t.path.length - 1, Math.max(0, Math.round((t.at - t.start) / t.step)));
  const day = ET(t.end, { month: "short", day: "numeric" });
  return '<figure class="wt' + (t.right ? " right" : "") + '" style="--i:' + i + '" title="' + day + ": " + t.L + "× " + t.side + " " + t.asset + " opened " + t.h + " h before 5 pm ET at " + t.entry + ", liquidated " + ET(t.at, { hour: "numeric", minute: "2-digit" }) + " ET; 5 pm close " + t.close + '">' +
    '<svg viewBox="0 0 ' + W + " " + H + '" aria-hidden="true"><line x1="0" x2="' + W + '" y1="' + Y(t.liq) + '" y2="' + Y(t.liq) + '" class="wl"/><path d="' + d + '" class="wp"/><circle cx="' + X(kHit) + '" cy="' + Y(t.path[kHit]) + '" r="3.2" class="wd"/></svg>' +
    "<figcaption><b>" + day + "</b> " + t.asset + " " + t.L + "× " + t.side + "</figcaption></figure>";
}

export function wallHtml(ts: T[], limit = 0) {
  const list = limit ? ts.slice(-limit) : ts;
  return '<div class="wall">' + list.map(tile).join("") + "</div>";
}
