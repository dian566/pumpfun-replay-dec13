// Pump.fun 6h Free Paper Replay (Dec 13): Completion Rider entrypoint.
// The grader runs `node /bot/main.ts` on node22; the strategy lives in
// strategy.ts and the SDK shim is the kit's sdk/ts/makefun-bot.ts,
// vendored byte for byte under vendor/.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, PARAMS } from './strategy.ts';

await runBot(createStrategy(PARAMS));
