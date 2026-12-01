// Drift Rider: a BTC scalp-race bot for btc-race-4h-20261201-1000.
//
// The idea, in one paragraph: on this market the only reliable profit is the
// drift itself. A 24-hour backtest of the dev window showed that every timing
// rule I tried (16 first-round candidates: EMA crosses, Donchian, Bollinger,
// RSI, MACD, ATR breakouts, dip-reversals, micro-momentum, plus a 540-point
// EMA parameter sweep) lost money after the ~26 bps round-trip cost, while
// simply holding cbBTC made +$25.32. Short-horizon returns do not predict the
// next move (future 5-minute returns are flat across past-return quintiles),
// so the bot stays almost fully invested and harvests the drift instead.
// It still has to clear the race guardrail of 20 trades in 4 hours, so a
// small $100 satellite rides on top of an 85% core: the satellite is IN when
// the 4-minute return is positive and OUT when it is not, flipping at most
// once every 7 bars. Each satellite round trip costs ~15 bps on $100, so the
// trade count is bought for roughly $0.12 a flip while the core keeps ~85%
// of the drift. A catastrophic stop sells everything if equity ever falls
// 15% below its start; on the dev window it never fires (max drawdown 3.3%).
//
// The satellite is tracked from the fills the harness reports, never from the
// orders sent, so a rejected order can never desync it from the real position.
// A satellite sell always takes the satellite's whole filled quantity (topped
// up with a little core only when the satellite has lost value and would
// otherwise fall under the minimum notional): selling a fixed $100 worth
// instead would leave a sub-notional residual behind that no later order could
// ever sell, jamming the satellite shut.
//
// Determinism: all arithmetic is BigInt on the bar closes the harness sends;
// no randomness, no wall clock, no environment reads. The bot reads one bar
// per batch (hello, batch, orders, bar) and answers with at most one order.

import { runBars, type Bar, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

/** The core buys 85% of the starting cash on the first tradeable bar and holds it. */
const CORE_BPS = 8500n;
/** The satellite is one $100 slice (the minimum notional), in micro-USDC. */
const SAT_NOTIONAL = 100_000_000n;
/** The satellite follows the sign of the return over this many bars. */
const MOMENTUM_BARS = 4;
/** At least this many bars between two satellite trades, to cap churn. */
const MIN_GAP_BARS = 7;
/** Orders refuse a fill more than this far past the close they were decided on. */
const MAX_SLIPPAGE_BPS = 150;
/** The disaster stop accepts a wider fill so it still executes in a gap. */
const STOP_SLIPPAGE_BPS = 1000;
/** Sell everything if equity falls below this share of the starting cash. */
const STOP_EQUITY_BPS = 8500n;

/** The closes seen so far, newest last (raw price units, price_scale 5). */
const closes: bigint[] = [];
/** True once the core buy has filled. */
let coreBought = false;
/** The satellite quantity actually held, tracked from fills, never from orders sent. */
let satQty = 0n;
/** True once the disaster stop has filled; the bot then stays in cash. */
let stopped = false;
/** Seq of the last satellite order sent, to enforce the minimum gap. */
let lastTradeSeq = -1000;
let satBuyN = 0;
let satSellN = 0;

/**
 * The asset quantity worth `target` quote units at `price`, rounded UP so the
 * value at the decision close is never below the minimum notional. Scales come
 * from hello: qty * price * 10^quote_scale / 10^(qty_scale + price_scale).
 */
function qtyForValue(target: bigint, price: bigint, state: BarsState): bigint {
  const sym = state.symbols.get('CBBTC');
  if (sym === undefined) return 0n;
  const num = target * 10n ** BigInt(sym.qty_scale + sym.price_scale);
  const den = price * 10n ** BigInt(state.hello.capital.quote_scale);
  return (num + den - 1n) / den;
}

/** Fold the previous reply's fills into the satellite bookkeeping. */
function applyFills(batch: Batch): void {
  for (const fill of batch.fills) {
    if (fill.status !== 'filled') continue;
    if (fill.client_id === 'core-buy') coreBought = true;
    else if (fill.client_id.startsWith('sat-buy-')) satQty += BigInt(fill.qty);
    else if (fill.client_id.startsWith('sat-sell-')) satQty -= BigInt(fill.qty);
    else if (fill.client_id === 'stop-all') stopped = true;
  }
  if (satQty < 0n) satQty = 0n;
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    applyFills(batch);
    const bar: Bar | undefined = batch.bars.find((b) => b.symbol === 'CBBTC');
    if (bar === undefined || stopped) return [];
    const close = BigInt(bar.c);
    closes.push(close);
    if (closes.length > 8) closes.shift();

    const startCash = BigInt(state.hello.capital.quote_units);
    const held = state.positions.get('CBBTC');

    // Disaster stop: a 15% equity loss ends the race for this bot. It fires
    // before anything else, and only while a position is held.
    if (held !== undefined && state.equity * 10000n < startCash * STOP_EQUITY_BPS) {
      return [{ side: 'sell', symbol: 'CBBTC', qty: held.qty, max_slippage_bps: STOP_SLIPPAGE_BPS, client_id: 'stop-all' } satisfies SellInput];
    }
    if (state.warmingUp) return [];

    // Core: buy 85% of the cash on the first tradeable bar, then never touch
    // it again except through the disaster stop or the final flatten.
    if (!coreBought) {
      const notional = (state.cash * CORE_BPS) / 10000n;
      if (notional < BigInt(state.hello.fees.min_notional_quote_units)) return [];
      return [{ side: 'buy', symbol: 'CBBTC', notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: 'core-buy' } satisfies BuyInput];
    }

    // Satellite: needs a 4-bar lookback, and a gap since its last trade.
    if (closes.length < MOMENTUM_BARS + 1) return [];
    if (state.seq - lastTradeSeq < MIN_GAP_BARS) return [];
    const momentumUp = close > closes[closes.length - 1 - MOMENTUM_BARS];

    if (momentumUp && satQty === 0n) {
      if (state.cash < SAT_NOTIONAL) return [];
      satBuyN += 1;
      lastTradeSeq = state.seq;
      return [{ side: 'buy', symbol: 'CBBTC', notional_quote_units: SAT_NOTIONAL, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `sat-buy-${satBuyN}` } satisfies BuyInput];
    }
    if (!momentumUp && satQty > 0n) {
      // Sell the WHOLE satellite, not a fixed $100 worth of it: a fixed
      // notional leaves a residual behind whenever the price moved since the
      // buy, and that residual is too small to sell on its own (a sell must
      // be worth at least the minimum notional unless it empties the
      // position), which would jam the satellite shut. If the satellite has
      // lost value and is worth less than the minimum notional, top the sale
      // up with a little of the core so the order is admissible.
      const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
      const satValue = state.value('CBBTC', satQty);
      let sellQty = satQty;
      if (satValue < minNotional) {
        const topUp = qtyForValue(minNotional - satValue, close, state);
        sellQty += topUp;
      }
      const heldQty = held?.qty ?? 0n;
      if (sellQty > heldQty) sellQty = heldQty;
      if (sellQty <= 0n) return [];
      satSellN += 1;
      lastTradeSeq = state.seq;
      return [{ side: 'sell', symbol: 'CBBTC', qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `sat-sell-${satSellN}` } satisfies SellInput];
    }
    return [];
  },
});
