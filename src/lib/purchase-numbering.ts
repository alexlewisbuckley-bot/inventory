/**
 * The next number on a sequence this system did not start.
 *
 * The business is at 80, on a run of Word documents in a folder. A system
 * that began at 1 would leave two sequences both claiming to be the
 * purchase ledger, and the one on the customer's copy would be the wrong
 * one. So the first number this issues is 81, and after that it is simply
 * the highest it has seen plus one.
 *
 * Pure, and separated from the query that feeds it, because "what comes
 * after 80" is the part worth testing and a database round trip is not.
 */

/**
 * Where the sequence stands before this system has issued anything.
 *
 * The last invoice written by hand. Not a guess: it is the number on the
 * document Alex sent, and the first one issued here must be the one after
 * it.
 */
export const SEQUENCE_STARTS_AFTER = 80

/**
 * The numeric part of an invoice number, or null where it has none.
 *
 * Tolerant on purpose. Somebody will type "OSW-84" or " 84 " into the
 * editable field at some point, and the sequence should carry on from 84
 * rather than start again — the alternative is silently reissuing 81 and
 * colliding with a document already in a customer's inbox.
 */
export function numericPart(invoiceNo: string): number | null {
  const digits = invoiceNo.match(/\d+/g)
  if (!digits?.length) return null
  // The LAST run of digits, so "OSW-2026-84" reads as 84 rather than 2026.
  const value = Number(digits[digits.length - 1])
  return Number.isSafeInteger(value) ? value : null
}

/**
 * What to put in the box, given everything already issued.
 *
 * The highest number wins rather than the most recent, because a purchase
 * entered late — a Word-era invoice typed in afterwards — must not pull
 * the sequence backwards onto numbers already in use.
 */
export function nextInvoiceNo(existing: readonly string[]): string {
  let highest = SEQUENCE_STARTS_AFTER
  for (const invoiceNo of existing) {
    const value = numericPart(invoiceNo)
    if (value !== null && value > highest) highest = value
  }
  return String(highest + 1)
}
