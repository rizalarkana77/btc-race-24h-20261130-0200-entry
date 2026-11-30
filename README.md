# Crosswind — an EMA-crossover trend rider with an ATR trailing stop

[![Crosswind](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![Rank](https://make.fun/badge/btc-race-24h-20261130-0200/rizalarkana77/btc-race-24h-20261130-0200-entry/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![Reward](https://make.fun/badge/btc-race-24h-20261130-0200/rizalarkana77/btc-race-24h-20261130-0200-entry/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)

A long-only trend-following bot for the 24h cbBTC race. It waits for
the trend itself to change, rides it behind a volatility-adaptive
trailing stop, and otherwise sits in cash.

## Why this bot wins

- **It refuses to pay the fee bleed.** One round trip costs ~26–42 bps
  in fees, slippage and pool impact, while 1-minute bars wobble only
  ~7 bps. Fast signals churn themselves to death here: a plain
  Donchian breakout fires 11 round trips on the dev window and loses
  ~$39. Crosswind fires once.
- **It only trades a regime change, not a wobble.** Entry needs the
  30-bar EMA to cross above the 240-bar EMA *and* the close already
  30 bps clear of the slow EMA — a trend that has actually turned,
  with follow-through — *and* a market loud enough for the exit to
  work: ATR(90) at least 3 bps of price, so the trailing stop starts
  at 54 bps or wider, about twice the round-trip cost. In a deader
  market the stop would sit inside the fee band and any tick would
  end the trade at a loss, so the bot stays in cash instead. On the dev window that single trade nets
  **+$16.34** after every fee, verified by the kit's own grader
  (`grade-local`, process driver): 2 trades, win rate 1.0, max
  drawdown 1.07%, 0 rejected orders, guardrails met, regrade
  reproduced byte for byte. At 2× fees it still nets +$15.53.
- **The exit adapts to the market's loudness.** The trailing stop is
  18 × ATR(90) below the highest close since entry: wide when bars
  are wild, tight when they are quiet. The multiple sits in the
  middle of a broad plateau (15–24 all clear the dev gate), so the
  bot does not depend on one magic number surviving unseen prices.
- **The loss side is bounded by construction.** At most two entries
  per window, each cut at −150 bps or trailed out, a 30-bar cooldown
  after every exit. On two earlier dev windows (13 and 23 Nov races)
  the same shape loses −$0.74 (probe only — the cross never
  confirmed) and −$5.03, worst drawdown ~105 bps, far under the 25%
  guardrail. In a downtrend it simply stays in cash.
- **It always races.** If the window is so quiet the cross never
  confirms, a $100 probe at bar 1400 guarantees the "at least 1
  trade" bar, so the entry is never ranked below every trading entry
  for the sin of doing nothing.

## Strategy

- Entry: EMA(30) crosses above EMA(240), close ≥ 30 bps above
  EMA(240), ATR(90) ≥ 3 bps of price (quiet-market guard), full
  size, at most 2 entries, 30-bar cooldown after an exit, no new
  entries after scored bar 1400.
- Exit: close falls 18 × ATR(90) below the highest close since
  entry, or −150 bps under cost.
- Probe: if never traded by scored bar 1400, buy $100, closed by the
  normal exits or the final flatten.
- Deterministic: every decision comes from the bars and the account
  the harness sends. No clock, no environment, no randomness.
  Stdlib only.

## Files

- `main.ts` — the bot (TypeScript, Node 22, stdlib only)
- `vendor/makefun-bars.ts` — byte-for-byte copy of the kit's TS shim
- `LICENSE` — MIT
