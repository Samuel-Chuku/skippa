# Skippa

**Free games without the ads: at every level, watch the ad or skip it for half a cent, paid instantly over Fiber.**

Try it: https://skippa.hirving.dev/try

Demo video (2:58): https://drive.google.com/file/d/1y5C9GfCdHqoXQBiqxEt4qotAgkUo8gk5/view

1. Press **Play without ads, no wallet**. You get a demo wallet with a funded Fiber channel.
2. Clear a level and press **Skip for ½¢**. Then turn on Auto-skip, or let the page play for you.
3. Let the balance run out, top up, let the game try to overcharge you, and press **Stop** to see the channel close on chain.

It runs on CKB testnet with test coins. Nothing costs you money.

**In someone else's game too.** [cube composer](https://skippa.hirving.dev/games/cube-composer/) is an open-source puzzle game by [David Peter](https://github.com/sharkdp/cube-composer), used under its MIT licence. Adding Skippa took five lines in one file, [shown here](https://skippa.hirving.dev/sdk/#example).

**You can watch the money.** Beside the game, the channel balance is read from the Fiber node every few seconds, with a list of what moved: each skip, the top-up, the refused overcharge and the close.

**Every skip has a proof.** Press **See proof** after a skip. The page asks the game's node again, then checks the payment's secret in your own browser.

**Prefer to hold your own keys?** On [the play page](https://skippa.hirving.dev/play):
- **Connect wallet** asks your wallet to approve one payment of 205 test CKB. It lists JoyID, plus any SafePal, MetaMask, Rabby, OKX, UTXO Global or UniSat wallet installed in your browser, connected through [CCC](https://github.com/ckb-devrel/ccc). That funds a real Fiber node running inside your browser, which then pays the game directly, with no popup for each skip. Press Finish and what you didn't spend goes back to your wallet, minus small network fees.
- No wallet? Choose **Send coins by hand instead** and fund it from any CKB wallet or the faucet.
- **Use my own Fiber wallet** shows an invoice at each level, to pay from a wallet you already have.

## A demo page, not how a game would look

The tour and play pages show everything at once on purpose: the channel balance, every payment, the overcharge test and the steps, so judges can see the money move. In a real game none of that sits next to the game. The player sees one button at the end of a level, "Skip for ½¢", and a small notice when the payment went through, with a link to its proof. The balance, the history and the spending limit would live on a separate wallet page the player opens when they want, so nothing gets in the way of playing. cube composer shows what that looks like in someone else's game.

## What is real and what is mocked

Fiber payments, channels, spending limits and refunds are real, on CKB testnet. The ads are labelled placeholders. The naira top-up is a simulated demo of the mainnet path: no money moves and no payment provider is involved.

| Part | Status |
|---|---|
| Fiber channels, payments, receipts and closing transactions | Real, on CKB testnet |
| Overcharge refusal | Real invoices from the game's node, refused by the wallet |
| Topping up | Real switch to a second funded channel |
| Spending limit | Real. The SDK in the browser and, for demo wallets, our payment server both refuse to pay past it |
| Refunds | Real. Stop closes the channel on chain and returns everything unspent |
| The ad | **Mocked.** A labelled placeholder |
| "Top up ₦500 by bank transfer or card" | **The naira payment is simulated** and labelled "Demo: no real payment is made". No provider is connected and no details are asked for. The channel switch that follows is real. It adds a fixed amount of test coins, not ₦500 at a live rate |
| Paying from your own Fiber wallet | Real. The payment crosses the public Fiber testnet to the game's node, and our demo wallets play no part |
| The wallet in your browser | Real. A Fiber node (fiber-js 0.10.1) with keys made and kept in your browser, and its own channel to the game |
| Demo wallets | Hosted by us. Our server runs both the player's node and the game's node, so you can try it without installing anything. Unspent coins return to our demo wallet |
| Dollar and cent amounts | CKB converted at the current CoinGecko price. Payments are in CKB |

## The problem and the bet

Ads interrupt free games, and few players ever pay to remove them. By an industry rule of thumb, only 2 to 5% make an in-app purchase [1]. One game developer lists "annoying" among the things players read into a "contains ads" tag, and says that is an assumption, not a study [2].

In Indonesia, Brazil, India and Nigeria, a thousand full-screen ads pay an estimated $1 to $6. In the US it is $12 to $25 [3]. A thousand skips at half a cent pay $5. So the price fits the first group, and US players would need a higher one.

In a survey of 7,000 gamers, half ranked skip features among the top things that make a longer ad acceptable [4].

Skippa keeps 10% of each skip; the developer keeps 90%. The split is a starting assumption we'll test with the first studios.

Whether players will pay at scale is not proven. The player chooses at every level and the ad is always free, so nobody is blocked.

## Why Fiber

A payment of half a cent can't carry a card fee, or an on-chain fee for every level. In a Fiber channel, only the opening and closing go on chain, and every level in between is its own payment.

Measured on 16 December 2026, with both nodes on one server:

| | Time |
|---|---|
| One level paid, node to node | median 0.19 s over 20 payments, slowest 0.21 s |
| Opening a channel | 44 to 59 s, so channels are opened before a visitor arrives |
| Closing a channel, until on chain | 52 to 96 s |

With five players paying at once, the median skip took 0.19 s and the slowest 0.29 s (17 December, browserless test on the same server).

Opening a channel can stall the payer's node for up to about 20 seconds. So the server refills its pool only after three quiet minutes, unless nearly every wallet is taken or someone is in the queue.

[Testing and evaluation](docs/TESTING.md) has every result, how to repeat it, the problems we found, and what is not proven.

## Technical breakdown

```
browser: game + skippa-sdk ──HTTPS──> Skippa API ──> game node (fnn 0.10.1)   makes invoices, receives
                                          └────────> payer node (fnn 0.10.1)  holds demo wallets, pays

browser wallet (fiber-js) ──secure WebSocket──> Skippa API (limits only) ──> game node
```

**One session**
1. The visitor leases two open channels from the pool: one to spend and one in reserve.
2. At each level, the game node makes an invoice with `new_invoice`. The session and level are written into it.
3. The wallet pays through the session's own channel, using `build_router` with that channel and then `send_payment_with_router`. One visitor can never spend another's balance.
4. The server waits until `get_invoice` says `Paid` on the game's node, then writes the receipt.
5. Stop calls `shutdown_channel`. The explorer link appears once the transaction is on chain.

**Top-up uses a second channel** because fnn v0.10.1 has no documented way to add funds to an open channel. The reserve is leased at the start, so topping up is instant.

**Paying from an outside wallet**
- The game's node has a channel to a public Fiber testnet node, so any wallet with a route can pay its invoices.
- The page shows the invoice, and the server unlocks the level only when the game's node reports it as paid.
- We tested it with a separate node connected to a different public node. Payments took about 2 seconds, with a 0.2% network fee.
- That channel can receive only so much before it needs refilling. If it can't cover a level, the option is hidden.

**A wallet inside the browser**
- The page loads fiber-js only when the player asks for it, about 7 MB.
- The player funds the node's CKB address with JoyID, connected through [CCC](https://github.com/ckb-devrel/ccc), or from any wallet by hand. An ordinary CKB wallet can't make Fiber payments itself, so it only supplies the coins.
- Connecting happens on its own page. The browser node needs an isolated page, and isolation cuts a page off from wallet popups.
- The node opens a private channel to the game and pays invoices with `send_payment`.
- On Finish, the channel closes with `shutdown_channel` and the rest goes to the connected wallet, or any testnet address the player gives. A second transaction sends the change left in the browser.
- Tested from an empty browser wallet on 17 December 2026, with the browser on the same server: the channel was ready in 62 to 79 s, and skips took 0.3 to 0.9 s. On a poor home connection, some took 10 s or more.
- The game's node has no public port. The API passes the connection through and limits it per address and in total, because each channel a stranger opens locks 100 of our CKB.

**What protects the player**
- A game can only ask. Fiber payments are sent by the payer, and the SDK has no call that takes money.
- The wallet refuses a level that never started, a price other than the agreed one, another session's invoice, and anything past the session cap.
- **The player sets a limit.** "Stop paying after" starts at 10¢ and the player can change it at any time. The SDK in the browser and, for demo wallets, our payment server both refuse to pay past it, so a game can't go over it. When it is reached the ad comes back.
- If the balance is short or the network fails, the ad plays. A payment gets 12 seconds at most, so the game never stops.

**Proof of a payment**
- Off-chain payments have no block explorer page, so `/receipt` shows what can be checked instead.
- When a payment completes, Fiber gives the payer a secret whose SHA-256 is the payment hash. The page shows both, and your browser does the hashing.
- It also links the channel's opening transaction, and the closing one once it exists.
- For the demo wallets we run both nodes, so this proves the payment completed, not that two separate companies took part.

**What protects the developer**
- Receipts are unique by payment hash and by session and level, so one payment can't unlock two levels.
- If a payment's outcome is unknown, the server asks the node what happened. It never pays again blindly.

**Public endpoints** are limited per address and per day, and every outside call has a timeout. A low balance on either node raises an alert.

## Getting players in

**Today, on testnet**
- **One-click demo wallet.** A player presses "Play without ads, no wallet" and gets a wallet we host, with a funded Fiber channel. Nothing to install, nothing to sign.
- **Their own wallet.** "Connect wallet" works with JoyID, and with wallets the browser announces itself, such as SafePal, MetaMask, Rabby and OKX, plus UTXO Global and UniSat. One approval funds a Fiber wallet that runs in the player's browser. After that, skips need no popup. We have tested this with a stand-in signer, not yet with a real approval in each of these wallets.

**The mainnet plan.** None of this is built. The app only simulates the naira step.
1. When an ad is about to play, the player is offered a naira top-up. No app, no exchange account and no seed phrase.
2. They pay by bank transfer or card, through a licensed local payment partner.
3. The naira becomes USDI, and a Fiber LSP opens a channel to the player's browser wallet. In the hosted LSP model, signing keys and control of the funds stay with the player.
4. The player sees a naira balance. Each skip takes half a cent from it.
5. Cashing out to a bank is on the roadmap.

**Why this is easy for players.** They arrive through games they already play. The developer never touches the money. The ad stays the free default, so nobody has to pay to keep playing.

**What has to be true first**
- An integration with a payment partner.
- USDI liquidity on Fiber mainnet. Public nodes hold none yet.
- An LSP serving our players.

## The path to mainnet

This is a plan. None of it is built, and the demo only simulates the naira step.

1. **A payment partner takes naira** by bank transfer or card.
2. **A Fiber service provider (LSP) gives the player a channel** holding USDI, the dollar stablecoin in Fiber's mainnet configuration. The partner's payment covers its funding.
3. **The player just sees a balance.** The wallet inside the game holds the player's keys in their browser, so the player keeps control without ever handling a wallet.

What that depends on:
- **A newer Fiber release.** v0.10.1, which Skippa runs, has no LSP support. Hosted LSP and its `lsp_*` RPCs first appear in the v0.11.0 release candidates. They register and manage players as tenants. The channels themselves open through `open_channel_with_external_funding`, where the player's side signs, so the game needs a built-in signer.
- **USDI liquidity.** Fiber's public mainnet nodes hold no USDI yet, according to its documentation.
- **A licensed partner** for naira, and its fees. ₦500 is a small amount for a bank or card payment, so the real minimum may have to be higher.

## Roadmap

These are plans, not built yet.

**Next 1 to 2 months**
- Publish skippa-sdk to npm.
- Pilots with two or three Nigerian studios, measuring repeat skippers, repeat top-ups and whether games keep Skippa after 30 days.

**Next 3 to 6 months**
- Upgrade to Fiber v0.11 for hosted LSP.
- Mainnet with USDI.
- A licensed naira payment partner for top-ups and cash-out.

**Next 6 to 12 months**
- Plugins for web game portals and engines, Phaser first.
- A security review of the in-browser Fiber wallet.
- Games inside mobile apps.
- Lightning top-ups.

## Limits

- There are six demo wallets at a time. The next visitor waits in a queue, or plays with ads.
- If a payment takes longer than 12 seconds, the player sees the ad and may still be charged for that skip. It can't happen twice for one level.
- Players don't hold their own keys when they use a demo wallet.
- The browser wallet needs at least 205 test CKB: a 100 CKB deposit that Fiber locks until the channel closes, at least 41 to spend, and change. Opening takes about two minutes.
- Our tests of the Connect button use a stand-in signer. We have not yet approved a payment for real with JoyID, SafePal, MetaMask, Rabby, OKX, UTXO Global or UniSat.
- The browser wallet lives in one browser. Clearing the browser's data loses it, and an open channel can't be recovered from the key backup. It needs a desktop or recent mobile browser.
- Skippa runs in our own game and one open-source game that we added it to ourselves. No outside studio uses it yet.
- In cube composer, only the "Next level" button is held back. The game's level menu and its keyboard shortcut still move on without an ad. The game itself is made for wider screens than a phone.
- The SDK is not on npm yet, and you have to run your own Skippa server.
- Real phones, Safari, Firefox and a real JoyID approval are not covered by our tests. The [full list](docs/TESTING.md#what-is-not-proven) says what else is unproven.

## Run it

You need Node 24 or newer.

```sh
npm install
npm test            # server and SDK
npm run dev -w web  # the site, using the hosted testnet API
npm run e2e         # browser tests on the live site, with real testnet payments
```

To run your own nodes and API on a Linux server with Docker:

```sh
cd infra
./setup-nodes.sh          # makes keys and a password, and prints neither
docker compose up -d
```

Both nodes then need testnet CKB from https://faucet.nervos.org. Each pool channel uses 141 CKB from the payer and 100 from the game. `node server/scripts/live-check.mjs` plays a whole session against your server.

| Folder | What's in it |
|---|---|
| `web` | The game, tour, dashboard and SDK docs |
| `sdk` | `skippa-sdk`: the level gate and the server-side payment check |
| `server` | Sessions, channel pool, payments and receipts |
| `web/public/games` | cube composer by David Peter, with its licence and our five lines |
| `e2e` | Browser and load tests |
| `docs` | Test guide and raw results |
| `infra` | Docker setup for the two Fiber nodes and the API |

## Sources

1. Unity, [Game monetization guide](https://unity.com/resources/mobile-game-monetization-guide). It calls 2 to 5% "an industry rule of thumb".
2. Vesko Tenekedzhiev on Game Developer, [Why I removed in-app purchases and ads](https://gamedeveloper.com/business/why-i-removed-in-app-purchases-and-ads), 2021.
3. RevenueFlex, [App monetization in emerging markets](https://revenueflex.com/blog/app-monetization-emerging-markets-strategy/), May 2026. An industry estimate from an ad company. It gives one range for the four countries together and no method.
4. Deloitte, [Improve mobile game advertising](https://www.deloitte.com/us/en/Industries/tmt/articles/improve-mobile-game-advertising.html).
