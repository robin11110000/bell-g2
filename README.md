# Bell: the US market open on Even G2

**Track:** Exchanges & Stocks · Heads Up: Even Realities Hackathon

The first 30 minutes after the US open are when retail traders are most glued to a screen, and most likely to break their own rules. Bell puts that half hour on your Even G2 glasses:

- **Pre-open board:** your watchlist sorted by the biggest movers. Names that report earnings today come first, flagged `ER-AM` or `ER-PM`, and rows show the shares you hold.
- **One glance per stock:** last price, change, opening gap, day high and low, and your position with its P&L.
- **Speak an order:** hold the temple or ring and say *"buy 10 NVDA limit 5 under"*, *"sell half my Tesla"*, *"close AMD"* or *"buy 2k worth of AMD"*.
- **Read back, then one tap:** the glasses show `BUY 10 NVDA LMT 176.20 · ~$1,762 · loss room $412`. A tap confirms and a double tap cancels. Nothing is sent without that tap, and an unconfirmed order expires after 45 s.
- **Daily loss cap:** once you are down your cap for the day, Bell blocks new risk and only lets you reduce positions. It shows "loss room" at all times.
- **Telegram ↔ glasses:** type an order in Telegram and the read-back pops up on your glasses, waiting for one tap.
- **Telegram companion:** set your watchlist, cap and price alerts from Telegram, type orders in chat with Confirm and Cancel buttons, and get fills, alerts and loss-cap warnings. Telegram still reaches you when the glasses app is closed, which G2 can't do.
- **Stocks and crypto on one board:** BTC and ETH come live from **Binance** next to your stocks.
- **Paper trading only:** a $100k demo account by default, with no keys needed. Crypto orders fill at the live Binance price. Connect **Interactive Brokers** (paper), Binance Spot Testnet or Alpaca paper when you have keys.

## For judges: evaluate in 2 minutes

```bash
git clone https://github.com/robin11110000/bell-g2 && cd bell-g2
npm install
npm test            # 15 tests: order parser, risk rules, per-user Telegram bot, live Binance quotes
npm run server      # backend on :8787, demo mode, no keys needed
npm run dev         # glasses app on :5173 (browser preview: Enter = tap, Backspace = double tap)
npm run sim         # same app in the Even Hub simulator
```

Then type `buy 0.02 bitcoin` or `buy 10 NVDA limit 2 under` in the phone panel. You get a read-back on the glasses, and a tap sends it. `buy 500 TSLA` shows the risk guard.

**Telegram:** [@belleairbot](https://t.me/belleairbot), while the demo server is up. Every user gets their own demo account.

## Track apps and integration status

We list exactly what is verified, so nothing here is overstated.

| App | What Bell does with it | Status |
|---|---|---|
| **Binance** | Live crypto quotes (BTC, ETH, SOL, ...) on the glasses board and in Telegram, from the public market-data API. Demo orders fill at the live Binance price. | **Working and tested** (`test/binance.test.js` hits the live API) |
| **Binance Spot Testnet** | Signed order routing (`server/binance.js`) when `BINANCE_TESTNET_KEY/SECRET` are set | Implemented, not run against testnet keys yet |
| **Interactive Brokers** | Full adapter on the Client Portal Web API: accounts, positions, P&L, snapshots, orders with IBKR's confirmation replies (`server/ibkr.js`) | Implemented to the published API, **not yet verified** against a live gateway (no IBKR account during the week) |
| **Telegram** | Companion bot: per-user accounts, `/connect`, watchlist, loss cap, alerts, orders with a confirm button, notifications | **Working**, tested live and in `test/telegram.test.js` |
| **Connect your broker** (SnapTrade, extra) | `/connect` → Robinhood, Schwab, Fidelity, Trading 212: sign in on the broker's own page, Bell never sees the password. Robinhood and Trading 212 can trade; Schwab and Fidelity are view-only and refuse orders. See [docs/CONNECT.md](docs/CONNECT.md) | Sandbox flow **working and tested**; live SnapTrade API client implemented, not run against real keys |
| Alpaca (extra) | US stock quotes and paper orders | Implemented; optional |

**Verified in the official Even Hub simulator** (0.9.5, automation API): board, detail, list scrolling, hold-to-talk mic capture, read-back, confirm, the Binance crypto fill, the risk block and positions. `scripts/sim-e2e.mjs` replays the whole flow and saves every glasses frame. It caught two real bugs, which are fixed: a page re-create after a WebView reload, and the click index after scrolling.

**Demo video:** [watch (1:45)](https://cdn.jsdelivr.net/gh/robin11110000/bell-g2@0a8da1f/docs/demo.webm), recorded from the simulator's glasses framebuffer ([file](docs/demo.webm)).

**Not verified yet:** speech-to-text end to end (needs a Whisper-compatible key; the mic audio does reach the app in the simulator), and physical G2 hardware.

Screens captured from the official Even Hub simulator:

| Board | Read-back before sending |
|---|---|
| ![board](docs/sim-board.png) | ![confirm](docs/sim-confirm.png) |
| **Crypto filled at the Binance price** | **Risk guard** |
| ![filled](docs/sim-filled.png) | ![risk](docs/sim-risk.png) |

## Why it fits G2

| Judging criterion | Bell |
|---|---|
| Usefulness on G2 | Keeps your eyes off a second monitor at the busiest moment of the day; hands stay free |
| Read and write | A one-sentence voice order, a read-back, then one tap. Relative limits ("5 under", "2 percent below"), "half" and "all" use your live position |
| UX for display and voice | Fixed-width rows sized for 576×288, one thing per screen, no colour cues needed |
| Business and safety | Paper only, read-back on every order, 45 s expiry, a daily loss cap, a max order size, risk re-checked at send time, and no API keys in the glasses app |

**Who it's for:** G2 sells mainly in the US and Europe, at $599 plus the ring, to professionals and early adopters. The traders among them who would pay for a market-open tool are active traders, and the broker those people share across the US, Europe and the UAE is Interactive Brokers, which is also the stock broker this track names. Casual-investor apps like Robinhood don't allow third-party trading. Bell's broker layer is a plug-in (`server/broker.js`), so IBKR is the first live integration, and the hackathon build runs on a paper sandbox.

**Business model:** a $12/month subscription for active retail traders, plus broker referral revenue later (Interactive Brokers, Schwab, Alpaca). The loss cap and the read-back are the reason to pay: they are the discipline features prop firms and trading coaches already sell.

## Architecture

```
 Even G2  ◄─BLE─►  Even app WebView (app/, Vite + TS, Even Hub SDK)
                        │  HTTPS, Bearer token
                        ▼
                  Bell server (server/, Node 20, zero runtime deps)
                   ├─ broker.js     demo broker (simulated) │ Alpaca paper
                   ├─ binance.js    Binance live quotes │ Spot Testnet orders
                   ├─ ibkr.js       Interactive Brokers Client Portal API
                   ├─ accounts.js   one account per user, /connect broker picker
                   ├─ intent.js     deterministic voice → order parser (no LLM on the money path)
                   ├─ risk.js       loss cap, max order value, buying power
                   ├─ engine.js     board, positions, prepare → confirm, alerts, fills
                   ├─ stt.js        raw G2 mic PCM → WAV → Whisper-compatible API
                   ├─ earnings.js   Finnhub earnings calendar (optional)
                   └─ telegram.js   companion bot (long polling)
```

On the glasses there is one container for each of the header, body and footer. Lists use the native G2 list container, so the ring scrolls them. The board refreshes only its header while you are scrolling, so the cursor doesn't jump. The full list is rebuilt after 15 s of no input.

**Input map:**

| Screen | Tap | Double tap | Hold / release |
|---|---|---|---|
| Board | open stock | positions | speak order |
| Stock | speak order | back | speak order |
| Listening | send | cancel | release sends |
| Confirm | **send order** | cancel | |

The glasses menu also has *Watchlist*, *Positions* and *Speak order*.

## Run it

```bash
npm install
cp .env.example .env        # everything is optional; empty means demo mode
npm run server              # backend on :8787
npm run dev                 # app on :5173
```

Open http://localhost:5173 for the browser preview. Enter is tap, Backspace is double tap, the arrow keys scroll, and holding Space is hold. You can also type orders in the phone panel.

**In the Even Hub simulator:** `npm run sim`.

**On real G2:** run `npm run qr` and scan the code with the Even app. The phone must be able to reach your backend. Put its URL in `app.json` → `permissions[network].whitelist` and in `VITE_API_BASE`.

**Package for Even Hub:** `npm run pack` writes `bell.ehpk`. A prebuilt copy is at [docs/bell.ehpk](docs/bell.ehpk).

### Going live with real data

| Feature | Env vars |
|---|---|
| Alpaca paper trading and real quotes | `ALPACA_KEY_ID`, `ALPACA_SECRET_KEY` (paper keys) |
| Voice | `STT_API_KEY` (+ `STT_BASE_URL`, `STT_MODEL` for Groq or a local Whisper) |
| Earnings calendar | `FINNHUB_API_KEY` |
| Telegram | `TELEGRAM_BOT_TOKEN`, optionally `TELEGRAM_ALLOWED_USER` |
| Lock the API | `BELL_TOKEN`, entered once in the phone panel |

The server only talks to Alpaca's **paper** trading endpoint. There is no live trading code path.

### Telegram commands

**Try it: [@belleairbot](https://t.me/belleairbot).** Every Telegram user gets their own $100k demo account, watchlist, loss cap and alerts. The bot is online while the demo server is running.

`/connect` picks the account Bell trades through:

| Broker | Status |
|---|---|
| Demo account ($100k simulated) | live for everyone |
| Alpaca (paper) | live for the server owner; per-user OAuth with the hosted version |
| Interactive Brokers | waitlist, first live integration |
| Schwab / thinkorswim, Webull, Trading 212 | waitlist |

The waitlist buttons record which brokers real traders ask for (`GET /health` shows the counts). The bot never asks for passwords or API keys in chat. Live brokers will connect through the broker's own sign-in page.

`/board` `/pos` `/watch NVDA AMD` `/unwatch TSLA` `/cap 500` `/alert NVDA > 190` `/alerts`. You can also send a plain-text order and confirm it with a button.

## Tests

```bash
npm test        # order parser + risk rules
npm run build   # typecheck + bundle
```

## Roadmap

- Interactive Brokers via the Client Portal Web API, so real IBKR users can use Bell
- Opening-range and VWAP levels per stock, with a nudge when you are about to chase
- An end-of-day "did you follow your plan" grade, sent to Telegram
- Options: a one-line view of the greeks for positions expiring today

## License

MIT

## Built during the hackathon

Everything in this repo was written during the build week (Nov 23–29, 2026). What existed before and is used as-is:

- [Even Hub SDK](https://www.npmjs.com/package/@evenrealities/even_hub_sdk) `@evenrealities/even_hub_sdk`, the Even Hub CLI and the simulator
- Vite and TypeScript (dev tooling). The server has **zero runtime dependencies**.
- Public APIs: Binance market data, Telegram Bot API, Interactive Brokers Client Portal API, Alpaca, Finnhub, and OpenAI-compatible Whisper

## Feature requests (for the API teams)

1. **Even Hub SDK:** a way to show a short heads-up banner while another app is in the foreground. A price alert or order fill can't reach the glasses when Bell isn't open, which is why it goes to Telegram today.
2. **Even Hub SDK:** on-device speech-to-text, or a streaming transcription hook. Every app has to ship raw PCM to its own Whisper server, which adds latency to a voice order.
3. **Interactive Brokers:** an OAuth flow for retail third-party apps without vendor onboarding. Today a user must run the Client Portal Gateway locally and log in daily.
4. **Binance:** a paper-trading mode on the main account, not a separate testnet with different keys and balances.
5. **Telegram:** bot-initiated messages that can carry a confirm button with a server-enforced expiry. Bell emulates it with server-side order IDs that expire after 45 seconds.
