# Testing and evaluation

What we tested, how to repeat it, what went wrong, and what is still unproven. All payments are real, on CKB testnet with test coins. The raw numbers are in [`results`](results).

## Run the tests yourself

You need Node 24 or newer, and Chrome or Chromium for the browser tests.

| What | Command | Needs |
|---|---|---|
| 62 unit tests, types and build | `npm ci && npm test && npm run typecheck && npm run build -w web` | Nothing else. Fiber is replaced by a test double. GitHub runs the same on every push |
| Browser tests on the live site | `npm run e2e` | Internet. About 8 minutes |
| One browser test | `npm run e2e -- https://skippa.hirving.dev cube-desktop` | Internet |
| The wallet inside the browser | `TEST_WALLET=.test-wallet.json npm run e2e -- https://skippa.hirving.dev wallet` | 400 test CKB. The first run makes a throwaway key and prints its address |
| The Connect wallet path | `e2e/stand-in/serve.sh`, then in another terminal `TEST_WALLET=.test-wallet.json npm run e2e -- http://127.0.0.1:4173 connect` | The same test wallet |
| Several players at once | `node e2e/load.mjs <your API> 5` | Your own server, see below |
| One whole session, with replay and refusal checks | `node server/scripts/live-check.mjs <your API>` | Your own server |

Add `--json results.json` to save the numbers and `--shots shots` to save a picture when a test fails. Any failure ends with a non-zero exit code.

To run the browser tests in a clean container:

```sh
docker run --rm --shm-size 1g -v "$PWD":/app -w /app node:24-alpine \
  sh -c "apk add -q chromium && npm ci && node e2e/run.mjs"
```

**Good to know**
- Tests add `?test`, which keeps them out of the public counter.
- The server allows 10 new sessions an hour from one address. A full run uses four, so a third run within the hour is refused. Please don't point the load test at our server. It holds six demo wallets, and judges use them.
- Times depend on your connection and on the testnet.

## What the browser tests check

| Test | It fails unless |
|---|---|
| `first-screen-desktop`, `first-screen-phone` | After 10 s, no main page shows a loading text, a dash, a zero or an error, or scrolls sideways, and the main button is on the first screen |
| `tour-desktop`, `tour-phone` | All seven steps work: demo wallet, skip, auto-skip, the ad returning when the balance runs out, top-up, three overcharges refused, and Stop with a closing transaction on chain |
| `cube-desktop`, `cube-phone` | In cube composer the level waits for the player's choice, the ad and the skip both work, a reload can't reuse an old payment, and the proof page confirms the payment |
| `joyid` | Connect wallet opens the wallet window and shows the steps on the game page, the real JoyID popup opens from that window, and closing it is handled |
| `wallet` | A Fiber node in the browser opens a channel, pays for two skips and closes on chain |
| `connect` | Through the wallet window, with the steps and the connected address shown on the game page, one approval funds the browser wallet, even if the network drops while sending and the page is reloaded. Everything unspent returns |

The unit tests cover the money rules: one payment per level, no replay across levels or sessions, the wrong price, the session cap, the player's own limit (which a game can't lift), the channel balance read from the node, a payment whose outcome is unknown, restarts, the queue, the limits on public endpoints, and the SDK's 12 second limit.

## Results

All of these ran on one server in a single region, with the test browser on the same server as the Fiber nodes. They leave out a real player's connection time.

### Full run on the published code, 17 December 2026

After the refill fix we ran everything again from a fresh copy of commit `4e4526c`. Nothing failed: 59 unit tests, all nine browser tests ([eight on the live site](results/2026-12-17-full-run-browser.json), [Connect wallet with a stand-in signer](results/2026-12-17-full-run-connect-stand-in.json)), the whole-session check, and [five players at once](results/2026-12-17-full-run-load-5.json).

| Measured | Result |
|---|---|
| First skip in cube composer, including getting the demo wallet | 0.30 and 0.38 s |
| Automatic skip | 0.31 and 0.28 s |
| Skips from the browser wallet | 0.97 and 0.64 s, then 1.24 and 0.41 s with Connect wallet |
| Browser wallet, opening its channel until ready | 56 s |
| Connect wallet, from approval until ready | 138 s |
| Channels closed on chain | 40 to 72 s |
| Five players, 50 payments | Median 0.18 s, slowest 0.29 s, all paid |
| An old payment used again for another level | Refused |

### Spending limit, live balance and more wallets, 18 December 2026

Run on a local build against the live testnet server. Nothing failed: 62 unit tests, `first-screen-desktop`, `first-screen-phone`, `tour-desktop`, `tour-phone`, `joyid` and `connect` with the stand-in signer. A scripted tour also set the limit to 2¢: after three skips the ad came back, with an offer to raise the limit, and raising it resumed skipping. The balance beside the game matched the node's after every skip, and stayed the same after the refused overcharge. `cube-desktop` and `cube-phone` can only run against the live site, so they run again after this is published.

### First browser tests, 17 December 2026

All nine passed: [seven on the live site](results/2026-12-17-browser-live.json), [the browser wallet](results/2026-12-17-browser-wallet.json) and [Connect wallet with a stand-in signer](results/2026-12-17-connect-stand-in.json).

| Measured | Result |
|---|---|
| First skip in cube composer, including getting the demo wallet | 0.30 s on both screen sizes |
| Automatic skip | 0.27 and 0.28 s |
| Channel closed on chain after Stop | 79 and 103 s |
| Browser wallet, opening its channel until ready | 112 s |
| Connect wallet, from approval until ready | 104 s |
| Connect wallet, cost of two skips and every network fee | 8.08 CKB, of which the skips are 8.08. The fees were too small to show at four decimals |

These runs came before the refill fix below. Skips from the browser wallet took 9.3 and 2.6 s in one run, and 1.2 and 0.4 s in the other.

### Several players at once, 17 December 2026

Each player pays for 10 levels, about one a second. That is faster than anyone can play.

| Players | Before the fix: median, slowest | After the fix: median, slowest |
|---|---|---|
| 1 | 0.19 s, 0.20 s | 0.17 s, 0.20 s |
| 3 | Did not finish. Payments stalled for over 20 s | 0.16 s, 0.21 s |
| 5 | 0.18 s, 9.38 s | 0.19 s, 0.29 s |
| 1, right after a busy spell | 0.19 s, 8.08 s (after 5 players) | 0.19 s, 0.20 s (after 3 players) |

**What was wrong.** Opening a channel can freeze the payer's Fiber node for up to about 20 seconds, and payments wait behind it. The server was opening new demo channels while people played.

**The fix.** It now waits for three quiet minutes, unless nearly every demo wallet is taken. In the tests straight after the fix, all 100 payments succeeded and none reached the 12 second limit.

In the stalled run, our load test also asked again too quickly and hit the server's request limit. We corrected that before the second round, so the two rounds differ in that one detail.

### Node to node, 16 December 2026

[Twenty payments](results/2026-12-16-node-to-node.json) between the two nodes: median 0.19 s, slowest 0.21 s. Channels opened in 44 to 59 s and closed in 52 to 96 s. The one-off script for this is not in the repo. `load.mjs` with one player repeats the payment part.

## Problems the tests found

| Found | What we did |
|---|---|
| In cube composer, the level changed before the player chose, and one level was lost | The gate now catches the click before any of the game's own code |
| The popup was half off the screen on phones, because the game is wider than a phone | It is now placed inside the part the player can see |
| With no connection, a payment could wait far too long | Every payment has a 12 second limit, then the ad plays |
| If our server dropped out just after a browser wallet had paid, the player still got the ad | The wallet's own confirmation now counts |
| About 63 CKB of change stayed in the browser after Finish | It is sent back too |
| Payments stalled while channels were opening | The refill fix above |

## What is not proven

- **A real wallet approval** is not covered by any automated test. It needs a person: JoyID with a passkey, or SafePal, MetaMask, Rabby, OKX, UTXO Global or UniSat installed in a browser. The tests open the real JoyID popup, and use a stand-in signer for the rest.
- **Real phones.** Phone tests use a phone-sized screen in desktop Chrome. Safari and Firefox are untested.
- **Real distances.** We have no timings from players around the world. On one poor home connection, some browser wallet skips took 10 s or more.
- **More than five players at once.** There are six demo wallets. The next visitor waits in a queue for about a minute or longer, and payments can slow down while a new wallet is opened for them.
- **A slow skip can still be charged.** If a payment takes longer than 12 seconds, the player sees the ad, and the payment may still arrive afterwards. It counts towards the session cap, and that level can't be charged twice.
- **Whether players will pay.** We have run no study with real players. The sources in the README are about ads and purchases in general, not about this product.
- **Security.** No outside audit. `npm audit` lists ten known issues under the wallet connectors, seven of them high. They all come from two libraries that CCC brings in: `ws`, a server-side library that browsers don't use, behind the high ones, and `elliptic`, which has no fix yet, behind the low ones.
- **Mainnet.** Everything here ran on testnet.
