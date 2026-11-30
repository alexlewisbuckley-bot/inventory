import { needsBankDetails, type PaymentMethod } from './enums'

/**
 * What goes on a self-billing invoice, as text rather than as ink.
 *
 * Split from the drawing on purpose. Whether the bank block appears, how
 * the money reads, what the description says — those are the parts that
 * can be wrong in a way that matters to a customer holding the paper, and
 * they are testable as strings. Where the ink lands on the page is not,
 * and pretending otherwise produces tests that assert coordinates and
 * break when a margin moves.
 */

export interface InvoiceLine {
  brand: string
  model: string
  serial?: string | null
  /** What this one cost, in minor units. */
  amount: number
}

export interface InvoiceData {
  invoiceNo: string
  invoiceDate: Date
  sellerName: string
  addressLines: string[]
  /** The watches, as the attached invoice words them: brand, reference, serial. */
  lines: InvoiceLine[]
  /** The total, in minor units of `currency`. The lines carry the parts. */
  amount: number
  /** How the purchase is treated, which decides the line under the total. */
  vatScheme: string
  /** A company's licence and TRN, printed under its address. */
  tradeLicence?: string | null
  taxNumber?: string | null
  currency: string
  paymentMethod: PaymentMethod
  bankAccountName?: string | null
  bankName?: string | null
  bankAccountNumber?: string | null
  bankIban?: string | null
  bankSwift?: string | null
}

/**
 * "210,000 AED", not "AED 210,000".
 *
 * Deliberately not `formatCurrency`, which puts the code first and is right
 * everywhere else in the product. This one figure has to match the document
 * the business has been sending for eighty invoices, and a customer
 * comparing their new copy against an old one should find them identical.
 *
 * Whole units, because that is how these are agreed and how the attached
 * invoice prints them. The fils are not dropped from the record, only from
 * the line — and a purchase has never been struck in fractions of a dirham.
 */
export function invoiceMoney(minor: number, currency: string): string {
  const whole = Math.round(minor / 100)
  return `${whole.toLocaleString('en-GB')} ${currency}`
}

/** Day, month, year — the way the attached invoice dates itself. */
export function invoiceDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`
}

/**
 * The watch, in one line.
 *
 * "Rolex 126719BLRO SN: T1234567". The serial is what makes the document
 * about one specific watch rather than about a model, which is the whole
 * of its value as evidence — so it is included whenever it is known and
 * the line simply reads shorter when it is not.
 */
export function describeWatch(data: Pick<InvoiceLine, 'brand' | 'model' | 'serial'>): string {
  const parts = [data.brand.trim(), data.model.trim()].filter(Boolean)
  const serial = data.serial?.trim()
  return serial ? `${parts.join(' ')} SN: ${serial}` : parts.join(' ')
}

export interface BankLine { label: string; value: string }

/**
 * The account the money is going to, or nothing at all.
 *
 * The attached template prints this block always, with the lines blank.
 * Blank lines on a cash purchase invite the question "was this meant to be
 * filled in?", which is exactly the question a document handed over as
 * evidence should never raise. So the block appears when there is a
 * transfer to describe and is absent otherwise.
 */
export function bankLines(data: InvoiceData): BankLine[] {
  if (!needsBankDetails(data.paymentMethod)) return []
  const lines: BankLine[] = [
    { label: 'Account Name:', value: data.bankAccountName?.trim() ?? '' },
    { label: 'Bank Name:', value: data.bankName?.trim() ?? '' },
    { label: 'Account Number:', value: data.bankAccountNumber?.trim() ?? '' },
    { label: 'IBAN:', value: data.bankIban?.trim() ?? '' },
    { label: 'SWIFT / BIC:', value: data.bankSwift?.trim() ?? '' },
  ]
  // A label with nothing after it is noise on a document somebody keeps.
  return lines.filter((line) => line.value.length > 0)
}

/**
 * How the payment is described on the customer's copy.
 *
 * Cash and USDT say so, because the seller's own record of being paid is
 * this piece of paper and "how" is half of what it has to tell them. A
 * transfer needs no line, because the account block below says it.
 */
export function paymentLine(method: PaymentMethod): string | null {
  if (method === 'CASH') return 'Paid in cash'
  if (method === 'USDT') return 'Paid in USDT'
  return null
}

/** The sentence that makes the VAT treatment explicit, as the attached one does. */
export const MARGIN_SCHEME_LINE = 'Sold under the VAT secondhand margin scheme'

/**
 * What the document says about VAT, which is not always the margin scheme.
 *
 * Alex: "Depends, let me pick." A watch from a private individual carries
 * no reclaimable input VAT and the attached invoice says so on its face.
 * A registered company may charge VAT that is recoverable, and the margin
 * wording over a recoverable amount is wrong in the direction that costs
 * money — so the line follows the scheme rather than being printed
 * regardless.
 *
 * Null where there is nothing to say: a zero-rated or reverse-charge
 * purchase is stated by its own line, and an unknown scheme is better
 * left blank than described wrongly.
 */
export function vatLine(scheme: string): string | null {
  if (scheme === 'MARGIN') return MARGIN_SCHEME_LINE
  if (scheme === 'STANDARD') return 'VAT charged at the standard rate'
  if (scheme === 'ZERO_RATED') return 'Zero rated for VAT'
  if (scheme === 'REVERSE_CHARGE') return 'Reverse charge applies'
  return null
}

/** What the document is, in its own words. */
export const DOCUMENT_TITLE = 'Self-Billing Invoice'
