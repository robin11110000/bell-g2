// Guard rails that run before any order is sent, even in paper mode.

/**
 * @param {object} order priced intent: side, qty, estValue
 * @param {{ dayPnl: number, buyingPower: number }} account
 * @param {{ dailyLossCap: number, maxOrderValue: number }} limits
 * @param {number} held signed share count currently held in order.symbol
 * @returns {{ ok: boolean, reason?: string, lossRoom: number }}
 */
export function checkOrder(order, account, limits, held = 0) {
  const lossRoom = Math.round((limits.dailyLossCap + Math.min(0, account.dayPnl)) * 100) / 100;
  // An order only reduces risk if it shrinks an existing position without flipping it.
  const reducing = (order.side === 'sell' && held > 0 && order.qty <= held)
    || (order.side === 'buy' && held < 0 && order.qty <= -held);
  if (reducing) return { ok: true, lossRoom };
  if (lossRoom <= 0) {
    return { ok: false, reason: `Loss cap hit (-$${limits.dailyLossCap}). Closing only.`, lossRoom };
  }
  if (order.estValue > limits.maxOrderValue) {
    return { ok: false, reason: `Over max order $${limits.maxOrderValue}`, lossRoom };
  }
  if (order.side === 'buy' && order.estValue > account.buyingPower) {
    return { ok: false, reason: 'Not enough buying power', lossRoom };
  }
  return { ok: true, lossRoom };
}
