import { pTouch, pCard, liqPrice } from "./math";
import { mountReplay } from "./replay";
import { wallData, wallHtml } from "./wall";

type Mk = { ticker: string; strike: number; bid: number; ask: number; mid: number | null; quoted: boolean; volume: number; rules: string };
type Card = { asset: string; spot: number; spotAt: string; rv: number | null; path: [number, number][]; ladder: { series: string; event: { ticker: string; title: string; closes: string; url: string } | null; markets: Mk[] }; fetchedAt: string };
type Side = "long" | "short";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const money = (x: number, d?: number) => "$" + x.toLocaleString("en-US", { minimumFractionDigits: d ?? (x >= 1000 ? 0 : 2), maximumFractionDigits: d ?? (x >= 1000 ? 0 : 2) });
const usd0 = (x: number) => (x < 0 ? "−" : "") + "$" + Math.abs(Math.round(x)).toLocaleString("en-US");
const cents = (p: number) => Math.round(p * 100) + "¢";
const pctTxt = (p: number) => (p < 0.01 ? "under 1%" : p > 0.995 ? "over 99%" : Math.round(p * 100) + "%");
const strikeTxt = (k: number) => money(Math.round(k * 100) / 100, k >= 1000 ? 0 : 2);
const ASSETS = ["SOL", "BTC", "ETH"] as const;
const LEVS = [3, 5, 10, 20];
const ICON = {
  out: '<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3h7v7M13 3 5 11"/></svg>',
  x: '<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
  l: '<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3 5 8l5 5"/></svg>',
  r: '<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5"/></svg>',
  ok: '<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5 6.5 12 13 4.5"/></svg>',
};
const solscan = (k: "tx" | "account", v: string) => "https://solscan.io/" + k + "/" + v + "?cluster=devnet";
const ext = (href: string, text: string) => '<a href="' + esc(href) + '" target="_blank" rel="noopener">' + text + ICON.out + "</a>";

let root: HTMLElement;
const st = {
  asset: (localStorage.getItem("cap-asset") as string) || "SOL",
  side: ((localStorage.getItem("cap-side") as Side) || "long") as Side,
  lev: LEVS.includes(Number(localStorage.getItem("cap-lev"))) ? Number(localStorage.getItem("cap-lev")) : 20,
  stake: Number(localStorage.getItem("cap-stake")) || 100,
  strikeShift: 0,
  pinTicker: "" as string,
  card: null as Card | null,
  err: null as string | null,
  sheet: false,
  numbers: null as any,
};
const save = () => { localStorage.setItem("cap-asset", st.asset); localStorage.setItem("cap-side", st.side); localStorage.setItem("cap-lev", String(st.lev)); localStorage.setItem("cap-stake", String(st.stake)); };
let stakeDraft: string | null = null, stakeMsg = "", linkMsg = "";
/** Margin as people type it: $1,000 · 1000 · 2k · 250,00 (decimal comma). 1.000 is a thousand in much of Europe and one in the US, so we ask. */
function parseMargin(raw: string): { v?: number; msg?: string } {
  const t0 = raw.trim().replace(/^\$/, "").replace(/\s/g, "");
  if (t0 === "") return { msg: "Type a margin in dollars." };
  if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(t0) || /\.\d*,/.test(t0)) { const w = t0.split(",")[0].replace(/\./g, ""); return { msg: 'Is "' + t0 + '" ' + w + " dollars? Type whole dollars without dots, like " + w + "." }; }
  let t = /^\d+,\d{1,2}k?$/i.test(t0) ? t0.replace(",", ".") : t0.replace(/,/g, "");
  const km = /^(\d+(?:\.\d+)?)k$/i.exec(t); if (km) t = String(Number(km[1]) * 1000);
  if (!/^\d+(\.\d+)?$/.test(t)) return { msg: "Numbers only, like 250." };
  const x = Number(t);
  if (x < 1) return { msg: "The margin is at least $1." };
  if (x > 1000000) return { msg: "The margin is at most $1,000,000." };
  if (!Number.isInteger(x)) return { msg: "Whole dollars only, like " + Math.round(x) + "." };
  return { v: x };
}
// Deep link: /?asset=ETH&side=short&lev=10&margin=500. Anything we cannot use is named on the page, never silently dropped.
{
  const q = new URLSearchParams(location.search), bad: string[] = [];
  const a = q.get("asset"), s = q.get("side"), lv = q.get("lev") || q.get("leverage"), m = q.get("margin") || q.get("stake");
  if (a) { const u = a.trim().toUpperCase(); if ((ASSETS as readonly string[]).includes(u)) st.asset = u; else bad.push("asset " + a + " (SOL, BTC or ETH)"); }
  if (s) { const l = s.trim().toLowerCase(); if (l === "long" || l === "short") st.side = l; else bad.push("side " + s + " (long or short)"); }
  if (lv) { const n = Number(lv.trim().replace(/x$/i, "")); if (LEVS.includes(n)) st.lev = n; else bad.push("leverage " + lv + " (3, 5, 10 or 20: the range the odds were tested on)"); }
  if (m) { const p = parseMargin(m); if (p.v != null) st.stake = p.v; else bad.push("margin " + m + " (" + String(p.msg).replace(/\.$/, "") + ")"); }
  if (a || s || lv || m) save();
  if (bad.length) linkMsg = "Not used from the link: " + bad.join(", ") + ".";
}
const route = () => location.pathname.replace(/\/+$/, "") || "/";
// ?film=replay|wall: full-frame layouts used only to film the demo (same data, no header).
const FILM = new URLSearchParams(location.search).get("film") || "";

export function mount(el: HTMLElement) {
  root = el;
  if (FILM) document.documentElement.classList.add("film", "film-" + FILM.replace(/[^a-z]/g, ""));
  addEventListener("popstate", () => { st.sheet = location.hash === "#solana"; render(); if (st.sheet) prepare(); });
  document.addEventListener("click", (e) => {
    const a = (e.target as HTMLElement).closest("a[data-nav]") as HTMLAnchorElement | null;
    if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); history.pushState({}, "", a.getAttribute("href")!); st.sheet = false; render(); scrollTo(0, 0); }
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && st.sheet) closeSheet(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && route() === "/") load(); });
  fetch("/api/numbers").then((r) => r.json()).then((n) => { st.numbers = n; if (route() !== "/markets") render(); }).catch(() => {});
  st.sheet = location.hash === "#solana" && route() === "/";
  load(); loadReal();
  const qw = new URLSearchParams(location.search).get("wallet");
  if (route() === "/" && (qw || real.wallet)) checkWallet(qw || real.wallet);
  setInterval(() => { if (document.visibilityState === "visible" && route() === "/" && !dev.busy) load(); }, 30000);
  setInterval(() => { if (document.visibilityState === "visible" && (route() === "/" || route() === "/live") && !dev.busy && !st.sheet) loadReal(); }, 60000);
  render();
}

async function load() {
  const want = st.asset;
  try {
    const r = await fetch("/api/card?asset=" + want);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || "price feed did not answer");
    if (want !== st.asset) return;
    st.card = j; st.err = null; real.cards[want] = j;
  } catch (e) { st.err = /^(asset|that)/.test((e as Error).message) ? (e as Error).message : "the price feeds did not answer"; }
  if (route() === "/") renderTrade();
  // Opened straight at /#solana (a reload or a shared link): start the devnet steps once prices are in.
  if (st.sheet && st.card && !dev.busy && !dev.pda && !dev.err) prepare();
}

function shell(inner: string) {
  const r = route();
  const nav = (href: string, t: string) => '<a href="' + href + '" data-nav' + (r === href ? ' aria-current="page"' : "") + ">" + t + "</a>";
  return '<header class="top"><a href="/" data-nav class="brand" aria-label="Capped home"><svg viewBox="0 0 28 28" aria-hidden="true"><rect x="1" y="1" width="26" height="26" rx="7"/><path d="M7 17.5h14M7 17.5l4.5-7 4 4.5 5.5-7"/></svg>Capped</a><nav>' +
    nav("/", "Trade") + nav("/live", "Live") + nav("/markets", "On Solana") + nav("/proof", "Proof") + "</nav></header><main>" + inner + "</main>" +
    '<footer><p>Prices: Coinbase and Kalshi public APIs. Contracts run on Solana devnet with test money; nothing here is real money or advice.</p><p>Built by Touko Ursin with AI agents (Claude). <a href="https://github.com/ToukoUrsin/capped" target="_blank" rel="noopener">Source</a></p></footer>';
}

function render() {
  const r = route();
  document.title = r === "/wall" ? "Every liquidation · Capped" : r === "/proof" ? "Proof · Capped" : r === "/markets" ? "On Solana · Capped" : "Capped: your liquidation odds before 5 pm ET, and a version that can't be liquidated";
  if (r === "/proof") { root.innerHTML = shell(proofHtml()); return; }
  if (r === "/wall") { root.innerHTML = shell('<section class="wrap wide"><h1 class="wall-h">Loading…</h1></section>'); renderWall(); return; }
  if (r === "/live") { document.title = "Live board · Capped"; root.innerHTML = shell('<section class="wrap"><h1>Live board</h1><p class="muted">Reading Solana mainnet…</p></section>'); renderLive(); return; }
  if (r === "/markets") { root.innerHTML = shell('<section class="wrap"><h1>On Solana</h1><p class="muted">Reading devnet…</p></section>'); renderMarkets(); return; }
  if (r !== "/") { document.title = "Not found · Capped"; root.innerHTML = shell('<section class="wrap"><h1>No page here</h1><p class="muted">Nothing lives at ' + esc(r) + '.</p><p><a href="/" data-nav>Go to the trade card</a></p></section>'); return; }
  renderTrade();
}

// ------------------------------------------------------------------ trade
function contractFor(c: Card, side: Side, atm = false) {
  const q = c.ladder.markets.filter((m) => m.quoted && m.mid! >= 0.04 && m.mid! <= 0.96);
  if (!q.length) return null;
  // A position card's "Try it on Solana devnet" pins the exact contract it showed, so the sheet opens that strike.
  const pin = atm || !st.pinTicker ? -1 : q.findIndex((m) => m.ticker === st.pinTicker);
  let i = pin >= 0 ? pin : q.reduce((bi, m, k) => (Math.abs(m.strike - c.spot) < Math.abs(q[bi].strike - c.spot) ? k : bi), 0);
  if (!atm) i = Math.max(0, Math.min(q.length - 1, i + st.strikeShift));
  const m = q[i];
  const price = side === "long" ? m.ask : 1 - m.bid;
  return { m, price, idx: i, n: q.length, buy: side === "long" ? ("yes" as const) : ("no" as const) };
}

function hoursLeft(c: Card) { return c.ladder.event ? Math.max(0, (Date.parse(c.ladder.event.closes) - Date.now()) / 3600000) : 0; }
function countdown(h: number) { const hh = Math.floor(h), mm = Math.floor((h - hh) * 60); return hh ? hh + " h " + mm + " min" : mm + " min"; }

function chart(c: Card, liq: number, strike: number | null) {
  const narrow = root.clientWidth < 600;
  const W = narrow ? 380 : 720, H = narrow ? 230 : 260, L = 6, R = narrow ? 56 : 64, T = 14, B = 26;
  const pts = c.path, t0 = pts[0][0], tNow = pts[pts.length - 1][0];
  const tEnd = c.ladder.event ? Date.parse(c.ladder.event.closes) / 1000 : tNow;
  const t1 = Math.max(tNow + 1800, tEnd);
  const vals = pts.map((p) => p[1]).concat([liq]).concat(strike ? [strike] : []);
  let lo = Math.min(...vals), hi = Math.max(...vals); const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  const X = (t: number) => L + ((t - t0) / (t1 - t0)) * (W - L - R), Y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const line = pts.map((p, k) => (k ? "L" : "M") + X(p[0]).toFixed(1) + "," + Y(p[1]).toFixed(1)).join(" ");
  const last = pts[pts.length - 1];
  const hrs = (t1 - t0) / 3600;
  const ticks = (narrow ? [0, 8, 16] : [0, 6, 12, 18]).map((h) => t0 + h * 3600).filter((t) => t < tNow - 3600 && (!c.ladder.event || Math.abs(X(t) - X(tEnd)) > 44)).map((t) => '<text x="' + X(t) + '" y="' + (H - 8) + '" text-anchor="' + (X(t) < 30 ? "start" : "middle") + '">' + new Date(t * 1000).toLocaleTimeString("en-US", { hour: "numeric", timeZone: "America/New_York" }) + "</text>").join("");
  const fut = '<rect x="' + X(tNow) + '" y="' + T + '" width="' + (X(t1) - X(tNow)) + '" height="' + (H - T - B) + '" class="fut"/>';
  const end = c.ladder.event ? '<line x1="' + X(tEnd) + '" x2="' + X(tEnd) + '" y1="' + T + '" y2="' + (H - B) + '" class="five"/><text x="' + X(tEnd) + '" y="' + (H - 8) + '" text-anchor="middle" class="fivel">5 pm ET</text>' : "";
  const labs: [number, string, string][] = [[Y(liq), strikeTxt(liq), "liql"]];
  if (strike) labs.push([Y(strike), strikeTxt(strike), "capl"]);
  if (Math.abs(Y(last[1]) - Y(liq)) > 14 && (!strike || Math.abs(Y(last[1]) - Y(strike)) > 14)) labs.push([Y(last[1]), strikeTxt(last[1]), "spotl"]);
  labs.sort((p, q) => p[0] - q[0]);
  for (let k = 1; k < labs.length; k++) if (labs[k][0] - labs[k - 1][0] < 15) labs[k][0] = labs[k - 1][0] + 15;
  const over = labs.length ? labs[labs.length - 1][0] - (H - B - 2) : 0;
  if (over > 0) labs.forEach((p) => (p[0] -= over));
  const labTxt = labs.map(([y, txt, cls]) => '<text x="' + (W - R + 6) + '" y="' + (y + 4) + '" class="' + cls + '">' + txt + "</text>").join("");
  const liqLine = '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(liq) + '" y2="' + Y(liq) + '" class="liq"/>';
  const kLine = strike ? '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(strike) + '" y2="' + Y(strike) + '" class="cap"/>' : "";
  const spotLab = labTxt;
  return '<figure class="chart"><svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + esc(c.asset) + ' price over the last 24 hours and the time left to 5 pm ET, with your liquidation price and the contract strike">' + fut + ticks + end + liqLine + kLine +
    '<path d="' + line + '" class="px"/><circle cx="' + X(last[0]) + '" cy="' + Y(last[1]) + '" r="4.5" class="now"/>' + spotLab + "</svg>" +
    '<figcaption><span><i class="k px"></i>' + esc(c.asset) + " last 24 h (Coinbase)</span><span><i class=\"k liq\"></i>Perp liquidated here</span>" + (strike ? '<span><i class="k cap"></i>Contract strike</span>' : "") + "</figcaption></figure>";
}

function renderTrade() {
  if (route() !== "/") return;
  if (FILM === "replay") { if (!root.querySelector(".replay")) { root.innerHTML = '<main><section class="wrap"><div id="replay-host"></div></section></main>'; mountReplay(root.querySelector("#replay-host")); } return; }
  const c = st.card && st.card.asset === st.asset ? st.card : null;
  const seg = (name: string, opts: (string | number)[], cur: string | number, lab = (o: any) => String(o)) =>
    '<span class="seg" role="radiogroup" aria-label="' + name + '">' + opts.map((o) => '<button role="radio" aria-checked="' + (o === cur) + '" data-' + name + '="' + o + '">' + lab(o) + "</button>").join("") + "</span>";
  const ask = '<div class="ask"><p class="sentence">' + seg("side", ["long", "short"], st.side, (o) => (o === "long" ? "Long" : "Short")) + seg("asset", [...ASSETS], st.asset) + '<span class="w">at</span>' + seg("lev", LEVS, st.lev, (o) => o + "×") +
    '<span class="nb"><span class="w">with</span><label class="stake"><span>$</span><input inputmode="numeric" aria-label="Margin in dollars" value="' + esc(stakeDraft ?? String(st.stake)) + '" data-stake maxlength="12"' + (stakeMsg ? ' aria-invalid="true" aria-describedby="stake-msg"' : "") + '></label><span class="w">until 5 pm ET</span></span></p>' + (stakeMsg ? '<p class="stake-msg" id="stake-msg" role="status">' + esc(stakeMsg) + "</p>" : "") + (linkMsg ? '<p class="stake-msg" role="status">' + esc(linkMsg) + "</p>" : "") + "</div>";
  let body = "";
  if (st.err && !c) body = '<div class="note bad">Live prices did not load: ' + esc(st.err) + '. <button class="link" data-retry>Try again</button></div>';
  else if (!c) body = '<div class="skel chart-skel"></div><div class="tickets"><div class="skel"></div><div class="skel"></div></div>';
  else if (!c.ladder.event || c.rv == null) body = '<div class="note">' + (c.rv == null ? "Not enough recent prices to measure how much " + esc(c.asset) + " moves." : "Kalshi has no open 5 pm ET contract for " + esc(c.asset) + " right now (it lists the next one shortly after 5 pm ET).") + "</div>";
  else body = tradeBody(c);
  root.innerHTML = shell('<section class="wrap">' + realHtml() + '<h2 class="now-h">Or try any position</h2>' + ask + body + '<div id="replay-host"></div></section>' + (st.sheet && c ? sheetHtml(c) : ""));
  mountReplay(root.querySelector("#replay-host"));
  bindTrade(c); bindReal();
}

function tradeBody(c: Card) {
  const h = hoursLeft(c), tau = h / 8760;
  const liq = liqPrice(c.spot, st.lev, st.side);
  const p = pCard(pTouch(c.spot, liq, c.rv!, tau));
  const move = (liq / c.spot - 1) * 100;
  const k = contractFor(c, st.side);
  const stake = st.stake;
  const cal = st.numbers?.liquidation_odds?.calibration;
  const calLine = cal ? "Tested on " + cal.windows.toLocaleString("en-US") + " real windows at 3–20× (Jun–Dec 2026) it was not fit on: it expected " + Math.round(cal.said_total) + " liquidations, " + cal.happened_total + " happened." + (st.lev > 20 ? " " + st.lev + "× was not in that check." : "") : "";
  const perp = '<article class="ticket perp"><h2>Perp, ' + st.lev + "× " + st.side + '</h2><p class="big risk">' + pctTxt(p) + '</p><p class="cap1">chance you are liquidated before 5 pm ET</p>' +
    '<dl><div><dt>Liquidated at</dt><dd>' + strikeTxt(liq) + ' <small>' + (move > 0 ? "+" : "−") + Math.abs(move).toFixed(1) + "% from now</small></dd></div><div><dt>If that happens</dt><dd>you lose the $" + stake.toLocaleString("en-US") + " margin, even if " + esc(c.asset) + " comes back by 5 pm</dd></div></dl>" +
    '<p class="fine">From how much ' + esc(c.asset) + " moved in the last 24 h. " + esc(calLine) + ' <a href="/proof" data-nav>Proof</a></p></article>';
  let capped = "";
  if (!k) capped = '<article class="ticket capped"><h2>Capped</h2><p class="note">' + ((c.ladder as any).unavailable ? "Kalshi's prices did not load just now. They refresh every 30 seconds; try again shortly." : "No Kalshi strike near the price has a two-sided quote right now.") + "</p></article>";
  else {
    const n = stake / k.price, word = k.buy === "yes" ? "at or above" : "below";
    capped = '<article class="ticket capped"><h2>Capped: same view, a 5 pm contract</h2><p class="big safe">$' + stake.toLocaleString("en-US") + '</p><p class="cap1">the most you can lose. No liquidation: only the 5 pm price counts. A different bet from the perp: on the wrong side of the strike at 5 pm, you lose the whole stake.</p>' +
      '<dl><div><dt>Pays</dt><dd>' + usd0(n) + " if " + esc(c.asset) + " is " + word + ' <span class="strike"><button class="step" data-shift="-1" aria-label="Lower strike"' + (k.idx === 0 ? " disabled" : "") + ">" + ICON.l + "</button>" + strikeTxt(k.m.strike) + '<button class="step" data-shift="1" aria-label="Higher strike"' + (k.idx === k.n - 1 ? " disabled" : "") + ">" + ICON.r + "</button></span> at 5 pm ET</dd></div>" +
      "<div><dt>Price</dt><dd>" + cents(k.price) + " per $1 payout on " + ext(c.ladder.event!.url, "Kalshi") + ' (ask), contract <span class="tk">' + esc(k.m.ticker) + "</span>" + "</dd></div></dl>" +
      (n > k.m.volume ? '<p class="fine">Kalshi has traded ' + Math.round(k.m.volume).toLocaleString("en-US") + " of these contracts today. Buying " + Math.round(n).toLocaleString("en-US") + " there would move the price, so a real fill would cost more than " + cents(k.price) + ".</p>" : "") +
      '<button class="primary" data-solana>Try it on Solana devnet</button><p class="fine">Opens this Kalshi contract as a pm-AMM market on Solana devnet (or the nearest strike already open, while the demo wallet is short of devnet SOL). Resolves to Kalshi\'s official result.</p></article>';
  }
  // outcome table
  let table = "";
  if (k) {
    const n = stake / k.price;
    const moves = [-0.03, -0.01, 0, 0.01, 0.03];
    const rows = moves.map((r) => {
      const S5 = c.spot * (1 + r);
      const ruined = st.side === "long" ? S5 <= liq : S5 >= liq;
      const perpPnl = ruined ? -stake : stake * st.lev * (st.side === "long" ? r : -r);
      const wins = k.buy === "yes" ? S5 >= k.m.strike : S5 < k.m.strike;
      const capPnl = wins ? n - stake : -stake;
      const cell = (v: number, extra = "") => '<td class="' + (v > 0 ? "up" : v < 0 ? "dn" : "") + '">' + (v > 0 ? "+" : "") + usd0(v) + extra + "</td>";
      return "<tr><th>" + (r === 0 ? "unchanged" : (r > 0 ? "+" : "−") + Math.abs(r * 100) + "%") + ' <small>' + strikeTxt(S5) + "</small></th>" + cell(perpPnl, ruined ? " <small>liquidated</small>" : "") + cell(capPnl) + "</tr>";
    }).join("");
    table = '<div class="outcomes"><table><caption>If ' + esc(c.asset) + " at 5 pm ET is…</caption><thead><tr><th></th><th>Perp</th><th>Capped</th></tr></thead><tbody>" + rows + '</tbody></table><p class="fine">Perp column assumes it was not liquidated on the way (the left card gives that chance), 0.5% maintenance margin, no fees or funding. Capped column is before Kalshi or pm-AMM fees.</p></div>';
  }
  const meta = '<p class="meta"><b>' + esc(c.asset) + " " + strikeTxt(c.spot) + "</b> now · 5 pm ET in " + countdown(h) + '<span class="hide-sm"> · updated ' + new Date(c.fetchedAt).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }) + " ET" + "</span></p>";
  return meta + chart(c, liq, k ? k.m.strike : null) + '<div class="tickets">' + perp + capped + "</div>" + table;
}

function bindTrade(c: Card | null) {
  root.querySelectorAll<HTMLButtonElement>("[data-side]").forEach((b) => (b.onclick = () => { st.side = b.dataset.side as Side; st.strikeShift = 0; st.pinTicker = ""; save(); renderTrade(); }));
  root.querySelectorAll<HTMLButtonElement>("[data-lev]").forEach((b) => (b.onclick = () => { st.lev = Number(b.dataset.lev); save(); renderTrade(); }));
  root.querySelectorAll<HTMLButtonElement>("[data-asset]").forEach((b) => (b.onclick = () => { if (st.asset === b.dataset.asset) return; st.asset = b.dataset.asset!; st.strikeShift = 0; st.pinTicker = ""; save(); renderTrade(); load(); }));
  root.querySelectorAll<HTMLButtonElement>("[data-shift]").forEach((b) => (b.onclick = () => { st.strikeShift += Number(b.dataset.shift); renderTrade(); }));
  root.querySelector<HTMLButtonElement>("[data-retry]")?.addEventListener("click", load);
  root.querySelector<HTMLButtonElement>("[data-solana]")?.addEventListener("click", () => openSheet());
  const inp = root.querySelector<HTMLInputElement>("[data-stake]");
  if (inp) {
    // Live: numbers follow every keystroke; a bad value is named, never silently changed.
    inp.addEventListener("input", () => {
      const raw = inp.value;
      const p = parseMargin(raw), msg = p.msg || "";
      if (p.v != null) { st.stake = p.v; save(); }
      stakeDraft = raw; stakeMsg = msg ? msg + " Still showing $" + st.stake.toLocaleString("en-US") + "." : "";
      const pos = inp.selectionStart; renderTrade();
      const n = root.querySelector<HTMLInputElement>("[data-stake]"); if (n) { n.focus(); n.setSelectionRange(pos, pos); }
    });
    inp.addEventListener("change", () => { if (inp.value !== (stakeDraft ?? String(st.stake))) inp.dispatchEvent(new Event("input")); });
    inp.addEventListener("blur", () => {
      const p = parseMargin(inp.value);
      // A bad value stays on screen with its message; it is never swapped back silently.
      if (p.v == null) { const m = p.msg + " Still showing $" + st.stake.toLocaleString("en-US") + "."; if (stakeDraft !== inp.value || stakeMsg !== m) { stakeDraft = inp.value; stakeMsg = m; renderTrade(); } return; }
      if (stakeDraft == null) return; stakeDraft = null; stakeMsg = ""; inp.value = String(st.stake);
    });
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") inp.blur(); });
  }
  if (st.sheet && c) bindSheet(c);
}

// ------------------------------------------------------------------ Solana sheet
type Step = { text: string; sig?: string; acc?: string };
const dev = { busy: "" as string, err: "" as string, ticker: "" as string, pda: "" as string, seed: 0, price: null as number | null, resolved: false, winner: null as string | null, endTs: 0,
  wallet: "" as string, usdc: null as number | null, size: 5, quote: null as null | { usdc: number; side: string; tokens: number; avgPrice: number }, pos: { yes: 0, no: 0 }, log: [] as Step[], lastRun: null as null | { pda: string; ticker: string; question: string; winner: string | null; endTs: number }, fallback: null as null | { asked: string; ticker: string; question: string; standing?: boolean }, demo: false, demoPos: { yes: 0, no: 0 } };

let sheetAt = 0;
function openSheet() { sheetAt = Date.now(); st.sheet = true; history.pushState({}, "", "/#solana"); renderTrade(); prepare(); }
function closeSheet() { st.sheet = false; if (st.pinTicker) { st.pinTicker = ""; st.strikeShift = 0; } if (location.hash) history.replaceState({}, "", "/"); renderTrade(); }

async function devnetMod() { return import("./devnet"); }

async function prepare() {
  const c = st.card; if (!c) return;
  const k = contractFor(c, st.side); if (!k) return;
  if (dev.ticker !== k.m.ticker) Object.assign(dev, { ticker: k.m.ticker, fallback: null, pda: "", price: null, resolved: false, winner: null, log: [], err: "", demo: false, demoPos: { yes: 0, no: 0 } });
  if (dev.busy || dev.pda || dev.demo) { refresh(); return; }
  dev.busy = "Opening this contract on Solana devnet…"; renderTrade();
  try {
    const walletP = devnetMod().then((x) => x.wallet());
    walletP.catch(() => {});
    const r = await fetch("/api/mirror", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ asset: c.asset, ticker: k.m.ticker }) });
    const j = await r.json();
    if (!r.ok) { dev.lastRun = j.lastRun || null; throw new Error(j.error || "server error"); }
    Object.assign(dev, { pda: j.pda, seed: j.initialPriceBps, endTs: j.endTs, resolved: j.resolved, winner: j.winner, fallback: j.fallback || null });
    if (j.fallback?.standing) dev.log.push({ text: "No devnet market is open for today's contract, and the demo's wallet is short of devnet SOL to open one. Using the long-running market that mirrors Kalshi's " + j.fallback.ticker + ": " + j.fallback.question.replace(">=", "at or above") + ". Same kind of question (only the price at that moment counts).", acc: j.pda });
    else if (j.fallback) dev.log.push({ text: "No devnet market for this strike yet, and the demo's wallet is short of devnet SOL to open one. Using the nearest strike already open: " + j.fallback.question + ".", acc: j.pda });
    else dev.log.push(j.reused ? { text: "Market already open on devnet for this contract.", acc: j.pda } : { text: "Opened the market at Kalshi's mid price, " + Math.round(j.initialPriceBps / 100) + "¢.", sig: j.signature || undefined, acc: j.pda });
    if (j.synced?.signatures?.length) dev.log.push({ text: "Pool had drifted; our keeper traded it back toward Kalshi's mid (" + Math.round(j.synced.from * 100) + "¢ → " + Math.round(j.synced.to * 100) + "¢, test money).", sig: j.synced.signatures[j.synced.signatures.length - 1] });
    dev.busy = "Setting up a test wallet in this browser…"; renderTrade();
    let w;
    try { w = await walletP; } catch (e) {
      // New test wallets can't get devnet SOL: Capped's demo wallet signs the visitor's test buy instead (same swap, same pool).
      if (!/devnet SOL|fund the test wallet/i.test(String((e as Error)?.message || e))) throw e;
      dev.demo = true; dev.busy = "";
      dev.log.push({ text: "Devnet SOL for new test wallets has run out (Solana's public faucets no longer serve scripts), so Capped's demo wallet signs your test buy: the same pm-AMM swap on the same pool, test money." });
      await refresh(); renderTrade(); return;
    }
    dev.wallet = w.address; dev.usdc = w.balances.usdc;
    if (w.faucetSig) dev.log.push({ text: "Test mUSDC from the pm-AMM faucet.", sig: w.faucetSig });
    if (w.funded) dev.log.push({ text: "Test wallet funded (" + w.funded + ").", sig: w.sig });
    dev.busy = "";
    await refresh();
  } catch (e) { dev.busy = ""; dev.err = (await devnetMod()).friendlyError(e); }
  renderTrade();
}

async function refresh() {
  if (!dev.pda) return;
  if (dev.demo) {
    try {
      const x = await devnetMod(), mk = await x.market(dev.pda);
      dev.price = mk.state.price; dev.resolved = mk.state.resolved; dev.winner = mk.state.winner; dev.pos = { ...dev.demoPos };
      const k = st.card ? contractFor(st.card, st.side) : null;
      dev.quote = k && !dev.resolved ? { ...(await x.quote(dev.pda, k.buy, dev.size)), side: k.buy } : null;
    } catch (e) { dev.err = (await devnetMod()).friendlyError(e); }
    if (st.sheet) renderTrade();
    return;
  }
  try {
    const x = await devnetMod();
    const [mk, pos, bal] = await Promise.all([x.market(dev.pda), x.position(dev.pda), x.balances()]);
    dev.price = mk.state.price; dev.resolved = mk.state.resolved; dev.winner = mk.state.winner; dev.pos = pos; dev.usdc = bal.usdc; dev.wallet = (await x.wallet()).address;
    const k = st.card ? contractFor(st.card, st.side) : null;
    dev.quote = k && !dev.resolved ? { ...(await x.quote(dev.pda, k.buy, dev.size)), side: k.buy } : null;
  } catch (e) { dev.err = (await devnetMod()).friendlyError(e); }
  if (st.sheet) renderTrade();
}

async function buy(side: "yes" | "no") {
  if (dev.busy || !dev.pda) return;
  dev.err = ""; dev.busy = "Sending your trade to Solana devnet…"; renderTrade();
  try {
    if (dev.demo) {
      const t0 = performance.now(), size = dev.size;
      const r = await fetch("/api/demo-buy", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pda: dev.pda, side, usdc: size }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "server error");
      dev.demoPos[side] += j.tokens;
      dev.busy = ""; await refresh();
      dev.log.push({ text: "Bought " + j.tokens.toFixed(2) + " " + side.toUpperCase() + " for " + size + " mUSDC (average " + Math.round(j.avgPrice * 100) + "¢) in Capped's demo wallet, confirmed in " + ((performance.now() - t0) / 1000).toFixed(1) + " s.", sig: j.signature });
      renderTrade(); return;
    }
    const x = await devnetMod();
    const t0 = performance.now();
    const before = dev.pos[side];
    const size = dev.size;
    const r = await x.buy(dev.pda, side, size);
    const secs = (performance.now() - t0) / 1000;
    dev.busy = ""; await refresh();
    const got = dev.pos[side] - before > 0 ? dev.pos[side] - before : r.tokens;
    dev.log.push({ text: "Bought " + got.toFixed(2) + " " + side.toUpperCase() + " for " + size + " mUSDC (average " + Math.round((size / got) * 100) + "¢), confirmed in " + secs.toFixed(1) + " s.", sig: r.signature });
  } catch (e) { dev.busy = ""; dev.err = (await devnetMod()).friendlyError(e); }
  renderTrade();
}

async function sell(side: "yes" | "no") {
  const have = dev.pos[side];
  if (dev.busy || !dev.pda || !have) return;
  dev.err = ""; dev.busy = "Selling back to the pool…"; renderTrade();
  try {
    const x = await devnetMod();
    const t0 = performance.now();
    const r = await x.sell(dev.pda, side, have);
    const secs = (performance.now() - t0) / 1000;
    dev.busy = ""; await refresh();
    dev.log.push({ text: "Sold " + have.toFixed(2) + " " + side.toUpperCase() + " for " + r.usdc.toFixed(2) + " mUSDC (average " + Math.round(r.avgPrice * 100) + "¢), confirmed in " + secs.toFixed(1) + " s.", sig: r.signature });
  } catch (e) { dev.busy = ""; dev.err = (await devnetMod()).friendlyError(e); }
  renderTrade();
}

async function claim() {
  if (dev.busy || !dev.pda) return;
  dev.busy = "Claiming…"; renderTrade();
  try { const sig = await (await devnetMod()).claim(dev.pda); dev.log.push({ text: "Claimed: 1 mUSDC per winning token.", sig }); dev.busy = ""; await refresh(); }
  catch (e) { dev.busy = ""; dev.err = (await devnetMod()).friendlyError(e); }
  renderTrade();
}

function sheetHtml(c: Card) {
  const k = contractFor(c, st.side);
  if (!k) return "";
  const q = dev.fallback ? esc(dev.fallback.question.replace(">=", "at or above").replace("5pm", "5 pm")) + (k.buy === "no" ? " (you buy NO)" : "") : esc(c.asset) + " " + (k.buy === "yes" ? "at or above " : "below ") + strikeTxt(k.m.strike) + " at 5 pm ET";
  const step = (n: number, done: boolean, title: string, body: string) => '<li class="' + (done ? "done" : "") + '"><span class="dot">' + (done ? ICON.ok : n) + "</span><div><b>" + title + "</b>" + body + "</div></li>";
  const s1 = dev.pda ? '<p>Mirrors Kalshi <span class="mono">' + esc(dev.fallback?.ticker || dev.ticker) + "</span>, opened at Kalshi's mid, " + Math.round(dev.seed / 100) + "¢ (Kalshi's ask is what you would pay there). " + ext(solscan("account", dev.pda), "Market") + "</p>" : "<p>Mirror the Kalshi contract as a pm-AMM market, at Kalshi's mid price.</p>";
  const s2 = dev.demo ? "<p>New test wallets can't get devnet SOL right now, so Capped's demo wallet " + ext(solscan("account", "8W3JiEhCsnao1T1r7KwiArzwjxBp4TMy7tBy6R9NaWZX"), '<span class="mono">8W3J…NaWZX</span>') + " signs your test buy. Same pm-AMM swap, same pool, test money; after 5 pm ET the keeper claims its winnings.</p>" : dev.wallet ? '<p>A test wallet in this browser ' + ext(solscan("account", dev.wallet), '<span class="mono">' + dev.wallet.slice(0, 4) + "…" + dev.wallet.slice(-4) + "</span>") + (dev.usdc != null ? " holds " + dev.usdc.toFixed(2) + " mUSDC (test money)." : "") + "</p>" : "<p>No extension, no seed phrase: a devnet wallet is made here and funded with test mUSDC.</p>";
  const held = dev.pos.yes || dev.pos.no ? '<p class="held">' + (dev.demo ? "Bought for you in the demo wallet: " : "You hold ") + [dev.pos.yes ? dev.pos.yes.toFixed(2) + " YES" : "", dev.pos.no ? dev.pos.no.toFixed(2) + " NO" : ""].filter(Boolean).join(" and ") + ".</p>" : "";
  const yesNow = dev.price != null ? (k.buy === "yes" ? dev.price : 1 - dev.price) : null;
  const s3 = dev.resolved ? "<p>Trading closed.</p>" + held : '<p>' + (yesNow != null ? "Pool price now " + cents(yesNow) + (dev.fallback ? ". " : " (Kalshi " + cents(k.price) + "). ") : "") + "</p>" +
    '<div class="sizes" role="group" aria-label="Test size">' + [2, 5, 10].map((n) => '<button class="chip' + (dev.size === n ? " on" : "") + '" data-size="' + n + '" aria-pressed="' + (dev.size === n) + '">' + n + " mUSDC</button>").join("") + "</div>" +
    (dev.quote && dev.quote.usdc === dev.size && dev.quote.side === k.buy ? '<p class="fine">Quote from the pool: about ' + dev.quote.tokens.toFixed(2) + " " + k.buy.toUpperCase() + " at an average " + cents(dev.quote.avgPrice) + (yesNow != null ? " (pool " + cents(yesNow) + "; the gap is price impact)." + (dev.demo ? "" : " Slippage limit 1.5%.") : ".") + "</p>" : "") +
    '<button class="primary" data-buy="' + k.buy + '"' + (dev.busy || !dev.pda || !(dev.wallet || dev.demo) ? " disabled" : "") + ">Buy " + (k.buy === "yes" ? "YES" : "NO") + " · " + dev.size + " mUSDC</button>" + (dev.pos[k.buy] && !dev.demo ? '<button class="secondary" data-sell="' + k.buy + '"' + (dev.busy ? " disabled" : "") + ">Sell my " + dev.pos[k.buy].toFixed(2) + " " + k.buy.toUpperCase() + " back to the pool</button>" : "") + '<p class="fine">Test sizes into a small devnet pool, so you can see the price move.' + (st.pinTicker ? "" : " On Kalshi your $" + st.stake.toLocaleString("en-US") + " buys about " + Math.round(st.stake / k.price).toLocaleString("en-US") + " contracts.") + "</p>" + held;
  const s4 = dev.resolved ? "<p>Resolved <b>" + esc(String(dev.winner).toUpperCase()) + "</b>, the same as Kalshi's official result.</p>" + ((k.buy === "yes" ? dev.pos.yes : dev.pos.no) && dev.winner === k.buy && !dev.demo ? '<button class="primary" data-claim' + (dev.busy ? " disabled" : "") + ">Claim winnings</button>" : "")
    : (dev.fallback?.standing ? "<p>Kalshi settles this one at midnight ET on Jan 1, 2027 (after judging). Our keeper then writes the same result on-chain; winners claim 1 mUSDC per token. " : "<p>At 5 pm ET Kalshi settles. Our keeper writes the same result on-chain; winners claim 1 mUSDC per token. ") + '<a href="/markets" data-nav>Past markets</a></p>';
  const log = dev.log.map((l) => "<li>" + esc(l.text) + (l.sig ? " " + ext(solscan("tx", l.sig), "tx") : "") + "</li>").join("");
  return '<div class="scrim" data-close></div><aside class="sheet" role="dialog" aria-modal="true" aria-labelledby="sh-t"><button class="x" data-close aria-label="Close">' + ICON.x + "</button>" +
    '<h2 id="sh-t">' + q + '</h2>' + (dev.fallback ? '<div class="note"><b>' + (dev.fallback.standing ? "A different contract" : "A different strike") + ":</b> the demo wallet is short of devnet SOL to open a market for Kalshi's " + esc(dev.ticker) + ", so this uses the " + (dev.fallback.standing ? "long-running market already open on devnet" : "nearest strike already open on devnet") + ".</div>" : "") + '<p class="muted small">Same question as Kalshi, as an on-chain market on Solana devnet. Test money only.</p><ol class="steps">' +
    step(1, !!dev.pda, "Market on Solana", s1) + step(2, !!(dev.wallet || dev.demo), dev.demo ? "Wallet" : "Your test wallet", s2) + step(3, !!(dev.pos.yes || dev.pos.no), "Buy", s3) + step(4, dev.resolved, dev.fallback?.standing ? "Jan 1, 2027: resolve and claim" : "5 pm ET: resolve and claim", s4) + "</ol>" +
    (dev.busy ? '<p class="busy" role="status"><span class="spin"></span>' + esc(dev.busy) + "</p>" : "") + (dev.err ? '<div class="note bad" role="alert">' + esc(dev.err) + (/out of devnet SOL/i.test(dev.err) ? ' <a href="/markets" data-nav>See every market opened, traded and resolved so far</a>' : ' <button class="link" data-again>Try again</button>') + "</div>" : "") +
    (dev.err && /devnet SOL|test funds/.test(dev.err) ? '<div class="note">This exact flow ran end to end from the live site on Dec 6: Kalshi\'s KXSOLD-26DEC0617-T60.9999 opened on Solana devnet at Kalshi\'s 68¢ (' + ext(solscan("tx", "5hxqUi19sA6xbBfhequ1Cs5cUPAPPg5XkxcTUQQeQAGdATW83qRXmoU82iXiKBH8HM8kkMZ989MmB3UdnmeXtNt8"), "tx") + "), a fresh test wallet was funded (" + ext(solscan("tx", "39sJSHmnK9a9QNPJSSPAwpmK6mYRMkWf5rYBKv2N6cm6vWUYvu4HnYWqFoKdqebHv26xRwLsRgoyjKp2iNZNhy4i"), "tx") + "), 7.08 YES were bought for 5 mUSDC (" + ext(solscan("tx", "4AjQpFa2QmhwToYT42BrgnjDJLhbVUwCuhWTpGuU5aYtmPBQupg3N5qHcqnAwZNfbm3SU5mWmxGW4oX6csEG2FN"), "tx") + "), the keeper resolved it YES to Kalshi's result and the winnings were claimed (" + ext(solscan("tx", "5Bm5Cy2pjkrGfuHN8C19KRDpbiGz9ngvKcfzdd7rBK2dP8gsiuBCNJ8aykV86hKsUoebReLfA4RnsEBcUAt4iPte"), "tx") + ').</div>' : "") +
    (dev.err && dev.lastRun ? '<div class="note">The most recent ' + esc(dev.lastRun.ticker.split("-")[0].replace("KX", "").replace(/D$/, "")) + " market ran end to end: “" + esc(dev.lastRun.question.replace(">=", "at or above").replace("5pm", "5 pm")) + "” for " + new Date(dev.lastRun.endTs * 1000).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" }) + ", resolved <b>" + esc(String(dev.lastRun.winner).toUpperCase()) + "</b> on-chain to Kalshi's result. " + ext(solscan("account", dev.lastRun.pda), "Market account") + ' · <a href="/markets" data-nav>every market, trade and resolution</a></div>' : "") +
    (log ? '<ul class="log">' + log + "</ul>" : "") + "</aside>";
}

function bindSheet(_c: Card) {
  root.querySelectorAll<HTMLElement>("[data-close]").forEach((b) => (b.onclick = () => { if (b.classList.contains("scrim") && Date.now() - sheetAt < 700) return; closeSheet(); }));
  root.querySelector<HTMLButtonElement>("[data-buy]")?.addEventListener("click", (e) => buy((e.currentTarget as HTMLElement).dataset.buy as "yes" | "no"));
  root.querySelector<HTMLButtonElement>("[data-claim]")?.addEventListener("click", claim);
  root.querySelector<HTMLButtonElement>("[data-sell]")?.addEventListener("click", (e) => sell((e.currentTarget as HTMLElement).dataset.sell as "yes" | "no"));
  root.querySelectorAll<HTMLButtonElement>("[data-size]").forEach((b) => (b.onclick = () => { dev.size = Number(b.dataset.size); dev.quote = null; renderTrade(); refresh(); }));
  root.querySelector<HTMLButtonElement>("[data-again]")?.addEventListener("click", () => { dev.err = ""; dev.pda ? refresh() : prepare(); });
}

// ------------------------------------------------------------------ markets
let mkTimer = 0;
async function renderMarkets() {
  let j: any = null, err = "";
  try { const r = await fetch("/api/markets"); j = await r.json(); if (!r.ok) throw new Error(j.error); } catch (e) { err = (e as Error).message || "devnet did not answer"; }
  if (route() !== "/markets") return;
  const ms = (j?.markets || []) as any[];
  clearTimeout(mkTimer);
  if (ms.some((m) => !m.resolved && m.endTs < Date.now() / 1000)) mkTimer = window.setTimeout(() => { if (route() === "/markets" && document.visibilityState === "visible") renderMarkets(); }, 15000);
  const now = Date.now() / 1000;
  const done = ms.filter((m) => m.resolved), match = done.filter((m) => m.matchesKalshi).length;
  const row = (m: any) => {
    const after = m.resolvedAt ? Math.max(0, m.resolvedAt - m.endTs) : null;
    const status = m.resolved ? '<b class="' + (m.matchesKalshi ? "up" : "dn") + '">' + esc(String(m.winner).toUpperCase()) + "</b>" + (m.resolveSig ? " " + ext(solscan("tx", m.resolveSig), "tx") : "") + (after != null ? '<span class="small muted">on Solana ' + (after < 3600 ? Math.round(after / 60) + " min" : (after / 3600).toFixed(1) + " h") + " after 5\u00a0pm</span>" : "") : m.endTs < now ? '<span class="waiting"><span class="spin"></span>5\u00a0pm passed: waiting for Kalshi\'s official result</span>' : "open, YES " + cents(m.price);
    const k = m.kalshi;
    const kal = k ? (k.result ? "Kalshi " + esc(k.result.toUpperCase()) + (k.settle ? " at " + strikeTxt(k.settle) : "") : "Kalshi pending") : "";
    return "<tr><td><span class=\"q\">" + esc(m.question) + '</span><span class="mono small">' + ext("https://kalshi.com/markets/" + String(m.ticker).split("-")[0].toLowerCase(), esc(m.ticker)) + "</span></td><td>" + Math.round(m.initialPriceBps / 100) + "¢</td><td>" + status + '<span class="small muted">' + kal + "</span></td><td>" + ext(solscan("account", m.pda), "market") + "</td></tr>";
  };
  root.innerHTML = shell('<section class="wrap"><h1>Every contract, end to end on Solana</h1><p class="lede">Each row is a real Kalshi “price at 5 pm ET” contract, opened as a pm-AMM market on Solana devnet at Kalshi\'s mid price (halfway between bid and ask), then resolved on-chain to Kalshi\'s official result.</p>' +
    (err ? '<div class="note bad">' + esc(err) + "</div>" : "") +
    (ms.length ? '<p class="tally"><b>' + ms.length + "</b> markets · <b>" + done.length + "</b> resolved · <b>" + match + "</b> of " + done.length + " match Kalshi</p><div id=\"mine\"></div>" : err ? "" : '<div class="note">No markets yet. <a href="/" data-nav>Open one from the Trade page</a>.</div>') +
    (ms.length ? '<div class="scroll"><table class="mk"><thead><tr><th>Contract</th><th>Opened at</th><th>Result</th><th></th></tr></thead><tbody>' + ms.map(row).join("") + "</tbody></table></div>" : "") +
    '<h2>How it works</h2><ul class="plain"><li><b>Program:</b> pm-AMM by PREDICT ' + ext(solscan("account", j?.programId || "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y"), "GV1F…N16y") + ", a prediction-market AMM whose liquidity tightens as 5 pm gets closer, built for exactly this kind of price-by-a-deadline question.</li>" +
    "<li><b>Resolution:</b> after 5 pm ET our keeper reads Kalshi's result for the ticker stored in the market's on-chain name and resolves the market. The market's authority is our builder wallet, so this is a trusted keeper, not an oracle.</li>" +
    "<li><b>Why Solana:</b> the perp you would open (Phoenix, Drift and others) is already on Solana; the capped contract sits next to it in the same wallet, trades confirm in seconds and cost a fraction of a cent.</li></ul></section>");
  if (localStorage.getItem("capped-burner") && ms.length) mine(ms).catch(() => {});
}

// This browser's test wallet on /markets: what it holds in each market, and a claim button once a market resolves its way.
const claims: Record<string, { sig: string; usdc: number }> = (() => { try { return JSON.parse(localStorage.getItem("capped-claims") || "{}"); } catch { return {}; } })();
async function mine(ms: any[]) {
  const el = () => root.querySelector<HTMLElement>("#mine");
  const x = await devnetMod();
  const { address, out } = await x.holdings(ms.map((m) => m.pda));
  if (route() !== "/markets" || !el()) return;
  const rows = ms.filter((m) => out[m.pda].yes > 0 || out[m.pda].no > 0 || claims[m.pda]).map((m) => {
    const h = out[m.pda], held = [h.yes ? h.yes.toFixed(2) + " YES" : "", h.no ? h.no.toFixed(2) + " NO" : ""].filter(Boolean).join(" and ");
    const win = m.resolved ? (m.winner === "yes" ? h.yes : h.no) : 0;
    let s = "";
    if (claims[m.pda]) s = "Claimed " + claims[m.pda].usdc.toFixed(2) + " mUSDC " + ext(solscan("tx", claims[m.pda].sig), "tx");
    else if (!m.resolved) s = "You hold " + held + ". Open until 5\u00a0pm ET.";
    else if (win > 0) s = "You hold " + held + ". Resolved " + String(m.winner).toUpperCase() + ': <button class="primary small" data-claimpda="' + esc(m.pda) + '" data-amt="' + win + '">Claim ' + win.toFixed(2) + " mUSDC</button>";
    else s = "You held " + held + ". Resolved " + String(m.winner).toUpperCase() + ": this stake is lost, nothing more.";
    return "<li><b>" + esc(m.question) + "</b> " + s + "</li>";
  });
  el()!.innerHTML = rows.length ? '<div class="mine"><h2>Your test wallet in this browser</h2><p class="small muted">' + ext(solscan("account", address), '<span class="mono">' + address.slice(0, 4) + "…" + address.slice(-4) + "</span>") + ' · devnet, test money</p><ul class="plain">' + rows.join("") + '</ul><p class="mine-msg small" role="status"></p></div>' : "";
  el()!.querySelectorAll<HTMLButtonElement>("[data-claimpda]").forEach((b) => (b.onclick = async () => {
    const pda = b.dataset.claimpda!, amt = Number(b.dataset.amt); b.disabled = true; b.textContent = "Claiming…";
    try { const sig = await x.claimQuiet(pda); claims[pda] = { sig, usdc: amt }; localStorage.setItem("capped-claims", JSON.stringify(claims)); mine(ms); }
    catch (e) { b.disabled = false; b.textContent = "Claim"; const m = el()?.querySelector(".mine-msg"); if (m) m.textContent = x.friendlyError(e); }
  }));
}

// ------------------------------------------------------------------ wall
async function renderWall() {
  let ts: any[] = [];
  try { ts = await wallData(); } catch { /* shown below */ }
  if (route() !== "/wall") return;
  const n = st.numbers?.wall;
  const right = ts.filter((t) => t.right).length;
  if (FILM === "wall" && ts.length) {
    root.innerHTML = '<main><section class="wrap wide"><h1 class="wall-h"><span class="risk" data-count>0</span> test positions liquidated before 5\u00a0pm ET <span class="muted">of ' + (n ? n.positions_tested.toLocaleString("en-US") : "") + '</span><span class="wall-right"> · <b class="safe">' + right + '</b> were right at 5\u00a0pm</span></h1>' + wallHtml(ts) + "</section></main>";
    const c = root.querySelector<HTMLElement>("[data-count]")!, N = ts.length, wall = root.querySelector(".wall")!;
    wall.classList.add("hold");
    addEventListener("keydown", (e) => {
      if (e.key !== "g") return;
      wall.classList.remove("hold");
      const t0 = performance.now();
      const tick = (now: number) => { const k = Math.max(0, Math.min(N, Math.floor((now - t0 - 400) / 14) + 1)); c.textContent = String(k); if (k < N) requestAnimationFrame(tick); else setTimeout(() => wall.classList.add("lit"), 900); };
      requestAnimationFrame(tick);
    }, { once: true });
    return;
  }
  root.innerHTML = shell('<section class="wrap wide"><p class="eyebrow">Real prices · ' + (n ? fmtRange(n.period) : "Jun–Dec 2026") + '</p><h1 class="wall-h"><span class="risk">' + ts.length + "</span> test positions liquidated before 5\u00a0pm ET" + (n ? ' <span class="muted">of ' + n.positions_tested.toLocaleString("en-US") + "</span>" : "") + "</h1>" +
    '<p class="lede">Each tile is one position from the liquidation check: a real day, the real Coinbase price path from when it opened to 5\u00a0pm ET, the dashed liquidation price and the minute it was hit. <b class="safe">' + right + "</b> of them (outlined) ended on the trader's side at 5\u00a0pm anyway. Test positions on real prices, not real traders.</p>" +
    (ts.length ? wallHtml(ts) : '<div class="note bad">The wall did not load.</div>') + '<p class="fine">Data: scripts/wall.py on the stage-3 windows. <a href="/proof" data-nav>Proof</a></p></section>');
}

// ------------------------------------------------------------------ proof
function fmtRange(s: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})\.\.(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return s;
  const f = (y: string, mo: string, d: string, yr: boolean) => new Date(Date.UTC(+y, +mo - 1, +d)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: yr ? "numeric" : undefined, timeZone: "UTC" });
  return f(m[1], m[2], m[3], m[1] !== m[4]) + " – " + f(m[4], m[5], m[6], true);
}
let mkInfo: any = undefined;
function devnetStatus() {
  if (mkInfo === undefined) { mkInfo = null; fetch("/api/markets").then((r) => r.json()).then((j) => { mkInfo = j; if (route() === "/proof") render(); }).catch(() => {}); return ""; }
  if (!mkInfo?.builder) return "";
  const now = Date.now() / 1000, open = (mkInfo.markets || []).filter((m: any) => !m.resolved && m.endTs > now).sort((a: any, b: any) => a.endTs - b.endTs);
  const b = mkInfo.builder, can = Math.floor(b.sol / mkInfo.marketCostSol);
  const when = (t: number) => new Date(Math.ceil(t / 60) * 60000).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET";
  return '<p class="fine">Devnet status, live: the demo\'s builder wallet holds ' + b.sol.toFixed(4) + " devnet SOL and " + Math.round(b.usdc).toLocaleString("en-US") + " mUSDC; a new market costs about " + mkInfo.marketCostSol + " SOL, so it can open " + can + " more. " + (open.length ? open.length + " market" + (open.length > 1 ? "s" : "") + " open; the next closes " + when(open[0].endTs) + "." : "No market is open right now.") + (open.length > 1 && open[open.length - 1].endTs - open[0].endTs > 3600 ? " The last closes " + when(open[open.length - 1].endTs) + "." : "") + " The hourly keeper first keeps one long-running market open (Kalshi's SOL price on Jan 1, 2027), then opens each day's at-the-money markets once the wallet holds 0.06 SOL. Solana's public devnet faucets no longer serve scripts; the keeper asks the pm-AMM faucet for devnet SOL each hour while the wallet is low. " + '<a href="/markets" data-nav>All markets</a></p>';
}
function proofHtml() {
  const n = st.numbers;
  if (!n) return '<section class="wrap"><h1>Proof</h1><p class="muted">Loading…</p></section>';
  const lo = n.liquidation_odds, cal = lo.calibration;
  const W = 340, H = 250, L = 58, R = 10, T = 10, B = 40, mx = 0.5, o = 0.03;
  const X = (p: number) => L + ((p + o) / (mx + o)) * (W - L - R), Y = (p: number) => T + (1 - (p + o) / (mx + o)) * (H - T - B);
  const grid = [0, 0.1, 0.2, 0.3, 0.4, 0.5].map((p) => '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(p) + '" y2="' + Y(p) + '" class="g"/><text x="' + (L - 6) + '" y="' + (Y(p) + 4) + '" text-anchor="end">' + Math.round(p * 100) + '%</text><text x="' + X(p) + '" y="' + (H - 24) + '" text-anchor="middle">' + Math.round(p * 100) + "%</text>").join("");
  const dots = cal.buckets.map((b: any) => '<circle cx="' + X(b.said) + '" cy="' + Y(b.happened) + '" r="' + Math.max(4, Math.min(11, Math.sqrt(b.n) / 8)) + '" class="dot"><title>' + b.n + " windows: said " + (b.said * 100).toFixed(1) + "%, happened " + (b.happened * 100).toFixed(1) + "%</title></circle>").join("");
  const calSvg = '<figure class="chart sq"><svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Calibration of liquidation odds">' + grid + '<line x1="' + X(0) + '" y1="' + Y(0) + '" x2="' + X(mx) + '" y2="' + Y(mx) + '" class="diag"/>' + dots + '<text x="' + (L + W - R) / 2 + '" y="' + (H - 4) + '" text-anchor="middle">what the card said</text><text transform="rotate(-90)" x="' + -(T + (H - T - B) / 2) + '" y="14" text-anchor="middle">what happened</text></svg><figcaption>Dots: how often liquidation really happened. Dashed line: perfect.</figcaption></figure>';
  const calRows = cal.buckets.map((b: any) => '<tr><td class="nw">' + Math.round(b.lo * 100) + "–" + Math.round(b.hi * 100) + "%</td><td>" + b.n.toLocaleString("en-US") + "</td><td>" + (b.said * 100).toFixed(b.said < 0.01 ? 2 : 1) + "%</td><td><b>" + (b.happened * 100).toFixed(b.happened < 0.01 ? 2 : 1) + "%</b></td></tr>").join("");
  const minus = (x: number) => (x < 0 ? "−" : "") + Math.abs(x).toFixed(5);
  const pStart = (s: string) => { const m = /([A-Z][a-z]{2})\S*\s*(\d{4})/.exec(s); return m ? Date.parse(m[1] + " 1, " + m[2]) : 0; };
  const tRows = [...lo.tests].sort((x: any, y: any) => pStart(x.period) - pStart(y.period)).map((t: any) => '<tr><td class="nw">' + esc(t.period) + '</td><td class="hide-sm">' + t.windows.toLocaleString("en-US") + "</td><td>" + t.brier_app.toFixed(5) + "</td><td>" + t.brier_base_rate.toFixed(5) + '</td><td class="hide-sm">' + (t.brier_kalshi_implied != null ? t.brier_kalshi_implied.toFixed(5) : "–") + '</td><td class="nw">' + minus(t.ci_app_minus_base_rate[0]) + " to " + minus(t.ci_app_minus_base_rate[1]) + "</td></tr>").join("");
  const oc = n.onchain;
  const ocHtml = oc ? '<p class="lede"><b>' + oc.markets + "</b> real Kalshi contracts opened on Solana devnet, <b>" + oc.resolved + "</b> resolved on-chain, <b>" + oc.matches + "</b> of " + oc.resolved + " the same as Kalshi's official result; " + oc.transactions + " transactions in total. " + '<a href="/markets" data-nav>See every one</a></p>' : "";
  const wm = n.worst_move, rb = n.right_but_liquidated;
  const LR = real.live?.results as any[] | undefined, LL = real.live?.latest;
  const fwd = LL ? '<div class="board-strip"><b>Scored forward, on real positions:</b> ' + (LR && LR.length ? LR.slice(-3).reverse().map((x) => esc(x.date) + ": the card expected " + x.expected.toFixed(0) + " liquidations of " + x.positions.toLocaleString("en-US") + " open Jupiter positions, Jupiter liquidated " + x.liquidated).join("; ") + "." : "every open Jupiter Perps position gets the card's odds before 5 pm ET each day, committed to git first; Jupiter's own liquidations decide.") + ' <a href="/live" data-nav>Live board and daily results</a></div>' : "";
  return '<section class="wrap"><h1>Proof</h1>' + fwd + ocHtml + devnetStatus() +
    '<h2>Are the liquidation odds right?</h2><p class="lede">On ' + cal.windows.toLocaleString("en-US") + " real windows from Jun 1 to Dec 5, 2026 (SOL, BTC, ETH; 3× to 20×; 1 to 24 hours before 5 pm ET), months the card's fit never saw, it expected <b>" + Math.round(cal.said_total) + "</b> liquidations and <b>" + cal.happened_total + "</b> happened. Before recalibration it said " + Math.round(lo.calibration_raw.said_total) + " where " + lo.calibration_raw.happened_total + " happened (" + lo.calibration_raw.windows.toLocaleString("en-US") + " windows, all of 2026) and was far too low under 5%.</p><div class=\"pair\">" + calSvg +
    '<div class="scroll"><table class="t"><thead><tr><th>Card said</th><th>Windows</th><th>Average said</th><th>Happened</th></tr></thead><tbody>' + calRows + "</tbody></table></div></div>" +
    "<h2>Is it better than the simple answer?</h2><p>Simple answer: how often the same position was liquidated over the last 30 days. Score: Brier, lower is better; interval is a 95% bootstrap by day.</p>" +
    '<p class="lede">Recalibrated card, fit on ' + esc(fmtRange(lo.recalibrated.fit_period)) + ' only, tested on ' + esc(fmtRange(lo.recalibrated.test.period)) + ': Brier <b>' + lo.recalibrated.test.brier_card.toFixed(5) + "</b> vs " + lo.recalibrated.test.brier_base_rate.toFixed(5) + " for the 30-day rate; card minus rate " + minus(lo.recalibrated.test.ci_card_minus_base_rate[0]) + " to " + minus(lo.recalibrated.test.ci_card_minus_base_rate[1]) + ' (95%). ' + esc(lo.recalibrated.verdict) + '</p><p class="muted">Before recalibration:</p>' +
    '<div class="scroll"><table class="t"><thead><tr><th>Period</th><th class="hide-sm">Windows</th><th>Card</th><th>30-day rate</th><th class="hide-sm">Kalshi-implied</th><th>Card − rate, 95% CI</th></tr></thead><tbody>' + tRows + "</tbody></table></div>" +
    '<p class="verdict">' + esc(lo.verdict) + "</p>" +
    "<h2>What we tried that did not hold up</h2><ul class=\"plain\"><li>A “95% worst move before 5 pm” band: " + wm.improvement_pct + "% lower loss than 30-day history on " + wm.windows.toLocaleString("en-US") + " windows in " + esc(wm.period) + ", not significant, and the band was crossed " + (wm.breach_app * 100).toFixed(1) + "% of the time instead of 5%. Not shown in the app.</li>" +
    "<li>Volatility-scaled “safe leverage”: " + (n.safe_leverage.liq_rate_vol_scaled * 100).toFixed(2) + "% liquidations vs " + (n.safe_leverage.liq_rate_fixed_10x * 100).toFixed(2) + "% at a fixed 10× in " + esc(n.safe_leverage.period) + ", not significant.</li>" +
    "<li>Beating Kalshi's own prices (realised volatility, calibration, a second venue): ties on every test. That is why the contract is opened at Kalshi's mid price.</li>" +
    "<li>Liquidated but right by 5 pm: " + rb.all.liquidated_but_right_at_5pm + " of " + rb.all.liquidated + " liquidations in " + esc(fmtRange(rb.period)) + " ended on the trader's side at 5 pm. Rare, so the case for the capped contract is the known maximum loss, not this. <a href=\"/wall\" data-nav>See all " + rb.all.liquidated + " liquidations</a></li></ul>" +
    '<h2>Data</h2><ul class="plain"><li>Prices: Coinbase Exchange 1-minute candles. Contracts and results: Kalshi public API (KXSOLD, KXBTCD, KXETHD).</li><li>Labels are what the real price did, not ours. Assumptions: 0.5% maintenance margin, no fees or funding.</li><li>Reproduce: <span class="mono">python3 data/evaluate_baserate.py; python3 data/stats_card.py; python3 data/evaluate_recal.py; python3 scripts/numbers.py</span></li></ul></section>';
}

// ------------------------------------------------------------------ real positions (Jupiter Perps + Phoenix, Solana mainnet)
const real = { featured: undefined as any, live: null as any, wallet: localStorage.getItem("cap-wallet") || "", res: null as any, err: "", busy: false, cards: {} as Record<string, Card> };
const mainnet = (k: "tx" | "account", v: string) => "https://solscan.io/" + k + "/" + v;
const short = (a: string) => a.slice(0, 4) + "…" + a.slice(-4);
const levTxt = (x: number | null) => (x && x >= 0.1 ? (x >= 10 ? Math.round(x) : x.toFixed(1)) + "×" : "");
async function loadReal() {
  const [f, l] = await Promise.allSettled([fetch("/api/featured").then((r) => r.json()), fetch("/api/live").then((r) => r.json())]);
  real.featured = f.status === "fulfilled" && f.value && !f.value.error ? f.value : null;
  real.live = l.status === "fulfilled" && !l.value.error ? l.value : null;
  const fa = real.featured?.positions?.[0]?.asset; if (fa) await cardFor(fa);
  if (document.activeElement?.tagName === "INPUT") return; // never re-render under someone typing
  if (route() === "/") renderTrade(); else if (route() === "/live") renderLive(); else if (route() === "/proof") render();
}
async function cardFor(asset: string): Promise<Card | null> {
  if (st.card?.asset === asset) return (real.cards[asset] = st.card);
  if (real.cards[asset] && Date.now() - Date.parse(real.cards[asset].fetchedAt) < 60000) return real.cards[asset];
  try { const r = await fetch("/api/card?asset=" + asset); if (r.ok) real.cards[asset] = await r.json(); } catch {}
  return real.cards[asset] || null;
}
async function checkWallet(w: string) {
  real.wallet = w.trim(); real.err = ""; real.res = null; real.busy = true; renderTrade();
  try {
    const r = await fetch("/api/positions?wallet=" + encodeURIComponent(real.wallet)); const j = await r.json();
    if (!r.ok) throw new Error(j.error || "the venues did not answer");
    await Promise.all([...new Set<string>(j.positions.map((p: any) => p.asset))].map(cardFor));
    real.res = j; localStorage.setItem("cap-wallet", real.wallet);
    if (route() === "/" && !st.sheet) history.replaceState({}, "", "/?wallet=" + encodeURIComponent(real.wallet));
  } catch (e) { real.err = (e as Error).message; }
  real.busy = false; renderTrade();
  root.querySelector("#wallet-res")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}
async function connect(kind: "phantom" | "solflare") {
  const w = window as any, prov = kind === "phantom" ? w.phantom?.solana || (w.solana?.isPhantom ? w.solana : null) : w.solflare;
  if (!prov) { real.err = (kind === "phantom" ? "Phantom" : "Solflare") + " is not installed in this browser. Paste your wallet address instead."; renderTrade(); return; }
  try { const r = await prov.connect(); const pk = (r?.publicKey || prov.publicKey)?.toString(); if (!pk) throw new Error("no address"); checkWallet(pk); }
  catch (e) { real.err = "The wallet did not connect (" + ((e as Error).message || "cancelled") + "). Paste the address instead."; renderTrade(); }
}
/** The capped version of a position: the Kalshi 5 pm contract that pays in the same direction. */
function capLine(p: any) {
  const c = real.cards[p.asset] || (st.card?.asset === p.asset ? st.card : null);
  if (!c || !c.ladder.event) return '<p class="fine">Capped version: Kalshi has no open 5 pm ET contract for ' + esc(p.asset) + " right now.</p>";
  const k = contractFor(c, p.side, true);
  if (!k) return "";
  return '<p class="capline"><b>Capped version:</b> ' + (k.buy === "yes" ? "YES" : "NO") + " on “" + esc(p.asset) + " at or above " + strikeTxt(k.m.strike) + " at 5 pm ET” for " + cents(k.price) + " per $1 on " + ext(c.ladder.event!.url, "Kalshi") + ". Most you can lose is what you put in; no liquidation. " +
    '<button class="link" data-cap="' + esc(p.asset) + "|" + esc(p.side) + "|" + esc(k.m.ticker) + '">Try it on Solana devnet</button></p>';
}
function posCard(p: any, hero = false) {
  const odds = p.liq ? '<p class="big' + (p.odds >= 0.05 ? " risk" : "") + '">' + pctTxt(p.odds) + '</p><p class="cap1">chance ' + (p.venue === "Phoenix" ? "Phoenix" : "Jupiter") + " liquidates it before 5 pm ET</p>"
    : '<p class="big">No liquidation price</p><p class="cap1">' + esc(p.venue) + " shows none for this position: the account's collateral covers it at any price today.</p>";
  const acct = p.venueKey === "jupiter" ? ext(mainnet("account", p.position), "position account " + short(p.position)) : ext("https://app.phoenix.trade", "Phoenix");
  const facts = "<dl>" +
    "<div><dt>Position</dt><dd>" + (p.sizeUsd ? usd0(p.sizeUsd) + " " : "") + esc(p.asset) + " " + esc(p.side) + (p.leverage >= 1 ? ", " + levTxt(p.leverage) : p.collateralUsd ? ", account equity " + usd0(p.collateralUsd) : "") + " on " + esc(p.venue) + "</dd></div>" +
    "<div><dt>" + esc(p.venue) + " liquidates at</dt><dd>" + (p.liq && Math.abs(p.distancePct) >= 100 ? "out of reach today <small>(" + esc(p.venue) + " reports " + strikeTxt(p.liq) + ", more than double the distance to zero from " + strikeTxt(p.spot) + ")</small>" : p.liq ? strikeTxt(p.liq) + " <small>" + (p.distancePct > 0 ? "+" : "−") + Math.abs(p.distancePct).toFixed(1) + "% from " + strikeTxt(p.spot) + (p.priceSource ? " (" + esc(p.priceSource) + ")" : "") + "</small>" : "no liquidation price (collateral covers it)") + "</dd></div>" +
    (p.entry ? "<div><dt>Entry</dt><dd>" + strikeTxt(p.entry) + (p.pnlUsd != null && !isNaN(p.pnlUsd) ? " <small>PnL " + (p.pnlUsd >= 0 ? "+" : "") + usd0(p.pnlUsd) + "</small>" : "") + "</dd></div>" : "") +
    "</dl>";
  const fine = '<p class="fine">Liquidation price: ' + esc(p.liqSource) + (p.crossMargin && p.liq ? " (cross-margin: Phoenix liquidates the whole account, so this price already counts the account's other positions)" : "") + ". Read live from Solana mainnet at " + new Date(real.res?.at || Date.now()).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }) + " ET. " + acct + (hero && real.featured?.boardOdds != null ? ". The " + new Date(real.featured.snapshotAt).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }) + " ET board said " + pctTxt(real.featured.boardOdds) + "; this card is re-read live, with the price and time left now" : "") + (p.liq && Math.abs(p.distancePct) < 4.5 ? ". " + (p.leverage >= 1 ? "It was opened at " + levTxt(p.leverage) + ", but at " : "At ") + Math.abs(p.distancePct).toFixed(1) + "% from liquidation it now carries the risk of a fresh " + Math.round(100 / Math.abs(p.distancePct)) + "× position; the odds were back-tested on 3–20× (about 4.5% or more from liquidation), so the daily forward test on the " + '<a href="/live" data-nav>live board</a> scores this range separately' : "") + ".</p>";
  return '<article class="ticket perp' + (hero ? " hero-pos" : "") + '">' + (hero ? "" : "<h2>" + esc(p.asset) + " " + esc(p.side) + " · " + esc(p.venue) + "</h2>" + odds) + facts + capLine(p) + fine + "</article>";
}
function realHtml() {
  const f = real.featured, L = real.live?.latest;
  let h = '<div class="real">';
  if (f === undefined) h += '<div class="skel hero-skel"></div>';
  else if (f && f.positions?.[0]) {
    const p = f.positions[0];
    h += '<p class="eyebrow">Live on Solana mainnet · a real open position, read ' + new Date(f.at).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }) + ' ET</p><h1 class="hero-h">This ' + usd0(p.sizeUsd) + " " + esc(p.asset) + " " + esc(p.side) + " on " + esc(p.venue) + " has a <em>" + pctTxt(p.odds) + "</em> chance of being liquidated before 5 pm ET.</h1>" + posCard(p, true);
  }
  h += '<form class="wallet" data-wallet><label for="wal">Check your own positions on Jupiter Perps and Phoenix</label><div class="wrow"><input id="wal" name="w" autocomplete="off" spellcheck="false" placeholder="Paste a Solana wallet address" value="' + esc(real.wallet) + '"><button class="primary" type="submit"' + (real.busy ? " disabled" : "") + ">" + (real.busy ? "Reading…" : "Check") + '</button></div><p class="wbtns"><button type="button" class="link" data-connect="phantom">Connect Phantom</button> · <button type="button" class="link" data-connect="solflare">Connect Solflare</button> · read-only: we only read the public address' + (f?.wallet ? ' · <button type="button" class="link" data-try="' + esc(f.wallet) + '">try the wallet above</button>' : "") + "</p></form>";
  h += '<div id="wallet-res">';
  if (real.err) h += '<div class="note bad" role="status">' + esc(real.err) + "</div>";
  if (real.res) {
    const all = real.res.positions as any[], ps = ((f) => (f.length ? f : all))(all.filter((p) => !(p.sizeUsd != null && p.sizeUsd < 10))), tiny = all.length - ps.length;
    const down = Object.entries(real.res.venues).filter(([, v]) => v !== "ok").map(([k]) => k);
    h += ps.length ? '<p class="meta"><b>' + ps.length + " open SOL/ETH/BTC position" + (ps.length > 1 ? "s" : "") + "</b> for " + esc(short(real.res.wallet)) + " · 5 pm ET in " + countdown(real.res.hoursLeft) + '</p><div class="tickets">' + ps.map((p) => posCard(p)).join("") + "</div>" + (tiny ? '<p class="fine">' + tiny + " more position" + (tiny > 1 ? "s" : "") + " under $10 (cross-margin dust) not shown.</p>" : "")
      : '<div class="note">No open SOL, ETH or BTC perp on Jupiter Perps or Phoenix for ' + esc(short(real.res.wallet)) + " (Capped reads only these three markets). Try the calculator below with a position you are thinking about.</div>";
    const rl = (real.res.recentLiquidations || []) as any[];
    if (rl.length) h += '<div class="note bad"><b>Jupiter liquidated this wallet ' + (rl.length > 1 ? rl.length + " times" : "once") + " in the last 7 days:</b><ul class=\"liqs\">" + rl.map((q) => "<li>" + (q.sizeUsd ? usd0(q.sizeUsd) + " " : "") + esc(q.asset) + " " + esc(q.side) + " at " + strikeTxt(q.price) + ", " + new Date(q.time * 1000).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET" + (q.pnlUsd != null ? " (PnL " + usd0(q.pnlUsd) + ")" : "") + " · " + ext(mainnet("tx", q.tx), "transaction") + "</li>").join("") + "</ul></div>";
    if (ps.length) h += '<p class="fine">For a venue or wallet screen: the same odds as a small card, ' + ext("/embed?wallet=" + encodeURIComponent(real.res.wallet), "/embed?wallet=" + esc(short(real.res.wallet))) + " (drop it in an iframe next to the position), or as a Solana Action (Blink) at " + ext("/api/actions/odds", "/api/actions/odds") + ".</p>";
    if (down.length) h += '<p class="fine">Not read just now: ' + esc(down.join(", ")) + ".</p>";
  }
  h += "</div>";
  if (L) h += '<p class="board-strip"><b>' + L.summary.positions.toLocaleString("en-US") + "</b> open SOL/ETH/BTC positions on Jupiter Perps (" + usd0(L.summary.sizeUsd) + ") at " + new Date(L.at).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }) + " ET. The card expects <b>" + Math.round(L.summary.expectedLiquidations) + '</b> of them to be liquidated before 5 pm ET. <a href="/live" data-nav>See the board and how each day turned out</a></p>';
  return h + "</div>";
}
function bindReal() {
  const fm = root.querySelector<HTMLFormElement>("[data-wallet]");
  if (fm) fm.onsubmit = (e) => { e.preventDefault(); const v = (fm.elements.namedItem("w") as HTMLInputElement).value; if (v.trim()) checkWallet(v); else { real.err = "Paste a Solana wallet address first (32 to 44 letters and digits), or connect Phantom or Solflare."; real.res = null; renderTrade(); root.querySelector("#wallet-res")?.scrollIntoView({ block: "nearest", behavior: "smooth" }); (root.querySelector("#wal") as HTMLInputElement | null)?.focus(); } };
  root.querySelectorAll<HTMLButtonElement>("[data-connect]").forEach((b) => (b.onclick = () => connect(b.dataset.connect as any)));
  root.querySelectorAll<HTMLButtonElement>("[data-try]").forEach((b) => (b.onclick = () => checkWallet(b.dataset.try!)));
  root.querySelectorAll<HTMLButtonElement>("[data-cap]").forEach((b) => (b.onclick = async () => {
    const [a, s, t] = b.dataset.cap!.split("|"); st.side = s as Side; st.strikeShift = 0; st.pinTicker = t || "";
    if (st.asset !== a || real.cards[a]) { st.asset = a; st.card = real.cards[a] || null; }
    save(); openSheet(); if (!st.card) load();
  }));
}

// ------------------------------------------------------------------ live board + daily results
async function renderLive() {
  if (route() !== "/live") return;
  if (!real.live) { await loadReal(); if (!real.live) { root.innerHTML = shell('<section class="wrap"><h1>Live board</h1><div class="note bad">The board did not load. <a href="/live" data-nav>Try again</a></div></section>'); return; } }
  const L = real.live.latest, R = (real.live.results || []) as any[], C: Record<string, number> = Object.fromEntries(L.columns.map((c: string, i: number) => [c, i]));
  const at = (t: string) => new Date(t).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET";
  const res = R.length ? '<table class="board"><thead><tr><th>5 pm ET of</th><th>Snapshot</th><th>Positions</th><th>Card expected</th><th>Jupiter liquidated</th><th>Brier card</th><th>Brier raw odds†</th><th>Brier constant*</th></tr></thead><tbody>' +
    R.slice().reverse().map((x) => "<tr><td>" + esc(x.date) + "</td><td>" + esc(x.snapshot.slice(0, 2) + ":" + x.snapshot.slice(2)) + " ET</td><td>" + x.positions.toLocaleString("en-US") + "</td><td>" + x.expected.toFixed(1) + "</td><td><b>" + x.liquidated + "</b></td><td>" + x.brierCard.toFixed(4) + "</td><td>" + (x.brierRaw != null ? x.brierRaw.toFixed(4) : "–") + "</td><td>" + x.brierConstant.toFixed(4) + "</td></tr>").join("") + '</tbody></table>' + (R[R.length - 1].byLeverage ? '<p class="fine">Latest day by leverage: ' + R[R.length - 1].byLeverage.map((b: any) => esc(b.leverage) + ": " + b.positions.toLocaleString("en-US") + " positions, card expected " + b.expected.toFixed(1) + (b.expectedRaw != null ? " (raw odds " + b.expectedRaw.toFixed(1) + ")" : "") + ", liquidated " + b.liquidated + (b.brierCard != null ? ", Brier card " + b.brierCard.toFixed(4) + (b.brierRaw != null ? " vs raw " + b.brierRaw.toFixed(4) : "") : "")).join("; ") + ".</p>" : "") + '<p class="fine">*A constant equal to that day\'s own liquidation rate, known only afterwards: a generous baseline. Lower Brier is better. †The barrier odds before recalibration, recomputed from the same committed snapshot; added as a second score on Dec 7 before the first day resolved, because the recalibration (fit on 3–20×) pulls odds near 100% down.</p>' +
    (R[R.length - 1].liquidations?.length ? "<h2>Liquidations on " + esc(R[R.length - 1].date) + "</h2><ul class=\"liqs\">" + R[R.length - 1].liquidations.slice(0, 12).map((q: any) => "<li>" + usd0(q.sizeUsd) + " " + esc(q.asset) + " " + esc(q.side) + ", card said " + pctTxt(q.cardOdds) + " · " + ext(mainnet("tx", q.tx), "liquidation tx") + "</li>").join("") + "</ul>" : "")
    : '<div class="note">First result: after 5 pm ET on ' + esc(new Date(L.end).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "long", day: "numeric" })) + " (Jupiter's liquidations are counted from 5:25 pm ET). Snapshots are committed to the public repo before 5 pm, so the odds cannot be changed after the fact.</div>";
  const P = real.live.progress;
  const prog = P && P.partial && Date.parse(P.end) > Date.now() - 3600000 ? '<div class="note"><b>Today so far:</b> of the ' + P.positions.toLocaleString("en-US") + " positions in the " + esc(P.snapshot.slice(0, 2) + ":" + P.snapshot.slice(2)) + " ET snapshot that is scored (the board below is newer), Jupiter has liquidated <b>" + P.liquidated + "</b> by " + at(P.until) + " (the card expects " + P.expected.toFixed(0) + " by 5 pm ET)." + (P.liquidations?.length ? "<ul class=\"liqs\">" + P.liquidations.slice(0, 8).map((q: any) => "<li>" + usd0(q.sizeUsd) + " " + esc(q.asset) + " " + esc(q.side) + ", card said " + pctTxt(q.cardOdds) + " · " + ext(mainnet("tx", q.tx), "liquidation tx") + "</li>").join("") + "</ul>" : "") + "</div>" : "";
  const rowOf = (r: any[]) => "<tr><td>" + esc(r[C.asset]) + " " + esc(r[C.side]) + "</td><td>" + usd0(r[C.sizeUsd]) + "</td><td>" + levTxt(r[C.sizeUsd] / r[C.collateralUsd]) + (r[C.sizeUsd] / r[C.collateralUsd] > 20 ? "<sup>†</sup>" : "") + "</td><td>" + strikeTxt(r[C.liqPrice]) + ' <small>' + (Math.abs(r[C.liqPrice] / L.market[r[C.asset]].spot - 1) * 100).toFixed(2) + "% away</small></td><td><b>" + pctTxt(r[C.cardOdds]) + "</b></td><td class=\"hide-sm\">" + ext(mainnet("account", r[C.position]), short(r[C.position])) + "</td></tr>";
  const rows = L.rows.slice(0, 40).map(rowOf).join("");
  const lev = (r: any[]) => r[C.sizeUsd] / r[C.collateralUsd];
  const rows20 = L.rows.filter((r: any[]) => lev(r) >= 3 && lev(r) <= 20 && Math.abs(r[C.liqPrice] / L.market[r[C.asset]].spot - 1) >= 0.045).slice(0, 10).map(rowOf).join("");
  const over20 = L.rows.slice(0, 40).filter((r: any[]) => r[C.sizeUsd] / r[C.collateralUsd] > 20).length;
  const phx = ((L.phoenix || []) as any[]).filter((q) => (q.sizeUsd || 0) >= 10);
  root.innerHTML = shell('<section class="wrap wide"><p class="eyebrow">Solana mainnet · updated every 2 hours</p><h1>Every open SOL, ETH and BTC position on Jupiter Perps</h1>' +
    '<p class="lede"><b>' + L.summary.positions.toLocaleString("en-US") + "</b> positions, " + usd0(L.summary.sizeUsd) + " in size, read straight from the Jupiter Perps program at " + at(L.at) + ". For each one: its liquidation price and the card's chance it is liquidated before 5 pm ET. Expected liquidations: <b>" + L.summary.expectedLiquidations.toFixed(1) + "</b>.</p>" +
    "<h2>How each day turned out</h2>" + prog + res +
    (rows20 ? "<h2>Most at risk in the back-tested range (3–20×, at least 4.5% from liquidation)</h2><table class=\"board\"><thead><tr><th>Position</th><th>Size</th><th>Leverage</th><th>Liquidated at</th><th>Chance by 5 pm ET</th><th class=\"hide-sm\">Account</th></tr></thead><tbody>" + rows20 + "</tbody></table>" : "") + "<h2>Most at risk at any leverage</h2><table class=\"board\"><thead><tr><th>Position</th><th>Size</th><th>Leverage</th><th>Liquidated at</th><th>Chance by 5 pm ET</th><th class=\"hide-sm\">Account</th></tr></thead><tbody>" + rows + "</tbody></table>" + (over20 ? '<p class="fine">† ' + over20 + " of these " + Math.min(40, L.rows.length) + " are above 20×, where the odds were never back-tested (the back-test used 3–20×). The daily results above score them separately, by leverage.</p>" : "") +
    '<p class="fine">Liquidation price from the position\'s on-chain fields (collateral − 0.06% close fee − borrow fee = 0.21% of size), checked each run against Jupiter\'s own API on ' + L.formula.checked + " positions: median error " + (L.formula.medianErrorOfDistance * 100).toFixed(2) + "% of the distance to liquidation. Spot " + Object.entries(L.market).map(([a, m]: any) => esc(a) + " " + strikeTxt(m.spot)).join(", ") + " (Coinbase).</p>" +
    (phx.length ? "<h2>Phoenix sample</h2><p>" + phx.length + " open positions of $10 or more from recent Phoenix traders, with Phoenix's own liquidation prices: " + phx.filter((q) => q.liq).length + " have one (the rest are covered by account collateral). Card odds for those: " + phx.filter((q) => q.liq).map((q) => pctTxt(q.card)).join(", ") + ".</p>" : "") +
    '<p class="fine">' + ext("https://github.com/ToukoUrsin/capped/blob/main/data/live/PROTOCOL.md", "Pre-registered protocol") + " · " + ext("https://github.com/ToukoUrsin/capped/tree/main/data/live", "every snapshot and result, in git") + " · labels are Jupiter's own Liquidation orders, each with its Solana transaction.</p></section>");
}
