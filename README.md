# Capped

Before you open a leveraged SOL, BTC or ETH perp: the live chance you get liquidated before 5 pm ET, and the same direction as a capped-loss contract you can trade on Solana.

**Live:** https://hk-perps-and-prediction-m.fly.dev · **Film:** VIDEO_URL

## What it does

1. Pick a position in one sentence: *Long SOL at 20× with $100 until 5 pm ET.*
2. The perp card shows your liquidation price and the chance the price touches it before 5 pm ET, from the last 24 hours of 1-minute Coinbase prices.
3. The capped card shows the same direction as a real Kalshi contract ("SOL at or above $K at 5 pm ET"): what it pays, at Kalshi's live price, and that the most you can lose is what you put in. Only the 5 pm price counts, so there is nothing to liquidate.
4. **Try it on Solana devnet** opens that exact Kalshi contract as a [pm-AMM](https://predict-pm-amm.dev/) market on Solana devnet at Kalshi's price, makes a test wallet in your browser, and lets you buy YES or NO. After 5 pm ET a keeper reads Kalshi's official result and resolves the market on-chain; winners claim 1 mUSDC per token.

## Measured (all numbers from [numbers.json](numbers.json))

On 6 Dec 2026, from the live site with a fresh browser: Kalshi's KXSOLD-26DEC0617-T60.9999 opened as a pm-AMM market at Kalshi's 68¢ ([tx](https://explorer.solana.com/tx/5hxqUi19sA6xbBfhequ1Cs5cUPAPPg5XkxcTUQQeQAGdATW83qRXmoU82iXiKBH8HM8kkMZ989MmB3UdnmeXtNt8?cluster=devnet)), the test wallet was funded ([tx](https://explorer.solana.com/tx/39sJSHmnK9a9QNPJSSPAwpmK6mYRMkWf5rYBKv2N6cm6vWUYvu4HnYWqFoKdqebHv26xRwLsRgoyjKp2iNZNhy4i?cluster=devnet)), and 7.08 YES were bought for 5 mUSDC, confirmed in 0.8 s ([tx](https://explorer.solana.com/tx/4AjQpFa2QmhwToYT42BrgnjDJLhbVUwCuhWTpGuU5aYtmPBQupg3N5qHcqnAwZNfbm3SU5mWmxGW4oX6csEG2FN?cluster=devnet)).

Liquidation odds, checked on real price paths (labels are what the price really did, not ours):

| Period | Windows | Card (Brier) | 30-day base rate | Kalshi-implied | Card minus base rate, 95% CI |
|---|---|---|---|---|---|
LIQ_ROWS

- **Calibration:** on CAL_N windows in 2026 the card expected CAL_SAID liquidations; CAL_HAPPENED happened. It is too low when it says under 5% and somewhat high above 15% (table on the Proof page).
- **Not a proven improvement:** the card scored better than the 30-day base rate in all three periods, but no 95% interval excludes zero. Against odds implied by Kalshi's own ladder it is a tie.
- **What did not hold up** (kept out of the app): a 95% worst-move band (WM_IMP% lower loss than 30-day history on WM_N windows in 2024, not significant, crossed WM_BREACH% of the time instead of 5%); volatility-scaled leverage (not significant); five ways of beating Kalshi's own prices (all ties). So the contract is opened at Kalshi's price, not at "our" price.

Reproduce: the raw data is fetched from public APIs (`python3 data/fetch.py kalshi`, `data/fetch.py` for Coinbase), then `python3 data/evaluate_baserate.py`, `python3 data/evaluate_liq_fresh.py`, `python3 data/stats_card.py`, `node scripts/audit.mjs`, `python3 scripts/numbers.py`.

## Why Solana

The perp you would open (Phoenix, Drift and others) already trades on Solana. The capped contract sits next to it as an on-chain pool any wallet can quote and trade, with confirmations in seconds and fees under a cent. pm-AMM's liquidity tightens as the deadline gets closer, which is the shape of a "price at 5 pm" question.

## Architecture

- `web/` Vite + plain TypeScript. Burner wallet and exact quotes from the pm-AMM kit (MIT, credited below).
- `server/server.mjs` Node HTTP: `/api/card` (Coinbase 1-minute candles + Kalshi ladder), `/api/mirror` (opens a pm-AMM market named `<KALSHI_TICKER>|<question>` from the builder wallet at Kalshi's mid), `/api/markets` (every market with Kalshi's result, Coinbase 5 pm price and the resolve transaction), `/api/fund` (tops up test wallets when the public faucet is capped), `/api/keeper`.
- `.github/workflows/keeper.yml` hourly: resolves settled markets and mirrors each day's at-the-money contract for SOL, BTC and ETH.
- `data/` the stage tests (Python), `scripts/numbers.py` builds numbers.json.
- Hosting: one small Fly machine that sleeps when idle.

## Real, simulated, limits

- Real: Coinbase prices, Kalshi contracts, prices and results, every Solana transaction (devnet).
- Test money: devnet SOL and pm-AMM's mock USDC. Nothing is on mainnet.
- Resolution is a trusted keeper (our builder wallet is each market's authority), not an oracle. Mainnet would need a signed price or an oracle.
- Liquidation odds assume a 0.5% maintenance margin and ignore fees, funding and mark-price rules of a specific venue. The capped payout is shown before Kalshi or pm-AMM fees (pm-AMM charges 2%).
- Not financial advice.

## Credits

- [pm-AMM](https://github.com/sparkfun-labs/pm-amm) SDK, burner wallet kit and quote helpers (MIT) by PREDICT / Spark.
- @solana/web3.js, @solana/spl-token, Anchor client (Apache-2.0). Inter Tight and IBM Plex Mono fonts (SIL OFL).
- Market data: Coinbase Exchange and Kalshi public APIs.

Built by Touko Ursin with AI agents (Claude). Everything in this repo was written during the hackathon (December 2026). MIT licence.
