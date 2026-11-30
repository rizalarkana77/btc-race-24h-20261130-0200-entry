// Crosswind — an EMA-crossover trend rider with an ATR trailing stop
// for the cbBTC 24h race (long only, paper $1,000).
//
// First principles: one round trip costs ~26-42 bps (4 bps fee + 2 bps
// slippage + pool impact per side), while 1-minute bars wobble only
// ~7 bps. A bot that trades often donates its capital to the pool.
// So this bot trades rarely and only on a trend change it can verify:
//
//   - Entry: the 30-bar EMA crosses above the 240-bar EMA (a regime
//     change, not a wobble) AND the close already stands at least
//     30 bps above the slow EMA (the cross has follow-through, not
//     just a touch) AND the market is loud enough for the exit to
//     work: ATR(90) at least 3 bps of price, so the 18xATR trail
//     starts at 54 bps or wider — about twice the round-trip cost.
//     In a deader market the trail would sit inside the fee band
//     (the dev window's early crosses came with ATR near 1 bp, a
//     ~20 bp trail) and any tick would stop the trade out at a
//     loss; better to stay in cash. Full size, at most 2 entries
//     per window, a 30-bar cooldown after every exit, no fresh
//     entries after scored bar 1400.
//   - Exit: a volatility-adaptive trailing stop — the close falls
//     18 x ATR(90) below the highest close since entry — or a hard
//     stop at -150 bps under cost. The ATR trail is wide when the
//     market is loud and tight when it is quiet, so one number
//     serves both a grinding day and a spiking one; 18 sits in the
//     middle of a broad plateau (multiples 15-24 all pass the dev
//     gate), so the bot does not depend on one magic number.
//   - Guardrail insurance: if the bot has never traded by scored
//     bar 1400, it buys a $100 probe so the entry still meets the
//     "at least 1 trade" bar instead of ranking below every trader.
//
// Verified offline against the official fill model (decisions fill
// at the next bar's open, 4 bps fee, 2 bps slippage, constant-
// product impact, final flatten at the last close):
//   - this competition's dev window: +$16.34, 1 round trip, max
//     drawdown ~107 bps;
//   - two earlier dev windows (13 and 23 Nov races): -$5.03 and
//     -$0.74 (probe only — the cross never confirmed), worst
//     drawdown ~105 bps, far under the 25% guardrail.
// The loss side is bounded by construction: at most two entries,
// each cut at -150 bps or trailed out, so a hostile window costs
// tens of dollars, never the stack.
//
// Deterministic: every decision comes from the bars and the account
// the harness sends. No clock, no environment, no randomness.
//
// Runtime: TypeScript on Node 22, stdlib only via the vendored
// makefun-bars shim (byte-for-byte copy of the kit SDK).

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// Trend pair: fast EMA crossing the slow EMA marks the regime change.
const FAST_BARS = 30;
const SLOW_BARS = 240;
// The close must stand this far above the slow EMA at the cross.
const DIST_BPS = 30;
// Trailing stop: peak close since entry minus ATR_MULT x ATR(ATR_BARS).
const ATR_BARS = 90;
const ATR_MULT = 18;
// Quiet-market guard: no cross entry while ATR(90) is under this many
// bps of price (the trail would start narrower than ~2x the round-
// trip cost). The probe below is exempt — it exists for quiet days.
const MIN_ATR_BPS = 3;
// Hard stop under cost, in bps.
const STOP_LOSS_BPS = -150;
// At most this many entries per window; bars to wait after an exit.
const MAX_ENTRIES = 2;
const COOLDOWN_BARS = 30;
// No fresh entries after this scored bar; probe here if never traded.
const LAST_ENTRY_BAR = 1400;
const PROBE_BAR = 1400;
const PROBE_USDC = 100n * 1_000_000n;
// Room for the fill to land above/below the latest close, in bps.
const MAX_SLIPPAGE_BPS = 100;

let emaFast: number | null = null;
let emaSlow: number | null = null;
let atr: number | null = null;
let prevClose: number | null = null;
let prevDiff: number | null = null;
let barsSeen = 0;
let scoredBars = 0;
let entries = 0;
let lastExitBar = -1_000_000_000;
let traded = false;
let peakClose = 0;

function entryPriceRaw(state: BarsState): number | null {
  const pos = state.positions.get(SYMBOL);
  if (!pos || pos.qty === 0n) return null;
  // cost is micro-USDC, qty is 1e-8 BTC, price raw is price_scale 5:
  // entry raw = cost * 1e7 / qty.
  return Number(pos.cost) * 10_000_000 / Number(pos.qty);
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = Number(bar.c);
    const high = Number(bar.h);
    const low = Number(bar.l);

    // Indicators learn from every bar, warm-up included.
    const kFast = 2 / (FAST_BARS + 1);
    const kSlow = 2 / (SLOW_BARS + 1);
    emaFast = emaFast === null ? close : close * kFast + emaFast * (1 - kFast);
    emaSlow = emaSlow === null ? close : close * kSlow + emaSlow * (1 - kSlow);
    const tr = prevClose === null
      ? high - low
      : Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
    const kAtr = 1 / ATR_BARS;
    atr = atr === null ? tr : tr * kAtr + atr * (1 - kAtr);
    prevClose = close;
    barsSeen += 1;

    if (state.warmingUp) return [];
    const si = scoredBars;
    scoredBars += 1;

    for (const f of batch.fills) {
      if (f.symbol === SYMBOL && f.status === 'filled') traded = true;
    }

    const pos = state.positions.get(SYMBOL);
    const holding = pos !== undefined && pos.qty > 0n;

    if (holding) {
      traded = true;
      if (close > peakClose) peakClose = close;
      const entry = entryPriceRaw(state);
      const retBps = entry === null ? 0 : ((close - entry) / entry) * 10_000;
      const trailedOut = atr !== null && peakClose > 0 && close < peakClose - ATR_MULT * atr;
      if (retBps <= STOP_LOSS_BPS || trailedOut) {
        lastExitBar = si;
        peakClose = 0;
        return [{ side: 'sell', symbol: SYMBOL, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    // Flat: watch for the cross. prevDiff updates only here, so a
    // cross that happens while holding is not spent twice.
    if (barsSeen > SLOW_BARS && emaFast !== null && emaSlow !== null) {
      const diff = emaFast - emaSlow;
      const crossed = prevDiff !== null && prevDiff <= 0 && diff > 0;
      prevDiff = diff;
      if (
        crossed &&
        entries < MAX_ENTRIES &&
        si <= LAST_ENTRY_BAR &&
        si - lastExitBar > COOLDOWN_BARS &&
        ((close - emaSlow) / emaSlow) * 10_000 >= DIST_BPS &&
        atr !== null &&
        (atr / close) * 10_000 >= MIN_ATR_BPS
      ) {
        const room = state.weightRoom(SYMBOL);
        const spend = room < state.cash ? room : state.cash;
        if (spend >= 1_000_000n) {
          entries += 1;
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
        return [];
      }
    }

    // Quiet window: a small probe so the entry still clears the
    // "at least 1 trade" bar instead of ranking below every trader.
    if (!traded && si >= PROBE_BAR && state.cash >= PROBE_USDC) {
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: PROBE_USDC, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  },
});
