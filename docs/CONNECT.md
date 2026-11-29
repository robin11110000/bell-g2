# Connect your broker (SnapTrade), `snaptrade` branch

Post-deadline work, kept off `main` so the judged submission is unchanged.

G2 buyers mostly hold accounts at **Robinhood, Schwab or Fidelity** (US) and **Trading 212 or Interactive Brokers** (Europe). Robinhood and Fidelity have no public trading API, so Bell connects through **SnapTrade**. The user signs in on the broker's own page through SnapTrade's Connection Portal, and Bell never sees their password.

## Flow (Telegram)

1. `/connect` → `Robinhood · Connect`
2. The bot replies with a **Sign in to Robinhood** button that opens the SnapTrade portal, plus **I've signed in**.
3. Bell looks up the linked account. Positions and P&L then appear on the glasses board and in `/pos`.
4. Orders still go through read-back, one tap to confirm and the daily loss cap.

| Broker | Through SnapTrade |
|---|---|
| Robinhood | view + trade |
| Trading 212 | view + trade |
| Schwab | view-only (trading needs a direct Schwab approval) |
| Fidelity | view-only |
| Interactive Brokers | Bell's direct IBKR adapter |

View-only accounts refuse order preparation with a clear message.

## Modes

- **Sandbox (no keys):** the portal step is simulated. The account uses demo data under the broker's name and follows that broker's view/trade rule. Tested in `test/telegram.test.js`.
- **Live:** set `SNAPTRADE_CLIENT_ID` and `SNAPTRADE_CONSUMER_KEY` in `.env`. `server/snaptrade.js` signs requests and calls registerUser, login (portal URL), accounts, positions, balances, quotes and trade/place. **Not yet run against real keys.**
