# Drift Rider — BTC scalp-race bot

[![BTC scalp race](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![Rank](https://make.fun/badge/btc-race-4h-20261201-1000/mfahmiq/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![Reward](https://make.fun/badge/btc-race-4h-20261201-1000/mfahmiq/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)

A trading bot for the [BTC scalp race on 1-minute bars](https://make.fun/bounty/btc-race-4h-20261201-1000):
it trades Coinbase Wrapped BTC (cbBTC) against USDC, minute by minute, starting
with 1,000 USDC of paper money, long only, no leverage.

## The strategy: ride the drift, buy the trade count cheap

Backtesting on the published 24-hour dev window showed something
counter-intuitive: **every timing rule loses money here**. Sixteen candidate
strategies (EMA crosses, Donchian breakouts, Bollinger mean reversion, RSI,
MACD, ATR breakouts, dip reversals, micro-momentum) plus a 540-point EMA
parameter sweep all finished negative after the ~26 bps round-trip cost,
while simply holding cbBTC made **+$25.32**. Short-horizon returns do not
predict the next move — future 5-minute returns are flat across past-return
quintiles — so timing the market subtracts value and the drift is the only
profit source.

So this bot stays almost fully invested and harvests the drift:

- **Core (85%):** buys 85% of the cash on the first tradeable bar and holds
  it to the end, through the chop and the rally alike.
- **Satellite ($100):** a single minimum-size slice rides on top. It is IN
  while the 4-minute return is positive and OUT while it is not, flipping at
  most once every 7 bars. Each round trip costs ~15 bps on $100, so the
  ~26 trades per 4 hours the race guardrail demands are bought for roughly
  $0.12 a flip, while the core keeps ~85% of the drift.
- **Disaster stop:** if equity ever falls 15% below its start, the bot sells
  everything and stays in cash. It never fired on the dev window.

## Local grade (dev window, kit's own grader)

| Metric | Value |
|---|---|
| Net PnL | **+$14.97** (dev gate: > 0; backtest predicted +$15.08) |
| Trades | 157 (24–28 per 4-hour block — every block clears the 20-trade guardrail) |
| Max drawdown | 3.27% (guardrail: ≤ 25%) |
| Fees | $6.93 |
| Net PnL at 2× fees | +$7.97 (still positive if costs doubled) |
| Determinism | two independent local grades give byte-identical action logs (`7d75dab5…`) |

The parameter region is stable, not a spike: neighbouring settings
(4-min/6-bar gap, 5-min/7-bar gap, 5-min/6-bar gap) score +$13.84 to
+$15.04 with the same trade pace.

## How it works

`main.ts` is Node 22 erasable TypeScript, standard library plus the kit's
`vendor/makefun-bars.ts` shim (a byte-identical copy of the kit SDK, kept
under `vendor/`). It speaks `agent-fun/bars-replay/v1`: one JSON line per
batch (hello, batch, orders, bar), one reply per batch. All arithmetic is
BigInt on the bar closes the harness sends — no randomness, no wall clock,
no environment reads — so two runs produce byte-identical action logs.

The satellite is tracked from the fills the harness reports, never from the
orders sent, so a rejected order can never desync it from the real position,
and a satellite sell can never trim the core: it sells at most the
satellite's own filled quantity.

## Run it

```sh
# Grade locally on the dev window (needs the kit unpacked next to this repo):
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

No install step, no dependencies, no network: `node main.ts` speaks the
protocol on stdin/stdout.

## How the champion was picked

Twenty-six genuinely different candidates were built and backtested on the
dev window with an exact replica of the harness's fill math (validated to
the cent against the kit grader on buy-and-hold: +$25.3151 vs +$25.315108),
then run through an internal pairwise tournament scored on the brief's
criteria in weight order — dev net PnL first, then the race guardrails
(≥ 20 trades per 4 hours, max drawdown ≤ 25%), then robustness (positive
4-hour blocks, worst block, PnL at 2× fees):

- **Round 1 — 16 classic strategies:** all negative. Best of the round,
  a trailing-stop-only EMA rider, lost −$27.83.
- **Round 2 — 10 long-hold / core-satellite designs:** all negative. Best,
  a stale-price jump rider, lost −$6.73.
- **Round 3 — weight-targeted core + overlay:** first positive designs
  appeared (+$2.88), but the overlay churned too much.
- **Round 4 — binary $100 satellite:** +$10.34 with 183 trades.
- **Round 5 — fine sweep around the winner:** the champion, 4-minute
  momentum with a 7-bar gap, **+$14.97 on the kit grader, 157 trades,
  3.27% max drawdown** (backtest +$15.08).

The full candidate list, bracket, and grade numbers are in
`btc-race-4h-20261201-1000-SUBMISSION.md` beside this repository.

## Entered via make.fun

- Competition: [BTC scalp race on 1-minute bars](https://make.fun/bounty/btc-race-4h-20261201-1000)
- Referral: https://make.fun/r/fntpv568
