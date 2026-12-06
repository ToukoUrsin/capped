// "A real day, replayed": a past day when a 20x SOL perp was liquidated although the trader was right at 5 pm ET,
// next to the Kalshi contract the app would have shown that morning. Data: /replays.json (scripts/replay.mjs:
// Coinbase 1-minute prices, Kalshi quotes at the start and Kalshi's official result).
type R = { asset: string; event: string; side: "long" | "short"; leverage: number; stake: number; start: number; end: number; entry: number; liq: number;
  liquidated_at: number; liquidated_px: number; close_5pm_coinbase: number; kalshi_settle: number;
  contract: { ticker: string; strike: number; buy: "yes" | "no"; price: number; result: string; won: boolean; payout: number }; perp_pnl: number; capped_pnl: number; path: [number, number, number, number][] };

let el: HTMLElement | null = null, data: R[] = [], cur = 0, raf = 0, played = new Set<number>();
const ET = (t: number, o: Intl.DateTimeFormatOptions) => new Date(t * 1000).toLocaleString("en-US", { timeZone: "America/New_York", ...o });
const tm = (t: number) => ET(t, { hour: "numeric", minute: "2-digit" });
const day = (t: number) => ET(t, { month: "short", day: "numeric", year: "numeric" });
const $ = (x: number) => "$" + x.toFixed(2);
const usd = (x: number) => (x < 0 ? "−" : x > 0 ? "+" : "") + "$" + Math.abs(x).toFixed(2).replace(/\.00$/, "");
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function mountReplay(host: Element | null) {
  if (!host) return;
  if (!el) {
    el = document.createElement("section");
    el.className = "replay";
    el.setAttribute("aria-label", "A real day, replayed");
    el.innerHTML = '<div class="rp-skel"></div>';
    fetch("/replays.json").then((r) => r.json()).then((d: R[]) => {
      data = d.sort((a, b) => b.start - a.start);
      cur = 0; build();
    }).catch(() => { el!.remove(); el = null; });
  }
  host.replaceWith(el);
}

function build() {
  if (!el || !data.length) return;
  const r = data[cur];
  const narrow = innerWidth < 600;
  const W = narrow ? 380 : 940, H = narrow ? 210 : 230, L = 6, Rm = narrow ? 58 : 70, T = 12, B = 24;
  const t0 = r.start, t1 = r.end;
  const lo0 = Math.min(r.liq, ...r.path.map((p) => p[2])), hi0 = Math.max(r.liq, r.contract.strike, ...r.path.map((p) => p[3]));
  const pad = (hi0 - lo0) * 0.08, lo = lo0 - pad, hi = hi0 + pad;
  const X = (t: number) => L + ((t - t0) / (t1 - t0)) * (W - L - Rm), Y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const d = r.path.map((p, k) => (k ? "L" : "M") + X(p[0]).toFixed(1) + "," + Y(p[1]).toFixed(1)).join(" ");
  const long = r.side === "long";
  const ticks = [0, 0.25, 0.5, 0.75].map((f) => t0 + f * (t1 - t0)).map((t, i) => '<text x="' + X(t) + '" y="' + (H - 6) + '" text-anchor="' + (i ? "middle" : "start") + '">' + tm(t) + "</text>").join("");
  const lab = (y: number, s: string, c: string) => '<text x="' + (W - Rm + 6) + '" y="' + (y + 4) + '" class="' + c + '">' + s + "</text>";
  const xl = X(r.liquidated_at), yl = Y(r.liquidated_px);
  const tabs = data.map((x, i) => '<button role="tab" aria-selected="' + (i === cur) + '" data-rp="' + i + '">' + ET(x.end, { month: "short", day: "numeric" }) + "</button>").join("");
  el.innerHTML =
    '<div class="rp-head"><p class="eyebrow">A real day, replayed · ' + day(r.end) + '</p><div class="rp-tabs" role="tablist" aria-label="Pick a day">' + tabs + "</div></div>" +
    '<h2 class="rp-title">' + r.leverage + "× " + r.side + " " + r.asset + " at " + $(r.entry) + ", " + tm(r.start) + ' ET. <span class="risk">Liquidated at ' + tm(r.liquidated_at) + '.</span> <span class="rp-end">At 5\u00a0pm ' + r.asset + " was " + $(r.close_5pm_coinbase) + " on Coinbase.</span></h2>" +
    '<figure class="chart rp-chart"><svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + r.asset + " price from " + tm(r.start) + " to 5 pm ET on " + day(r.end) + '">' + ticks +
    '<line x1="' + L + '" x2="' + (W - Rm) + '" y1="' + Y(r.liq) + '" y2="' + Y(r.liq) + '" class="liq"/>' + lab(Y(r.liq), $(r.liq), "liql") +
    '<line x1="' + L + '" x2="' + (W - Rm) + '" y1="' + Y(r.contract.strike) + '" y2="' + Y(r.contract.strike) + '" class="cap"/>' + lab(Y(r.contract.strike), $(r.contract.strike), "capl") +
    '<line x1="' + X(t1) + '" x2="' + X(t1) + '" y1="' + T + '" y2="' + (H - B) + '" class="five"/>' +
    '<path d="' + d + '" class="px rp-line"/>' +
    '<g class="rp-boom" style="opacity:0"><circle cx="' + xl + '" cy="' + yl + '" r="7" class="boom"/><circle cx="' + xl + '" cy="' + yl + '" r="16" class="boom-ring"/>' +
    '<text x="' + Math.min(Math.max(xl, 70), W - Rm - 70) + '" y="' + (long ? Math.min(yl + 26, H - B - 4) : Math.max(yl - 16, T + 12)) + '" text-anchor="middle" class="boom-t">' + tm(r.liquidated_at) + " liquidated</text></g>" +
    '<circle r="4.5" class="now rp-dot" cx="' + X(r.path[0][0]) + '" cy="' + Y(r.path[0][1]) + '"/></svg>' +
    '<figcaption><span><i class="k px"></i>' + r.asset + ' (Coinbase, 1 min)</span><span><i class="k liq"></i>Perp liquidated here</span><span><i class="k cap"></i>Kalshi strike</span><span class="rp-clock mono">' + tm(r.start) + "</span></figcaption></figure>" +
    '<div class="rp-pair"><div class="rp-side perp"><p class="rp-k">Perp, $' + r.stake + " margin</p><p class=\"rp-v\" data-perp>$" + r.stake + '</p><p class="rp-n" data-perpn>open</p></div>' +
    '<div class="rp-side capped"><p class="rp-k">Capped: ' + r.contract.buy.toUpperCase() + " " + (r.contract.buy === "yes" ? "≥ " : "< ") + $(r.contract.strike) + " at 5\u00a0pm, " + Math.round(r.contract.price * 100) + '¢</p><p class="rp-v" data-cap>$' + r.stake + '</p><p class="rp-n" data-capn>most you can lose: $' + r.stake + "</p></div></div>" +
    '<p class="fine rp-src">Real prices: Coinbase 1-minute candles; Kalshi ' + r.contract.ticker + " quote at " + tm(r.start) + " ET and its official result (Kalshi's settlement index " + $(r.kalshi_settle) + ", which differs slightly from Coinbase). " + data.filter((x) => x.contract.won).length + " of " + data.length + " such days the capped contract paid; on the other it lost the stake too. <button class=\"link\" data-rp-again>Replay</button></p>";
  el.querySelectorAll<HTMLButtonElement>("[data-rp]").forEach((b) => (b.onclick = () => { cur = Number(b.dataset.rp); clearInterval(poll); build(); if (!reduced()) play(true); }));
  el.querySelector<HTMLButtonElement>("[data-rp-again]")!.onclick = () => play(true);
  if (played.has(cur)) finish(); else watch();
}

let poll = 0;
function watch() {
  if (!el) return;
  if (document.documentElement.classList.contains("film")) { hideLine(); addEventListener("keydown", (e) => { if (e.key === "g") play(true); }, { once: true }); return; }
  if (reduced() || document.visibilityState !== "visible") { finish(); return; }
  hideLine();
  clearInterval(poll);
  poll = window.setInterval(() => {
    if (!el || !el.isConnected) return;
    const b = el.getBoundingClientRect(), vis = Math.min(b.bottom, innerHeight) - Math.max(b.top, 0);
    if (vis > Math.min(b.height, innerHeight) * 0.5) { clearInterval(poll); play(false); }
  }, 200);
}
function hideLine() {
  const line = el?.querySelector<SVGPathElement>(".rp-line"); if (!line) return;
  const len = line.getTotalLength(); line.style.strokeDasharray = len + " " + (len + 20); line.style.strokeDashoffset = String(len);
}

function play(force: boolean) {
  if (!el) return;
  if (reduced()) { finish(); return; }
  cancelAnimationFrame(raf);
  const r = data[cur], line = el.querySelector<SVGPathElement>(".rp-line")!, dot = el.querySelector<SVGCircleElement>(".rp-dot")!;
  const len = line.getTotalLength(), dur = 9000, t0 = performance.now();
  const boom = el.querySelector<SVGGElement>(".rp-boom")!, clock = el.querySelector(".rp-clock")!;
  const n = r.path.length, iLiq = r.path.findIndex((p) => p[0] >= r.liquidated_at);
  line.style.strokeDasharray = len + " " + (len + 20);
  boom.style.opacity = "0"; el.classList.remove("rp-done", "rp-liq");
  setSides("open", false);
  const step = (now: number) => {
    const f = Math.max(0, Math.min(1, (now - t0) / dur)), i = Math.min(n - 1, Math.floor(f * (n - 1)));
    const pt = line.getPointAtLength(len * (i / (n - 1)));
    line.style.strokeDashoffset = String(len * (1 - i / (n - 1)));
    dot.setAttribute("cx", String(pt.x)); dot.setAttribute("cy", String(pt.y));
    clock.textContent = tm(r.path[i][0]);
    if (i >= iLiq && !el!.classList.contains("rp-liq")) { el!.classList.add("rp-liq"); boom.style.opacity = "1"; setSides("liq", false); }
    if (f < 1) raf = requestAnimationFrame(step); else finish();
  };
  raf = requestAnimationFrame(step);
  void force;
}

function finish() {
  if (!el) return;
  const r = data[cur]; played.add(cur);
  const line = el.querySelector<SVGPathElement>(".rp-line"), dot = el.querySelector<SVGCircleElement>(".rp-dot");
  if (line) { line.style.strokeDasharray = ""; line.style.strokeDashoffset = ""; }
  if (dot && line) { const p = line.getPointAtLength(line.getTotalLength()); dot.setAttribute("cx", String(p.x)); dot.setAttribute("cy", String(p.y)); }
  const boom = el.querySelector<SVGGElement>(".rp-boom"); if (boom) boom.style.opacity = "1";
  const clock = el.querySelector(".rp-clock"); if (clock) clock.textContent = "5:00 PM";
  el.classList.add("rp-done", "rp-liq");
  setSides("end", true);
  void r;
}

function setSides(phase: "open" | "liq" | "end", _done: boolean) {
  if (!el) return;
  const r = data[cur];
  const q = (s: string) => el!.querySelector<HTMLElement>(s)!;
  if (phase === "open") { q("[data-perp]").textContent = "$" + r.stake; q("[data-perpn]").textContent = "open"; q("[data-cap]").textContent = "$" + r.stake; q("[data-capn]").textContent = "most you can lose: $" + r.stake; return; }
  q("[data-perp]").textContent = "$0"; q("[data-perpn]").textContent = usd(r.perp_pnl) + ", liquidated at " + tm(r.liquidated_at) + " (price crossed " + $(r.liq) + "; that minute's " + (r.side === "short" ? "high " : "low ") + $(r.liquidated_px) + ")";
  if (phase === "end") {
    q("[data-cap]").textContent = "$" + r.contract.payout.toFixed(2).replace(/\.00$/, "");
    q("[data-capn]").textContent = (r.contract.won ? usd(r.capped_pnl) + ": Kalshi settled " + r.contract.result.toUpperCase() + " at " + $(r.kalshi_settle) : usd(r.capped_pnl) + ": Kalshi settled " + r.contract.result.toUpperCase() + " at " + $(r.kalshi_settle) + ", so this one lost too");
  } else q("[data-capn]").textContent = "still open: only the 5 pm price counts";
}
