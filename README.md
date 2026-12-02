[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/zziayindu/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/zziayindu/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)

# BTC 24h race bot — asymmetric $100-slice FIFO ladder

A trading bot for the make.fun competition [btc-race-24h-20261201-1800](https://make.fun/bounty/btc-race-24h-20261201-1800) ("Race a BTC trading bot live for 24 hours", $100 prize pool, 50 paid places). It trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute on-chain bars, long only, starting from $1,000 of paper money. Simulation only — no real money is traded.

## Strategy

An asymmetric $100-slice ladder around the first close, with a time-confirmed stop:

- **Anchor:** the close of the first bar. Target is 7 slices ($700) at the anchor.
- **Ladder:** +1 slice per 16 bps the close sits below the anchor, −1 slice per 50 bps above it, clamped to 0–10 slices. The wide sell step keeps the bot invested through rallies instead of stranding it in cash; the narrower buy step reloads dips a little faster.
- **One order per bar:** the ladder walks toward its target one slice a minute instead of chasing a fast move. A buy spends exactly $100; a sell sells the oldest slice's exact quantity (FIFO), so the slice count always matches the position exactly.
- **Stop:** if the close sits more than 100 bps below the anchor for 150 consecutive bars, the target drops to 0 and the bot sells out one slice a bar. A brief dip that recovers never trips it; a sustained grind down does. Once the close recovers to within 100 bps of the anchor, the ladder resumes.
- **No rotation:** on a 24-hour window the guardrail is a single trade, the bot already trades on most bars, and a sell-then-buy-back rotation only burns the round-trip cost.
- **Slippage cap:** 100 bps on every order; no orders on the final batch or on a batch with no bar for the symbol.

The bot is a pure function of the bars it is sent: no clock, no network, no environment, no randomness — two runs on the same data send the same orders.

## Dev-window grade (official `grade-local`, process driver)

| | |
|---|---|
| Net PnL | +$14.050515 |
| Trades | 110 |
| Max drawdown | 1.33% |
| Rejected orders | 0 |
| Fees paid | $4.486548 (net PnL at 2x fees: +$9.531727) |
| Guardrails | met (≥1 trade, drawdown ≤25%) |
| Determinism | L1 regrade reproduced byte for byte |

House baselines on the same dev window (official `grade-local`): buy-and-hold +$25.26 (1 trade), momentum +$29.67 (1 trade), ema-cross −$107.37, rsi-bollinger −$14.90, adx-momentum −$40.00, hold-cash $0.00. This dev window trends up (+287 bps), so the two ride-the-trend baselines beat the ladder here with a single trade each — but they are pure directional bets: on a downtrend they lose about as much as they gain here, and hold-cash fails the dev gate outright. The ladder is built not to depend on the window trending up: it also profited on a second, flat real 24h window (Nov 30, +$2.75 in the exact simulator) and its stop bounds the loss on a sustained downtrend to about −$13 in stress tests, versus about −$26 without the stop.

Tuning was done with an exact integer simulator of the harness fill model (4 bps fee, 2 bps slippage, constant-product impact against the bar's open depth) against this kit's frozen dev window, plus three stress windows: the same window reversed (a sustained downtrend), detrended (flat chop), and a second real 24h window (Nov 30). Moving-average and recentered anchors, rotation, narrower sell steps, and larger centers were all tried and did worse across the four windows; the shipped parameters sit on a plateau, not a sharp peak.

## Run it

```sh
node main.ts
```

It speaks `agent-fun/bars-replay/v1` on stdin/stdout (see `vendor/makefun-bars.ts`, a byte-identical copy of the kit's SDK shim). Grade it locally with the kit:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```
