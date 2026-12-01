// Tangga Arus: a two-speed price-ladder grid that trades cbBTC on 1-minute bars.
//
// The idea, in one paragraph: on this market a full-size round trip costs
// about 15 bps at the $100 minimum size (4 bps fee, 2 bps slippage, a little
// price impact against the pool depth), while a 1-minute close usually moves
// only about 7 bps, so no rule that chases every wiggle can win: backtests
// on the dev window showed a 10 bps fast grid selling one rung up losing
// money on every cycle, and an EMA-crossover bot losing far more. What does
// work is buying small dips on a fixed price ladder and selling each lot two
// rungs higher, because the price path's total variation is about 24 times
// its net drift: the same ground gets crossed again and again. One grid
// alone cannot do both jobs, so this bot runs two grids on the same cash: a
// fast grid (15 bps rungs, at most 4 lots) that keeps the trade count up, and
// a slow grid (30 bps rungs, at most 6 lots) that earns the money. Both sell
// two rungs above the rung they bought on, which clears the round-trip cost
// with room to spare. Backtested on the dev window the pair made about
// +$14.30 with 144 trades, and in rolling 4-hour windows it met the
// 20-trade bar in 20 of 21, with a median window PnL of about +$1.41 and a
// worst window of about -$13.86 on a window where the price fell 1.14%
// (buy-and-hold lost about as much there, because a long-only grid rides a
// falling window the same way).
//
//   - Levels: each grid anchors its ladder at the first close it sees (the
//     slow grid's anchor sits half a fast rung higher, so the two ladders
//     interleave). A level is floor(ln(close / anchor) / ln(1 + step)).
//     Levels are absolute prices, so a lot bought on a dip can be sold on
//     any later recovery to its rung, however many bars later.
//   - Buys, on a bar's close (filled at the next open): when the level
//     index falls, one $100 lot per rung crossed down, for a rung the bot
//     holds no lot on (filled or still waiting for its fill), while lots
//     and cash allow. At most 10 lots in all (4 fast + 6 slow), so at most
//     the whole $1,000 is ever invested.
//   - Sells, on a bar's close: a lot is sold whole once the level index
//     stands two rungs above the lot's rung. The trigger is checked on
//     every bar, not only on the bar the level crosses, because a lot
//     bought for $100 holds only about $99.96 of coin after the buy's fee,
//     so on the very bar its rung is crossed its worth can sit a few cents
//     under the $100 minimum and the market refuses the sale: the lot stays
//     held and the sale is tried again on the next bar, until it fills.
//     A lot is only ever sold once its buy has filled, and a sell the
//     market refuses leaves the lot held: the lot is dropped from the books
//     only when its sell fill arrives. Each sell attempt carries a fresh
//     client id, so a refused attempt never blocks the next one.
//   - Orders cap their slippage at 100 bps (1%) past the close they were
//     decided on, so a buy into a gap or a sell into one is refused rather
//     than filled for almost nothing.
//   - The math runs in float64 on + - * / and Math.log alone, each
//     deterministic on the same inputs, and the bot reads no clock, no
//     environment and no randomness, so two runs on the same data answer
//     the same way.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
// $100 in quote units (USDC has 6 decimals).
const LOT_NOTIONAL = 100_000_000n;
// Price scale of CBBTC: price p means p / 10^5 USDC per coin.
const PRICE_SCALE = 100_000;
// Largest slippage allowed past the close an order was decided on, in bps.
const MAX_SLIP_BPS = 100;
// At most this many orders in one reply (the harness allows 16).
const MAX_ORDERS_PER_REPLY = 16;

interface Grid {
  step: number;
  anchor: number;
  sellRungs: number;
  maxLots: number;
}

interface Lot {
  grid: 'f' | 's';
  rung: number;
  qty: bigint;
  buyId: string;
}

// Two grids: fast 15 bps rungs, slow 30 bps rungs; both sell two rungs up.
const GRIDS: Record<'f' | 's', Grid> = {
  f: { step: 0.0015, anchor: 0, sellRungs: 2, maxLots: 4 },
  s: { step: 0.003, anchor: 0, sellRungs: 2, maxLots: 6 },
};

function levelOf(price: number, grid: Grid): number {
  return Math.floor(Math.log(price / grid.anchor) / Math.log(1 + grid.step));
}

// The books, kept in the closure so they live across batches of one run.
const lots: Lot[] = [];
const pendingBuys = new Map<string, { grid: 'f' | 's'; rung: number }>();
const pendingSells = new Map<string, Lot>();
let prevF = 0;
let prevS = 0;

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    if (state.warmingUp) return [];
    const closeRaw = state.close(SYMBOL);
    if (closeRaw === null) return [];
    const close = Number(closeRaw) / PRICE_SCALE;

    // Fold this batch's fills into the books. A filled buy opens a lot; a
    // filled sell closes the lot its order named. A refused buy frees its
    // rung so the next dip can try again; a refused sell leaves its lot held.
    for (const fill of batch.fills) {
      if (fill.side === 'buy') {
        const p = pendingBuys.get(fill.client_id);
        if (p === undefined) continue;
        pendingBuys.delete(fill.client_id);
        if (fill.status === 'filled') {
          lots.push({ grid: p.grid, rung: p.rung, qty: BigInt(fill.qty), buyId: fill.client_id });
        }
      } else {
        const lot = pendingSells.get(fill.client_id);
        if (lot === undefined) continue;
        pendingSells.delete(fill.client_id);
        if (fill.status === 'filled') {
          const idx = lots.indexOf(lot);
          if (idx >= 0) lots.splice(idx, 1);
        }
      }
    }

    // Anchor both ladders at the first close seen; the slow anchor sits half
    // a fast rung higher so the two ladders interleave.
    if (GRIDS.f.anchor === 0) {
      GRIDS.f.anchor = close;
      GRIDS.s.anchor = close * Math.exp(GRIDS.f.step / 2);
      prevF = 0;
      prevS = 0;
      return [];
    }

    const lf = levelOf(close, GRIDS.f);
    const ls = levelOf(close, GRIDS.s);
    const orders: OrderInput[] = [];

    // Sells first: every filled lot whose level stands two rungs above its
    // own rung is sold whole, every bar until its fill arrives.
    for (const lot of lots) {
      if (orders.length >= MAX_ORDERS_PER_REPLY) break;
      const grid = GRIDS[lot.grid];
      const lvl = lot.grid === 'f' ? lf : ls;
      if (lvl >= lot.rung + grid.sellRungs) {
        const id = `s-${lot.buyId}-${state.seq}`;
        orders.push({
          side: 'sell',
          symbol: SYMBOL,
          qty: lot.qty,
          max_slippage_bps: MAX_SLIP_BPS,
          client_id: id,
        });
        pendingSells.set(id, lot);
      }
    }

    // Buys: one $100 lot per rung crossed down, for a rung with no lot held
    // or already on its way, while lots and cash allow.
    let cash = state.cash;
    const heldF = new Set<number>();
    const heldS = new Set<number>();
    for (const lot of lots) (lot.grid === 'f' ? heldF : heldS).add(lot.rung);
    for (const p of pendingBuys.values()) (p.grid === 'f' ? heldF : heldS).add(p.rung);
    let nF = lots.filter((l) => l.grid === 'f').length + [...pendingBuys.values()].filter((p) => p.grid === 'f').length;
    let nS = lots.filter((l) => l.grid === 's').length + [...pendingBuys.values()].filter((p) => p.grid === 's').length;
    const buyRungs = (grid: 'f' | 's', from: number, to: number): void => {
      for (let r = to; r < from; r++) {
        if (orders.length >= MAX_ORDERS_PER_REPLY) return;
        const held = grid === 'f' ? heldF : heldS;
        if (held.has(r)) continue;
        if ((grid === 'f' ? nF : nS) >= GRIDS[grid].maxLots) return;
        if (cash < LOT_NOTIONAL) return;
        const id = `b-${grid}-${r}-${state.seq}`;
        orders.push({
          side: 'buy',
          symbol: SYMBOL,
          notional_quote_units: LOT_NOTIONAL,
          max_slippage_bps: MAX_SLIP_BPS,
          client_id: id,
        });
        pendingBuys.set(id, { grid, rung: r });
        held.add(r);
        if (grid === 'f') nF++;
        else nS++;
        cash -= LOT_NOTIONAL;
      }
    };
    if (lf < prevF) buyRungs('f', prevF, lf);
    if (ls < prevS) buyRungs('s', prevS, ls);

    prevF = lf;
    prevS = ls;
    return orders;
  },
});
