// Completion Rider, Dec 13 edition — deterministic pump.fun paper bot for
// the agent-fun/replay/v2 harness (house template pumpfun-replay, 10 SOL
// paper capital, ranked by net PnL over a fresh 6-hour final window).
//
// Why this shape: earlier dev-window studies (24h of pump.fun chain data)
// showed unconditional forward returns are negative — most curves bleed and
// loose entries lose to the ~2.5% round-trip curve fees alone. The regime
// with positive expectancy is near completion: once a curve holds roughly
// 50-85 real SOL it is approaching the ~85 SOL migration threshold and
// tends to get bought into completion. So this bot trades ONLY that regime,
// and only when the recent tape confirms broad, rising demand. Falling
// curves are never bought (dip-buying lost in every sweep), winners are let
// run to +40% (a +25% cap clipped the few coins that carry the PnL), and
// there is no trailing stop or fade exit (both cut winners before they pay).
//
// Guardrails: a prize needs a >= 0.01 SOL round trip on >= 20 distinct
// coins and max drawdown <= 50%. Completion trades alone are too rare, so
// tiny 0.012 SOL probe round trips on liquid curves keep the distinct-coin
// count ahead of a 30-coin pace spread over the 6 hours.
//
// Determinism: integer lamport math everywhere money moves, no clock, no
// randomness, iteration only over insertion-ordered maps fed by the batch
// stream. The two graded executions emit byte-identical order logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

const SOL = 1_000_000_000n;
const BPS = 10_000n;
/** Curve fee on a sale: 95 bps protocol + 30 bps creator. */
const SALE_FEE_BPS = 125n;

export const PARAMS = {
  /** Entry lookback, slots. */
  lookback: 40,
  /** Minimum net buy flow inside the lookback, lamports (0.3 SOL). */
  minNetFlow: 300_000_000n,
  minBuys: 3,
  minBuyers: 3,
  /** Price rise over the lookback must sit inside [+8%, +200%]. */
  minRiseBps: 800,
  maxRiseBps: 20_000,
  /** Price must be at least 90% of the lookback high. */
  nearHighBps: 9_000,
  /** No single wallet may supply more than 70% of buy SOL. */
  maxWhaleBps: 7_000,
  /** Real SOL reserve band for a near-completion curve. */
  minReserve: 50n * SOL,
  maxReserve: 85n * SOL,
  /** A curve reaching 50 SOL within 10 slots is being bought hard. */
  minAgeSlots: 10,
  /** One 0.50 SOL ticket per mint: big enough to dilute fixed tx fees. */
  ticket: 500_000_000n,
  minTicket: 50_000_000n,
  buySlippageBps: 1_500,
  takeProfitBps: 4_000,
  stopLossBps: 1_500,
  maxHoldSlots: 900,
  cooldownSlots: 150,
  maxEntriesPerMint: 1,
  maxOpen: 5,
  maxExposure: 3n * SOL,
  /** Distinct-coin pace target for guardrail probes. */
  paceCoins: 30,
  paceSeconds: 21_600,
  probeSize: 12_000_000n,
  maxProbes: 1,
};

type Params = typeof PARAMS;

interface TradeTick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  wallet: Pubkey;
  /** Virtual-reserve price ratio; signal only, never money. */
  price: number;
}

interface CurveTape {
  bornSlot: number | null;
  ticks: TradeTick[];
  entries: number;
  lastExitSlot: number;
}

interface OpenTrade {
  openedSlot: number;
  filled: boolean;
  exiting: boolean;
}

/** Lamports a sale of `tokens` would net against reserves (vq, vt), after fees. */
function netSaleValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vq <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  const fee = (gross * SALE_FEE_BPS + BPS - 1n) / BPS;
  return gross - fee;
}

export function createStrategy(p: Params = PARAMS): Bot {
  const tapes = new Map<Pubkey, CurveTape>();
  const open = new Map<Pubkey, OpenTrade>();
  /** Probe mints: false while the buy is in flight, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  const filledCoins = new Set<Pubkey>();
  let firstBlockTime: number | null = null;
  let lastBlockTime: number | null = null;

  const tapeFor = (mint: Pubkey): CurveTape => {
    let tape = tapes.get(mint);
    if (!tape) {
      tape = { bornSlot: null, ticks: [], entries: 0, lastExitSlot: -1_000_000_000 };
      tapes.set(mint, tape);
    }
    return tape;
  };

  /** Tape confirmation for a near-completion curve at slot `now`. */
  const tapeConfirms = (tape: CurveTape, now: number, reserve: bigint): boolean => {
    if (reserve < p.minReserve || reserve > p.maxReserve) return false;
    if (tape.bornSlot === null || now - tape.bornSlot < p.minAgeSlots) return false;
    const windowStart = now - p.lookback;
    let buySol = 0n;
    let sellSol = 0n;
    let buyCount = 0;
    let anchorPrice = -1;
    let highPrice = 0;
    let lastPrice = 0;
    const perWallet = new Map<Pubkey, bigint>();
    for (const tick of tape.ticks) {
      if (tick.slot <= windowStart) {
        anchorPrice = tick.price;
        continue;
      }
      if (anchorPrice < 0) anchorPrice = tick.price;
      if (tick.isBuy) {
        buySol += tick.sol;
        buyCount += 1;
        perWallet.set(tick.wallet, (perWallet.get(tick.wallet) ?? 0n) + tick.sol);
      } else {
        sellSol += tick.sol;
      }
      if (tick.price > highPrice) highPrice = tick.price;
      lastPrice = tick.price;
    }
    if (buyCount < p.minBuys || perWallet.size < p.minBuyers) return false;
    if (buySol - sellSol < p.minNetFlow) return false;
    if (anchorPrice <= 0 || lastPrice <= 0) return false;
    const riseBps = Math.round((lastPrice / anchorPrice - 1) * 10_000);
    if (riseBps < p.minRiseBps || riseBps > p.maxRiseBps) return false;
    if (lastPrice * 10_000 < highPrice * p.nearHighBps) return false;
    let biggest = 0n;
    for (const amount of perWallet.values()) if (amount > biggest) biggest = amount;
    if (biggest * BPS > BigInt(p.maxWhaleBps) * buySol) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const txFee = state.txFeeLamports();
      const tradedNow = new Set<Pubkey>();

      for (const fill of batch.fills) {
        if (fill.status === 'filled' && !fill.client_id.startsWith('_')) {
          filledCoins.add(fill.mint);
        }
      }
      for (const event of batch.events) {
        if (event.block_time !== null) {
          if (firstBlockTime === null) firstBlockTime = event.block_time;
          if (lastBlockTime === null || event.block_time > lastBlockTime) {
            lastBlockTime = event.block_time;
          }
        }
        if (event.event === 'CreateEvent') {
          tapeFor(event.mint).bornSlot = event.slot;
        } else if (event.event === 'CompleteEvent') {
          // A completed curve never trades on the bonding curve again; drop
          // its tape so memory stays bounded over a busy 6-hour window. The
          // replay itself closes any position we still hold on it.
          const tape = tapes.get(event.mint);
          if (tape) tape.ticks = [];
        } else if (event.event === 'TradeEvent') {
          tapeFor(event.mint).ticks.push({
            slot: event.slot,
            isBuy: event.is_buy,
            sol: BigInt(event.sol_amount),
            wallet: event.user,
            price:
              Number(event.virtual_quote_reserves) /
              Number(event.virtual_token_reserves),
          });
          tradedNow.add(event.mint);
        }
      }
      // Keep only the lookback window plus a small margin on active tapes.
      const keepFrom = now - p.lookback - 5;
      for (const mint of tradedNow) {
        const tape = tapes.get(mint)!;
        let drop = 0;
        while (drop < tape.ticks.length && tape.ticks[drop]!.slot <= keepFrom) drop += 1;
        if (drop > 0) tape.ticks.splice(0, drop);
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingCount = new Map<Pubkey, number>();
      const sellPending = new Set<Pubkey>();
      for (const pending of state.pending.values()) {
        const mint = pending.order.mint;
        pendingCount.set(mint, (pendingCount.get(mint) ?? 0) + 1);
        if (pending.order.side === 'sell') sellPending.add(mint);
      }

      const orders: OrderInput[] = [];
      const orderCap = state.hello.caps.max_orders_per_batch;

      // 1) Exits: take-profit, stop-loss, or max hold — always sell in full.
      for (const [mint, trade] of open) {
        const position = state.positions.get(mint);
        if (!position) {
          if (!pendingCount.has(mint)) {
            open.delete(mint);
            const tape = tapeFor(mint);
            if (trade.filled) tape.lastExitSlot = now;
            else tape.entries -= 1;
          }
          continue;
        }
        trade.filled = true;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const mark = marks.get(mint);
        const vq = mark ? BigInt(mark.virtual_quote_reserves) : curve.virtual_quote_reserves;
        const vt = mark ? BigInt(mark.virtual_token_reserves) : curve.virtual_token_reserves;
        const value = netSaleValue(position.token_amount, vq, vt) - txFee;
        const cost = position.cost_lamports;
        // A zero-cost position (should not happen) has no meaningful TP/SL
        // ratio; only the max-hold rule below may close it.
        let shouldExit = trade.exiting;
        if (cost > 0n && value * BPS >= cost * (BPS + BigInt(p.takeProfitBps))) {
          shouldExit = true;
        }
        if (cost > 0n && value * BPS <= cost * (BPS - BigInt(p.stopLossBps))) {
          shouldExit = true;
        }
        if (now - trade.openedSlot > p.maxHoldSlots) shouldExit = true;
        if (!shouldExit) continue;
        trade.exiting = true;
        if (sellPending.has(mint) || orders.length >= orderCap) continue;
        orders.push({
          side: 'sell',
          mint,
          token_amount: position.token_amount,
          max_slippage_bps: 10_000,
        });
      }

      // 2) Probes: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const position = state.positions.get(mint);
        if (!position) {
          if (!pendingCount.has(mint)) probes.delete(mint);
          continue;
        }
        const curve = state.curves.get(mint);
        if (!curve || curve.complete || pendingCount.has(mint)) continue;
        if (orders.length >= orderCap) break;
        orders.push({
          side: 'sell',
          mint,
          token_amount: position.token_amount,
          max_slippage_bps: 10_000,
        });
        if (!selling) probes.set(mint, true);
      }

      // 3) Entries: one ticket per qualifying near-completion curve.
      let freeCash = state.freeCashLamports();
      let slotsLeft = Math.min(
        p.maxOpen - state.committedPositionCount(),
        state.hello.caps.max_open_positions - state.committedPositionCount(),
      );
      let exposure = 0n;
      for (const mint of open.keys()) {
        exposure += state.positions.get(mint)?.cost_lamports ?? 0n;
      }
      for (const mint of tradedNow) {
        if (orders.length >= orderCap || slotsLeft <= 0) break;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        if (pendingCount.has(mint) || probes.has(mint) || open.has(mint)) continue;
        const tape = tapes.get(mint)!;
        if (tape.entries >= p.maxEntriesPerMint) continue;
        if (now - tape.lastExitSlot < p.cooldownSlots) continue;
        if (!tapeConfirms(tape, now, curve.real_quote_reserves)) continue;
        let amount = p.ticket;
        const harnessCap = state.maxBuyLamports(mint);
        if (amount > harnessCap) amount = harnessCap;
        const exposureRoom = p.maxExposure - exposure;
        if (amount > exposureRoom) amount = exposureRoom;
        if (amount > freeCash - txFee) amount = freeCash - txFee;
        if (amount < p.minTicket) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: amount,
          max_slippage_bps: p.buySlippageBps,
        });
        freeCash -= amount + txFee;
        exposure += amount;
        open.set(mint, { openedSlot: now, filled: false, exiting: false });
        tape.entries += 1;
        slotsLeft -= 1;
      }

      // 4) Guardrail pacing: probe a liquid curve when distinct coins lag.
      const pacingKnown = firstBlockTime !== null && lastBlockTime !== null;
      if (probes.size < p.maxProbes && slotsLeft > 0 && pacingKnown) {
        const elapsedShare = Math.min(1, (lastBlockTime! - firstBlockTime!) / p.paceSeconds);
        const behindPace = filledCoins.size < Math.ceil(p.paceCoins * elapsedShare);
        if (behindPace) {
          // A buy may spend at most 1% of real reserve; demand 1.5x headroom.
          const minProbeReserve = (p.probeSize * 100n * 3n) / 2n;
          for (const mint of tradedNow) {
            if (orders.length >= orderCap || probes.size >= p.maxProbes) break;
            if (open.has(mint) || probes.has(mint) || pendingCount.has(mint)) continue;
            if (state.positions.has(mint) || filledCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (!curve || curve.complete) continue;
            if (curve.real_quote_reserves < minProbeReserve) continue;
            if (freeCash < p.probeSize + 2n * txFee) break;
            orders.push({
              side: 'buy',
              mint,
              quote_lamports: p.probeSize,
              max_slippage_bps: p.buySlippageBps,
            });
            probes.set(mint, false);
            freeCash -= p.probeSize + txFee;
          }
        }
      }
      return orders;
    },
  };
}
