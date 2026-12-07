// Solana devnet side: a burner wallet in this browser trades the pm-AMM market our server opened at Kalshi's price.
import { Connection, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { PmAmmClient } from "@pm-amm/sdk";
import { createBurnerClient, ensureFunded, getBalances, loadOrCreateBurner, LOW, type Balances } from "./burner";
import { fetchMarkets, marketState, minOutput, quoteSwap } from "./pm-amm-helpers";

const RPC = "https://api.devnet.solana.com";
let conn: Connection | null = null;
let client: PmAmmClient | null = null;
let ready: Promise<{ address: string; balances: Balances; funded: string | null; sig?: string; faucetSig?: string }> | null = null;

export const solscanTx = (sig: string) => `https://solscan.io/tx/${sig}?cluster=devnet`;
export const solscanAcc = (a: string) => `https://solscan.io/account/${a}?cluster=devnet`;

/** Create (or load) the burner and fund it from the pm-AMM faucet. Safe to call many times. */
export function wallet() {
  if (!ready) {
    ready = (async () => {
      conn = new Connection(RPC, "confirmed");
      const kp = loadOrCreateBurner();
      client = createBurnerClient(conn, kp);
      let { balances, fund } = await ensureFunded(conn, kp.publicKey);
      if (!fund) return { address: kp.publicKey.toBase58(), balances, funded: null };
      if (fund.funded && balances.sol >= LOW.sol) return { address: kp.publicKey.toBase58(), balances, funded: "pm-AMM faucet", sig: fund.signature };
      // Public faucet capped, down, or out of SOL for fees: our builder wallet tops the test wallet up.
      const r = await fetch("/api/fund", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: kp.publicKey.toBase58() }) });
      const j = await r.json();
      if (!r.ok || !j.funded) { if (balances.usdc >= 5 && balances.sol > 0.001) return { address: kp.publicKey.toBase58(), balances, funded: null }; throw new Error("Could not fund the test wallet: " + (j.error || j.reason || fund.reason)); }
      balances = await getBalances(conn, kp.publicKey);
      return { address: kp.publicKey.toBase58(), balances, funded: fund.funded ? "SOL for fees from Capped's devnet wallet" : "Capped's devnet wallet", sig: j.signature, faucetSig: fund.funded ? fund.signature : undefined };
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

export async function balances(): Promise<Balances> {
  const w = await wallet();
  return getBalances(conn!, new PublicKey(w.address));
}

export async function market(pda: string) {
  const [m] = await fetchMarkets(client || quiet().client, [new PublicKey(pda)]);
  if (!m) throw new Error("market not found on devnet yet, try again in a few seconds");
  return { account: m, state: marketState(m) };
}

/** Buy YES or NO with mUSDC (human units). Returns the transaction signature and tokens received. */
export async function buy(pda: string, side: "yes" | "no", usdc: number) {
  await wallet();
  const { account } = await market(pda);
  const raw = Math.round(usdc * 1e6);
  const dir = side === "yes" ? "usdcToYes" : "usdcToNo";
  const q = quoteSwap(account, dir, raw);
  const sig = await client!.send.swap(new PublicKey(pda), dir, raw, minOutput(q, 150));
  return { signature: sig, tokens: q.out / 1e6, avgPrice: raw / q.out };
}

/** Exact pre-trade quote from the pool's on-chain state (no transaction). */
export async function quote(pda: string, side: "yes" | "no", usdc: number) {
  const { account } = await market(pda);
  const raw = Math.round(usdc * 1e6);
  const q = quoteSwap(account, side === "yes" ? "usdcToYes" : "usdcToNo", raw);
  return { usdc, tokens: q.out / 1e6, avgPrice: raw / q.out };
}

/** Sell YES or NO tokens back to the pool for mUSDC (human units), with the same 1.5% slippage limit. */
export async function sell(pda: string, side: "yes" | "no", tokens: number) {
  await wallet();
  const { account } = await market(pda);
  const raw = Math.floor(tokens * 1e6);
  const dir = side === "yes" ? "yesToUsdc" : "noToUsdc";
  const q = quoteSwap(account, dir, raw);
  const sig = await client!.send.swap(new PublicKey(pda), dir, raw, minOutput(q, 150));
  return { signature: sig, usdc: q.out / 1e6, avgPrice: q.out / raw };
}

export async function position(pda: string) {
  const w = await wallet();
  const owner = new PublicKey(w.address), mk = new PublicKey(pda);
  const read = (mint: PublicKey) => conn!.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, owner)).then((b) => Number(b.value.uiAmount ?? 0)).catch(() => 0);
  const [yes, no] = await Promise.all([read(client!.yesMint(mk)), read(client!.noMint(mk))]);
  return { yes, no };
}

export async function claim(pda: string) {
  await wallet();
  return client!.send.claimWinnings(new PublicKey(pda));
}

export function friendlyError(e: unknown): string {
  const s = e instanceof Error ? e.message : String(e);
  if (/429|Too Many/i.test(s)) return "The public devnet RPC is busy (rate limit). Wait a few seconds and try again.";
  if (/6007|Slippage/i.test(s)) return "The price moved before your trade landed. Try again.";
  if (/insufficient|0x1\b/i.test(s)) return "This test wallet ran out of devnet funds. Reload in an hour for a top-up.";
  if (/blockhash|expired/i.test(s)) return "Devnet was slow and the transaction expired. Try again.";
  if (/out of devnet SOL/i.test(s)) return "No devnet market is open for this contract today: the demo's builder wallet is out of devnet SOL to open one (about 0.028 SOL per market), and Solana's public devnet faucet is closed to automated use.";
  return s.length > 180 ? s.slice(0, 180) + "…" : s;
}

/** Read-only: this browser's existing test wallet and its YES/NO tokens in the given markets. Never creates or funds a wallet. */
function quiet() {
  if (!conn) conn = new Connection(RPC, "confirmed");
  if (!client) client = createBurnerClient(conn, loadOrCreateBurner());
  return { conn, client, kp: loadOrCreateBurner() };
}
export async function holdings(pdas: string[]) {
  const q = quiet(), owner = q.kp.publicKey;
  const read = (mint: PublicKey) => q.conn.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, owner)).then((b) => Number(b.value.uiAmount ?? 0)).catch(() => 0);
  const out: Record<string, { yes: number; no: number }> = {};
  await Promise.all(pdas.map(async (p) => { const mk = new PublicKey(p); const [yes, no] = await Promise.all([read(q.client.yesMint(mk)), read(q.client.noMint(mk))]); out[p] = { yes, no }; }));
  return { address: owner.toBase58(), out };
}
export async function claimQuiet(pda: string) { return quiet().client.send.claimWinnings(new PublicKey(pda)); }
