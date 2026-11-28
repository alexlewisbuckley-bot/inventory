/**
 * The two sums a buy-back is made of, where both sides can reach them.
 *
 * These lived in `buyback-service`, which imports the database, so the
 * dialog that writes a loan could not call them and did its own arithmetic
 * inline instead. It got the arithmetic right and the currency wrong:
 *
 *   Alex: "$50,000 ... 1% ... $136 a month".
 *
 * One per cent of fifty thousand dollars is five hundred dollars. The
 * preview multiplied correctly, in dollars, and then handed the answer to
 * the display formatter — which takes a figure in dirhams and converts it.
 * Five hundred, read as dirhams, is $136. The number was divided by the
 * exchange rate on its way to a screen that had never multiplied by it.
 *
 * So they move here, where the dialog and the service can call the same
 * function and cannot drift, and the parameter stops claiming a currency
 * it never required.
 */

/**
 * What one month's interest comes to.
 *
 * Currency-agnostic, and that is the whole point: the answer comes back in
 * whatever currency the principal was in. The charge rows rely on this,
 * raising `amount` from the principal as typed and `amountBase` from the
 * principal in dirhams — the same rate applied to two figures, not one
 * figure converted twice.
 *
 * Rounded to the minor unit once, here, so the figure charged and the
 * figure reported are the same number rather than two roundings of one
 * calculation that drift apart by a fil.
 */
export function monthlyFor(principal: number, rateBps: number): number {
  return Math.round((principal * rateBps) / 10_000)
}

/**
 * The rate implied by an amount somebody typed, in basis points.
 *
 * Both figures in the same currency, as above. The inverse of `monthlyFor`
 * only to the nearest basis point: a flat amount somebody agreed is stored
 * as itself in `monthly_base` rather than being reconstructed from the rate
 * this returns, because 1,000 a month on 183,621 is 54.46 basis points and
 * neither 54 nor 55 of them is a thousand.
 */
export function rateFor(principal: number, monthly: number): number {
  if (principal <= 0) return 0
  return Math.round((monthly * 10_000) / principal)
}
