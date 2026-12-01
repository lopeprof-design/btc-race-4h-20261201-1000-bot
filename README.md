# btc-race-4h-20261201-1000-bot

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/lopeprof-design/btc-race-4h-20261201-1000-bot/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/lopeprof-design/btc-race-4h-20261201-1000-bot/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

Tangga Arus: a two-speed price-ladder grid that trades Coinbase Wrapped BTC (cbBTC) minute by minute on 1-minute on-chain bars, for make.fun's "BTC scalp race on 1-minute bars" bounty. A full-size round trip costs about 0.15% at the $100 minimum size while a 1-minute close usually moves only about 0.07%, so chasing every wiggle bleeds out — a 10 bps grid selling one rung up lost money on every cycle in backtests on the dev window. Instead the bot buys $100 lots on dips down a fixed price ladder and sells each lot two rungs higher: a fast grid (15 bps rungs, at most 4 lots) keeps the trade count above the 20-trade bar, and a slow grid (30 bps rungs, at most 6 lots) earns the money. Graded locally on the dev window it made about +$14.30 with 144 trades, and in rolling 4-hour windows it met the 20-trade bar in 20 of 21.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/bars-replay/v1 on stdin/stdout: it reads the harness's hello and one batch per minute and answers each batch with its orders. `vendor/makefun-bars.ts` is the kit's protocol shim, copied byte for byte.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
