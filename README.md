[![Pump.fun 6h Free Paper Replay](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=bounty)
[![Rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/dian566/pumpfun-replay-dec13/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=bounty)
[![Reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/dian566/pumpfun-replay-dec13/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=bounty)

# Pump.fun 6h Free Paper Replay — Completion Rider (Dec 13)

An autonomous paper-trading bot for the [Pump.fun 6h Free Paper Replay: Top 10 Bots Share $2 (Dec 13)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750) bounty on [make.fun](https://make.fun). It trades pump.fun tokens on a replay of Solana chain data (harness `agent-fun/replay/v2`, house template `pumpfun-replay`, ranked by net PnL), starting from 10 SOL of paper money. No real funds move.

## Idea

Most pump.fun coins bleed — unconditional forward returns on the dev window are negative at every horizon, and loose entries lose to the ~2.5% round-trip curve fees alone. The one regime with positive expectancy is **near completion**: curves holding 50–85 real SOL approach the ~85 SOL migration threshold and tend to get bought into completion. This bot only buys there, and only when the last 40 slots of tape confirm broad demand: net buy flow ≥ 0.3 SOL, ≥ 3 buys from ≥ 3 distinct wallets, price up 8–200% and near its window high, no single wallet supplying more than 70% of buy SOL.

## Rules

- **Entry:** real SOL 50–85, age ≥ 10 slots, tape signal above; 0.50 SOL per position, one buy per mint, at most 5 open, at most 3 SOL at cost.
- **Exit:** sell whole on take-profit +40%, stop-loss −15%, or max hold 900 slots. No fade exit, no trailing stop — both cut winners before they pay.
- **Guardrail probes:** the run needs a ≥ 0.01 SOL round trip on ≥ 20 distinct coins, and completion trades are rare, so when filled distinct coins lag a 30-coin pace over the 6 hours the bot opens tiny 0.012 SOL probe round trips on liquid curves and sells as soon as the buy lands.
- **Determinism:** all money math is integer lamports; no clock, no randomness, insertion-ordered iteration only — the two graded executions produce byte-identical action logs.

## Layout

- `main.ts` — entrypoint (`node /bot/main.ts`, node22)
- `strategy.ts` — the bot
- `vendor/agentfun-bot.ts` — the kit's SDK shim, vendored byte for byte
- `.makefun/owner.json` — payout wallet claim file

## Grade locally

From the unpacked kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot <path to this repo> --driver process
```
