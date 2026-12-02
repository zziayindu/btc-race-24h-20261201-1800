// BTC 24h race bot for make.fun competition btc-race-24h-20261201-1800.
//
// Strategy: an asymmetric $100-slice ladder around the first close, with a
// time-confirmed stop. The bot trades Coinbase Wrapped BTC (cbBTC) against
// USDC on 1-minute bars, long only, starting from $1,000 of paper money.
//
// How it works, bar by bar:
//   - Anchor: the close of the first bar of the window. Everything is
//     measured against it, in basis points.
//   - Target slices: 7 slices at the anchor. For every 16 bps the close sits
//     below the anchor, the target grows by one slice; for every 50 bps it
//     sits above the anchor, the target shrinks by one slice. Clamped to
//     [0, 10] slices. A slice is $100 of notional, so the bot is never more
//     than $1,000 invested and never holds more than 10 slices.
//   - One order per bar at most, so the ladder walks toward its target one
//     slice a minute instead of chasing a fast move. A buy spends exactly
//     $100; a sell sells the oldest slice's exact quantity (FIFO), so the
//     slice count always matches the position exactly and no dust drifts.
//   - Stop: if the close sits more than 100 bps below the anchor for 150
//     consecutive bars, the target drops to 0 and the bot sells out, one
//     slice a bar. A brief dip that recovers (the pattern this ladder earns
//     on) never trips it; a sustained grind down does. Once the close
//     recovers to within 100 bps of the anchor, the ladder resumes.
//   - No orders on the final batch (they would be rejected as after_end),
//     and no orders on a batch that carries no bar for our symbol.
//   - No rotation: on a 24-hour window the guardrail is a single trade, the
//     bot already trades on most bars, and a sell-then-buy-back rotation only
//     burns the round-trip cost, so there is nothing to rotate for.
//   - max_slippage_bps is 100 on every order: a fill more than 1% away from
//     the latest close is refused rather than chased.
//
// The bot is a pure function of the bars it is sent: no clock, no network,
// no environment, no randomness, no files. Two runs on the same data send
// the same orders.
//
// Tuned on this competition's own frozen 24h dev window with an exact
// integer simulator of the harness fill model (4 bps fee, 2 bps slippage,
// constant-product impact against the bar's open depth), then confirmed
// with the kit's official grade-local. The wide sell step (50 bps) keeps
// the bot invested through rallies instead of stranding it in cash; the
// one-order-per-bar cap keeps it from chasing; the stop bounds the loss
// on a sustained downtrend. Moving-average and recentered anchors,
// rotation, and narrower sell steps were all tried on the dev window plus
// a reversed (downtrend), a detrended (chop), and a second real 24h
// window, and all did worse.

import { runBars, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
// One slice, in quote units (USDC has 6 decimals, so $100 = 100_000_000).
const SLICE_USDC = 100_000_000n;
// Slices held at the anchor price.
const CENTER = 7;
// One more slice per this many bps below the anchor; one fewer per this
// many bps above it.
const BUY_BPS = 16n;
const SELL_BPS = 50n;
// The ladder never holds more slices than this, and never orders more
// than one slice in a single reply.
const MAX_SLICES = 10;
const MAX_SLIPPAGE_BPS = 100;
// Stop: this far below the anchor, for this many consecutive bars.
const STOP_BPS = 100n;
const STOP_BARS = 150;
// The window is 1,440 one-minute bars (see the competition rules).
const WINDOW_BARS = 1440;
const BPS = 10_000n;

// The close of the first bar, set once the first batch arrives.
let anchor: bigint | null = null;
// Consecutive batches whose close sat more than STOP_BPS below the anchor.
let belowRun = 0;
// The fill quantity of every slice held, oldest first. A filled buy pushes
// its quantity; a filled sell pops the oldest one. The length is the slice
// count, and it always matches the position exactly.
const sliceQtys: bigint[] = [];

function targetSlices(close: bigint, ref: bigint, belowRun: number): number {
  let target: number;
  if (belowRun >= STOP_BARS) {
    target = 0;
  } else if (close < ref) {
    const below = ((ref - close) * BPS) / ref;
    target = CENTER + Number(below / BUY_BPS);
  } else if (close > ref) {
    const above = ((close - ref) * BPS) / ref;
    target = CENTER - Number(above / SELL_BPS);
  } else {
    target = CENTER;
  }
  if (target < 0) target = 0;
  if (target > MAX_SLICES) target = MAX_SLICES;
  return target;
}

await runBars({
  onBatch(state, batch): (BuyInput | SellInput)[] {
    // Fold in the fills of the orders decided on the previous batch first:
    // they are what the slice queue is built from.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled' || fill.symbol !== SYMBOL) continue;
      if (fill.side === 'buy') {
        sliceQtys.push(BigInt(fill.qty));
      } else if (sliceQtys.length > 0) {
        sliceQtys.shift();
      }
    }
    // Warm-up batches never take orders, and neither does the final batch
    // (an order decided on it is rejected as after_end).
    if (state.warmingUp) return [];
    if (state.seq >= state.warmupBars + WINDOW_BARS - 1) return [];
    // A batch with no bar for our symbol has nothing to decide on.
    if (!batch.bars.some((bar) => bar.symbol === SYMBOL)) return [];
    const close = state.close(SYMBOL);
    if (close === null) return [];
    if (anchor === null) anchor = close;
    const ref = anchor;

    // Count consecutive closes far below the anchor for the stop.
    if (close < ref) {
      const below = ((ref - close) * BPS) / ref;
      belowRun = below > STOP_BPS ? belowRun + 1 : 0;
    } else {
      belowRun = 0;
    }

    const target = targetSlices(close, ref, belowRun);

    const held = sliceQtys.length;
    const diff = target - held;
    if (diff > 0) {
      // Buy one slice. Never spend cash we do not hold.
      if (state.cash < SLICE_USDC) return [];
      const order: BuyInput = {
        side: 'buy',
        symbol: SYMBOL,
        notional_quote_units: SLICE_USDC,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      };
      return [order];
    }
    if (diff < 0 && held > 0) {
      // Sell the oldest slice's exact quantity (never more than held).
      const qty = sliceQtys[0];
      if (qty === undefined || qty <= 0n) return [];
      const heldQty = state.positions.get(SYMBOL)?.qty ?? 0n;
      const sellQty = qty < heldQty ? qty : heldQty;
      if (sellQty <= 0n) return [];
      const order: SellInput = {
        side: 'sell',
        symbol: SYMBOL,
        qty: sellQty,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      };
      return [order];
    }
    return [];
  },
});
