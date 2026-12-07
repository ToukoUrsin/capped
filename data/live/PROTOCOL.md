# Forward test protocol (written 2026-12-07 00:25 UTC, before the first 5 pm ET it is scored on)

Question: does the card's chance "liquidated before 5 pm ET" match what really happens to real positions on Solana?

- Population: every open SOL, ETH and BTC position on Jupiter Perps (Solana mainnet, program PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu) at the snapshot time, read with getProgramAccountsV2. No filter on size or leverage.
- Prediction: the same card as the app: driftless barrier probability of touching the position's liquidation price before 5 pm ET, 24 h realised volatility of 1-minute Coinbase closes, then the Platt recalibration fit on Jan-May 2026 (a = -0.724993, b = 0.575792). The liquidation price comes from the position's on-chain fields (collateral - 0.06% close fee - borrow fee - losses = 0.21% of size), checked against Jupiter's own API liquidation price on sample positions every run (formula error in each snapshot file).
- Snapshots kept: 09:07 ET (headline) and 13:07 ET each day, committed to this repo by the "live" workflow before 5 pm ET (git history is the timestamp). Extra snapshots (like 2026-12-07/1921, taken 19:21 ET the evening before) are reported separately.
- Label: 1 if Jupiter executed a Liquidation order on that position between the snapshot and 5 pm ET (perps-api.jup.ag /v1/trades, orderType "Liquidation", each with its Solana transaction). Positions closed or changed by their owner count as not liquidated. Labels are Jupiter's, not ours.
- Reported every day, whatever it shows: positions, expected liquidations (sum of odds), liquidations, Brier score of the card, and Brier of a constant equal to the day's own liquidation rate (a baseline that knows the answer's average, so it is generous to the baseline), plus odds buckets. Leverage above 20x was never in the card's original test; results are also split at 20x.
- Known limits: the card uses Coinbase spot, Jupiter liquidates on its oracle price; owners can add collateral or close during the day; one day is a small sample.

## Amendment, 7 Dec 2026 02:40 UTC (before the first day resolved)
A second score is added to every result: the raw barrier odds before the Platt recalibration, recomputed from the same committed snapshot (spot, 24 h volatility, liquidation price, time left). The card odds stay the primary forecast. Reason: the recalibration was fit on 3-20x positions and pulls odds near 100% down; the raw odds show whether that hurts above 20x.
