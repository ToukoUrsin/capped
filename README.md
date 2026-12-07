# Capped

Paste a Solana wallet: every SOL, ETH and BTC perp it holds on Jupiter Perps or Phoenix, the venue's own liquidation price, and the chance it is liquidated before 5 pm ET. Plus the same view as a Kalshi 5 pm contract mirrored on Solana (pm-AMM), which can't be liquidated.

**Live:** https://hk-perps-and-prediction-m.fly.dev · **Film:** https://youtu.be/wltwoPKFyRg · **Technical video:** https://hk-perps-and-prediction-m.fly.dev/tech-video

## Real positions, live (Solana mainnet)

- **Wallet check** (`/api/positions?wallet=`, or paste / connect Phantom or Solflare on the front page, read-only): Jupiter Perps positions from perps-api.jup.ag and Phoenix positions from perp-api.phoenix.trade trader state, each with the venue's own liquidation price, plus the card's chance of touching it before 5 pm ET and the capped Kalshi contract in the same direction. Code: [server/venues.mjs](server/venues.mjs).
- **Live board** (`/live`): every open SOL/ETH/BTC position on Jupiter Perps, read with `getProgramAccountsV2` (Helius) from program `PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu`. Liquidation price from the 216-byte position account (collateral − 0.06% close fee − borrow fee = 0.21% of size), checked every run against Jupiter's API. Code: [scripts/jup-scan.mjs](scripts/jup-scan.mjs), [scripts/live.mjs](scripts/live.mjs).
- **Solana Action (Blink)** at `/api/actions/odds` (`/actions.json` rules): any Blink client asks for a wallet (or uses the connected one) and gets each position's odds back; read-only, nothing to sign. **Embed card** for a venue or wallet screen: `<iframe src="https://hk-perps-and-prediction-m.fly.dev/embed?wallet=...">`.
- Odds on the wallet check use the venue's own mark price when it gives one (Jupiter), else Coinbase spot.
- **Daily forward test**, pre-registered in [data/live/PROTOCOL.md](data/live/PROTOCOL.md): the odds for every open position are committed to [data/live](data/live) at 9:07 am ET, before 5 pm ET; after 5 pm Jupiter's own Liquidation orders (each with its transaction) are the labels. Results in [data/live/results.json](data/live/results.json) and on `/live`, whatever they show; every 30 minutes `/live` also shows the day so far. Each day is scored twice: the card (primary) and, added before the first day resolved, the raw barrier odds before recalibration, overall and split at 20× leverage. Run: `HELIUS_API_KEY=... node scripts/live.mjs snapshot --keep` / `node scripts/live.mjs resolve-due`.

## The 5 pm card and the capped contract

1. Pick a position in one sentence: *Long SOL at 20× with $100 until 5 pm ET.*
2. The perp card shows your liquidation price and the chance the price touches it before 5 pm ET, from the last 24 hours of 1-minute Coinbase prices.
3. The capped card shows the same direction as a real Kalshi contract ("SOL at or above $K at 5 pm ET"): what it pays, at Kalshi's live price, and that the most you can lose is what you put in. Only the 5 pm price counts, so there is nothing to liquidate.
4. **Try it on Solana devnet** opens that exact Kalshi contract as a [pm-AMM](https://predict-pm-amm.dev/) market on Solana devnet at Kalshi's price, makes a test wallet in your browser, and lets you buy YES or NO. After 5 pm ET a keeper reads Kalshi's official result and resolves the market on-chain; winners claim 1 mUSDC per token. Solana's public faucets no longer give devnet SOL to scripts, so when a new test wallet can't be funded, Capped's demo wallet signs the same pm-AMM swap for the visitor (`/api/demo-buy`, test money). A long-running market on Kalshi's Jan 1, 2027 SOL contract opens when the demo wallet holds 0.0284 devnet SOL.

## Measured (all numbers from [numbers.json](numbers.json))

On 6 Dec 2026, from the live site with a fresh browser: Kalshi's KXSOLD-26DEC0617-T60.9999 opened as a pm-AMM market at Kalshi's 68¢ ([tx](https://explorer.solana.com/tx/5hxqUi19sA6xbBfhequ1Cs5cUPAPPg5XkxcTUQQeQAGdATW83qRXmoU82iXiKBH8HM8kkMZ989MmB3UdnmeXtNt8?cluster=devnet)), the test wallet was funded ([tx](https://explorer.solana.com/tx/39sJSHmnK9a9QNPJSSPAwpmK6mYRMkWf5rYBKv2N6cm6vWUYvu4HnYWqFoKdqebHv26xRwLsRgoyjKp2iNZNhy4i?cluster=devnet)), and 7.08 YES were bought for 5 mUSDC, confirmed in 0.8 s ([tx](https://explorer.solana.com/tx/4AjQpFa2QmhwToYT42BrgnjDJLhbVUwCuhWTpGuU5aYtmPBQupg3N5qHcqnAwZNfbm3SU5mWmxGW4oX6csEG2FN?cluster=devnet)).

Liquidation odds, checked on real price paths (labels are what the price really did, not ours):

| Period | Windows | Card (Brier) | 30-day base rate | Kalshi-implied | Card minus base rate, 95% CI |
|---|---|---|---|---|---|
| Jun-Sep 2026 (raw odds) | 8,088 | 0.00731 | 0.00810 | 0.00748 | −0.00154 to 0.00005 |
| Oct-Dec 2026 (raw odds) | 4,776 | 0.01583 | 0.01645 | 0.01702 | −0.00194 to 0.00067 |
| Jan-May 2026 (raw odds) | 16,800 | 0.01179 | 0.01247 | – | −0.00182 to 0.00021 |
| **Jun 1 – Dec 5 2026 (recalibrated, fit on Jan–May only)** | 14,440* | **0.01078** | 0.01133 | – | **−0.00108 to −0.00004** |

\* 14,440 of the 14,480 test windows: the 40 others had no trailing 30-day base rate to compare against.

- **Calibration (recalibrated card, test months only):** on 14,480 windows from Jun 1 to Dec 5 2026 the card expected 191 liquidations; 176 happened. The raw barrier odds (all of 2026) expected 358 where 408 happened and were far too low under 5%, so a two-number Platt scaling (a = -0.724993, b = 0.575792) was fit on Jan–May 2026 and tested on the months after. Table on the Proof page.
- **Against the simple answer:** the recalibrated card beats the trailing 30-day base rate on months it never saw, and the 95% interval excludes zero; the edge is small (Brier about 5% lower). The raw odds were better in all three periods but never significantly. Against odds implied by Kalshi's own ladder: a tie. Leverage above 20× was not in any test.
- **What did not hold up** (kept out of the app): a 95% worst-move band (5.3% lower loss than 30-day history on 10,080 windows in 2024, not significant, crossed 8.5% of the time instead of 5%); volatility-scaled leverage (not significant); five ways of beating Kalshi's own prices (all ties). So the contract is opened at Kalshi's price, not at "our" price.

Reproduce: the raw data is fetched from public APIs (`python3 data/fetch.py kalshi`, `data/fetch.py` for Coinbase), then `python3 data/evaluate_baserate.py`, `python3 data/evaluate_liq_fresh.py`, `python3 data/stats_card.py`, `python3 data/evaluate_recal.py`, `node scripts/audit.mjs`, `python3 scripts/numbers.py`.

## Why Solana
- The perp it warns about already trades on Solana (Phoenix, Drift), and Solflare already shows both in one wallet: Solana perps on Phoenix's orderbook ([solflare.com/prediction](https://solflare.com/prediction)) and Kalshi markets via DFlow ([DeFi Rate](https://defirate.com/news/prediction-markets-launch-in-solflare-wallet-via-kalshi/)). The card and the capped contract fit on that same trade screen.
- A pool per Kalshi strike per day is cheap here. Opening our "SOL above $61 at 5 pm" market cost 0.0278 SOL in rent and fees (about $1.70 at $62 SOL); the buy paid a 0.000005 SOL fee and confirmed in 0.8 s (transactions linked above).
- pm-AMM's liquidity tightens as expiry gets closer, which fits a "price at 5 pm" question.

## Architecture

- `web/` Vite + plain TypeScript. Burner wallet and exact quotes from the pm-AMM kit (MIT, credited below).
- `server/server.mjs` Node HTTP: `/api/card` (Coinbase 1-minute candles + Kalshi ladder), `/api/mirror` (opens a pm-AMM market named `<KALSHI_TICKER>|<question>` from the builder wallet at Kalshi's mid), `/api/markets` (every market with Kalshi's result and the resolve transaction; the JSON also carries the Coinbase 5 pm price), `/api/fund` (tops up test wallets when the public faucet is capped), `/api/demo-buy` (the demo wallet signs a visitor's test buy when test wallets can't get devnet SOL), `/api/keeper`.
- Hourly keeper ([ops/](ops/README.md), a systemd timer: GitHub Actions is not available on this account): resolves settled markets and mirrors each day's at-the-money contract for SOL, BTC and ETH.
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
