# Scheduled jobs

GitHub Actions is not available on this account, so the jobs run as systemd user timers on the builder's always-on Linux machine, from a clean clone of this repo:

- `capped-job@snapshot-keep` 14:07 and 18:07 UTC (9:07 and 13:07 ET): full snapshot of every open Jupiter Perps position with the card's odds, committed to `data/live/<date>/` before 5 pm ET.
- `capped-job@board` every 2 h: refreshes `data/live/latest.json` and today's `progress.json` (liquidations so far).
- `capped-job@resolve` 22:25 and 23:40 UTC: scores each kept snapshot against Jupiter's own Liquidation orders (`results.json`).
- `capped-job@keeper` hourly: calls the app's `/api/keeper` (resolve devnet markets to Kalshi's result, mirror today's contracts, keep pools at Kalshi's mid).

Every run's output is a git commit by `capped-live`, so the history is the timestamp.
