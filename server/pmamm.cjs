// pm-AMM on Solana devnet: the builder wallet opens a market that mirrors one real Kalshi contract,
// lists them, resolves them to Kalshi's official result, and tops up visitors' test wallets.
// CommonJS on purpose (the SDK's ESM build fails under raw Node, see pm-AMM quickstart).
const { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { PmAmmClient, decodeName } = require("@pm-amm/sdk");
const { i80f48ToNumber, capitalPhi } = require("@pm-amm/sdk/math");
const { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction } = require("@solana/spl-token");
const bs58 = require("bs58");

const RPC = process.env.DEVNET_RPC || "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");

let _c = null;
function client() {
  if (_c) return _c;
  const sec = process.env.PMAMM_DEVNET_BUILDER_SECRET;
  const conn = new Connection(RPC, "confirmed");
  if (!sec) { _c = { conn, client: PmAmmClient.readOnly(conn, PROGRAM_ID, USDC_MINT), kp: null }; return _c; }
  const kp = Keypair.fromSecretKey((bs58.default || bs58).decode(sec));
  const provider = new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" });
  _c = { conn, client: PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT), kp };
  return _c;
}
const builder = () => { const { kp } = client(); return kp ? kp.publicKey : new PublicKey(process.env.PMAMM_DEVNET_BUILDER_ADDRESS); };

function state(m, now = Math.floor(Date.now() / 1000)) {
  const endTs = m.endTs.toNumber();
  const lZero = i80f48ToNumber(m.lZero);
  const lEff = lZero * Math.sqrt(Math.max(endTs - now, 1));
  const lLast = lZero * Math.sqrt(Math.max(endTs - m.lastAccrualTs.toNumber(), 1));
  const k = lLast > 0 ? lEff / lLast : 0;
  const x = i80f48ToNumber(m.reserveYes) * k, y = i80f48ToNumber(m.reserveNo) * k;
  const winner = m.winningSide === 1 ? "yes" : m.winningSide === 2 ? "no" : null;
  return { price: winner ? (winner === "yes" ? 1 : 0) : lEff > 0 ? capitalPhi((y - x) / lEff) : 0.5, endTs, resolved: !!m.resolved, winner, startTs: m.startTs ? m.startTs.toNumber() : null };
}
function nameOf(m) {
  try { return decodeName(m.name); } catch { return Buffer.from(m.name).toString("utf8").replace(/\0+$/, ""); }
}

/** Every market the builder wallet created (authority at offset 8). */
async function listMarkets() {
  const { client: c } = client();
  const accs = await c.program.account.market.all([{ memcmp: { offset: 8, bytes: builder().toBase58() } }]);
  return accs.map(({ publicKey, account }) => ({
    pda: publicKey.toBase58(), marketId: account.marketId.toString(), name: nameOf(account),
    initialPriceBps: account.initialPriceBps, ...state(account),
  })).sort((a, b) => b.endTs - a.endTs);
}

async function createMarket({ name, endTs, priceBps, depositUsdc = 50 }) {
  const { client: c, kp } = client();
  if (!kp) throw new Error("builder wallet not configured");
  const durationSecs = Math.floor(endTs - Date.now() / 1000);
  if (durationSecs < 330) throw Object.assign(new Error("too close to 5 pm ET: pm-AMM needs at least 5 minutes before expiry"), { status: 400 });
  const t0 = Date.now();
  const r = await c.send.createMarket({ name: name.slice(0, 64), durationSecs, initialPriceBps: Math.max(100, Math.min(9900, Math.round(priceBps))), depositUsdc });
  return { pda: String(r.marketPda || r.market || r.pda), marketId: String(r.marketId), signature: r.signature || r.sig || r.txSig || null, ms: Date.now() - t0 };
}

async function resolveMarket(pda, side) {
  const { client: c } = client();
  return c.send.resolveMarket(new PublicKey(pda), side);
}

/** The builder's resolve transaction for a market (first builder-signed tx after endTs). */
const txCache = new Map();
async function resolveTx(pda, endTs) {
  if (txCache.has(pda)) return txCache.get(pda);
  const { conn } = client();
  const sigs = (await conn.getSignaturesForAddress(new PublicKey(pda), { limit: 50 })).filter((s) => !s.err && (s.blockTime || 0) >= endTs).reverse();
  for (const s of sigs) {
    const tx = await conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0 });
    const keys = tx?.transaction?.message?.staticAccountKeys || tx?.transaction?.message?.accountKeys || [];
    if (keys[0] && keys[0].toBase58() === builder().toBase58()) { const v = { sig: s.signature, time: s.blockTime || null }; txCache.set(pda, v); return v; }
  }
  return null;
}
/** Number of successful transactions that touched a market (create, trades, resolve, claims). */
async function txCount(pda) {
  const { conn } = client();
  return (await conn.getSignaturesForAddress(new PublicKey(pda), { limit: 1000 })).filter((s) => !s.err).length;
}

async function balancesOf(owner) {
  const { conn } = client();
  const o = new PublicKey(owner);
  const sol = (await conn.getBalance(o)) / LAMPORTS_PER_SOL;
  let usdc = 0;
  try { usdc = Number((await conn.getTokenAccountBalance(getAssociatedTokenAddressSync(USDC_MINT, o))).value.uiAmount); } catch {}
  return { address: o.toBase58(), sol, usdc };
}
async function builderBalances() { return client().kp ? balancesOf(client().kp.publicKey) : null; }

/** Top up a visitor's test wallet from the builder (used when the public pm-AMM faucet is capped). */
async function fund(owner, { sol = 0.01, usdc = 25 } = {}) {
  const { conn, kp } = client();
  if (!kp) throw new Error("builder wallet not configured");
  const to = new PublicKey(owner);
  const toAta = getAssociatedTokenAddressSync(USDC_MINT, to);
  const tx = new Transaction();
  if (sol > 0) tx.add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: to, lamports: Math.round(sol * LAMPORTS_PER_SOL) }));
  tx.add(createAssociatedTokenAccountIdempotentInstruction(kp.publicKey, toAta, to, USDC_MINT));
  tx.add(createTransferCheckedInstruction(getAssociatedTokenAddressSync(USDC_MINT, kp.publicKey), USDC_MINT, toAta, kp.publicKey, Math.round(usdc * 1e6), 6));
  return sendAndConfirmTransaction(conn, tx, [kp], { commitment: "confirmed" });
}

/** Keep a pool in line with Kalshi: the builder trades it toward Kalshi's mid in small steps (a keeper arbitrage, test money).
 * Step size adapts to how much the last step moved the price, because pm-AMM liquidity shrinks toward expiry. */
const syncing = new Map();
async function syncPrice(pda, target, { tol = 0.015, maxUsdc = 150, maxSteps = 8 } = {}) {
  if (syncing.has(pda)) return syncing.get(pda);
  const p = (async () => {
    const { client: c, kp } = client();
    if (!kp) throw new Error("builder wallet not configured");
    const key = new PublicKey(pda);
    const read = async () => state(await c.program.account.market.fetch(key));
    let s = await read(); const from = s.price; let spent = 0, slope = 0.01; const sigs = [];
    for (let i = 0; i < maxSteps && spent < maxUsdc; i++) {
      if (s.resolved || s.endTs - Date.now() / 1000 < 300) break;
      const gap = target - s.price;
      if (Math.abs(gap) <= tol) break;
      const amt = Math.max(0.2, Math.min(maxUsdc - spent, (Math.abs(gap) / slope) * 0.7, 40));
      const sig = await c.send.swap(key, gap > 0 ? "usdcToYes" : "usdcToNo", Math.round(amt * 1e6), 0);
      sigs.push(sig); spent += amt;
      const s2 = await read();
      const moved = Math.abs(s2.price - s.price);
      if (moved > 1e-4) slope = moved / amt;
      s = s2;
    }
    return { pda, target, from, to: s.price, spentUsdc: Math.round(spent * 100) / 100, signatures: sigs };
  })().finally(() => syncing.delete(pda));
  syncing.set(pda, p);
  return p;
}

async function addLiquidity(pda, usdc) {
  const { client: c, kp } = client();
  if (!kp) throw new Error("builder wallet not configured");
  return c.send.depositLiquidity(new PublicKey(pda), usdc);
}

/** After resolution: claim the builder's winning tokens, burn the losing ones, close both token accounts and get their rent (devnet SOL) back. */
async function reclaim() {
  const { conn, client: c, kp } = client();
  if (!kp) throw new Error("builder wallet not configured");
  const spl = require("@solana/spl-token");
  const { Transaction, sendAndConfirmTransaction } = require("@solana/web3.js");
  const out = [];
  for (const m of (await listMarkets()).filter((x) => x.resolved)) {
    const mk = new PublicKey(m.pda);
    try { await c.send.claimWinnings(mk); } catch (e) { /* nothing to claim, or claimed already */ }
    const ix = [];
    for (const mint of [c.yesMint(mk), c.noMint(mk)]) {
      const ata = spl.getAssociatedTokenAddressSync(mint, kp.publicKey);
      const info = await conn.getTokenAccountBalance(ata).catch(() => null);
      if (!info) continue;
      if (info.value.amount !== "0") ix.push(spl.createBurnInstruction(ata, mint, kp.publicKey, BigInt(info.value.amount)));
      ix.push(spl.createCloseAccountInstruction(ata, kp.publicKey, kp.publicKey));
    }
    if (ix.length) out.push({ market: m.name, sig: await sendAndConfirmTransaction(conn, new Transaction().add(...ix), [kp], { commitment: "confirmed" }).catch((e) => "error: " + e.message.slice(0, 120)) });
  }
  return out;
}

/** Close every empty token account the builder still holds (except mUSDC) and get its rent (devnet SOL) back. */
async function sweep() {
  const { conn, kp } = client();
  if (!kp) throw new Error("builder wallet not configured");
  const spl = require("@solana/spl-token");
  const { Transaction, sendAndConfirmTransaction } = require("@solana/web3.js");
  const accs = (await conn.getParsedTokenAccountsByOwner(kp.publicKey, { programId: spl.TOKEN_PROGRAM_ID })).value
    .filter((a) => a.account.data.parsed.info.mint !== USDC_MINT.toBase58() && a.account.data.parsed.info.tokenAmount.amount === "0");
  const out = [];
  for (let i = 0; i < accs.length; i += 8) {
    const tx = new Transaction().add(...accs.slice(i, i + 8).map((a) => spl.createCloseAccountInstruction(a.pubkey, kp.publicKey, kp.publicKey)));
    out.push(await sendAndConfirmTransaction(conn, tx, [kp], { commitment: "confirmed" }).catch((e) => "error: " + e.message.slice(0, 120)));
  }
  return { closed: accs.length, signatures: out };
}

/** When new test wallets can't get devnet SOL: the builder signs the visitor's test buy itself (the same pm-AMM swap; costs only the 0.000005 SOL fee when its token accounts exist). */
async function demoBuy(pda, side, usdc) {
  const { conn, client: c, kp } = client();
  if (!kp) throw new Error("builder wallet not configured");
  const spl = require("@solana/spl-token");
  const key = new PublicKey(pda);
  const ataOf = (m) => spl.getAssociatedTokenAddressSync(m, kp.publicKey);
  const read = (m) => conn.getTokenAccountBalance(ataOf(m), "confirmed").then((b) => Number(b.value.amount)).catch(() => null);
  const [y0, n0, sol] = await Promise.all([read(c.yesMint(key)), read(c.noMint(key)), conn.getBalance(kp.publicKey)]);
  if ((y0 === null || n0 === null) && sol < 4600000) throw Object.assign(new Error("The demo wallet has no token account for this market and not enough devnet SOL to open one."), { status: 503 });
  if (sol < 20000) throw Object.assign(new Error("The demo wallet is out of devnet SOL even for fees."), { status: 503 });
  const t0 = Date.now();
  const sig = await c.send.swap(key, side === "yes" ? "usdcToYes" : "usdcToNo", Math.round(usdc * 1e6), 0);
  const ms = Date.now() - t0;
  const after = await read(side === "yes" ? c.yesMint(key) : c.noMint(key));
  const tokens = ((after || 0) - ((side === "yes" ? y0 : n0) || 0)) / 1e6;
  return { signature: sig, tokens, avgPrice: tokens > 0 ? usdc / tokens : null, ms, wallet: kp.publicKey.toBase58() };
}

async function atasExist(pda) {
  const { conn, client: c, kp } = client();
  const spl = require("@solana/spl-token");
  const key = new PublicKey(pda);
  const infos = await conn.getMultipleAccountsInfo([c.yesMint(key), c.noMint(key)].map((m) => spl.getAssociatedTokenAddressSync(m, kp.publicKey)));
  return infos.every(Boolean);
}

module.exports = { atasExist, demoBuy, sweep, reclaim, addLiquidity, syncPrice, listMarkets, createMarket, resolveMarket, resolveTx, txCount, builderBalances, balancesOf, fund, PROGRAM_ID: PROGRAM_ID.toBase58(), USDC_MINT: USDC_MINT.toBase58() };
