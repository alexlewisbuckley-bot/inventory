/**
 * A purchase, as a row in a spreadsheet.
 *
 * Alex asked for every purchase to land in a Google Sheet, and then chose
 * what goes in it: everything except the Emirates ID number and the home
 * address.
 *
 * That choice is enforced here rather than remembered at the call site,
 * and it is the reason this file exists as its own module. A sheet is one
 * link away from everybody it has ever been shared with; the system is
 * behind a login and an audit trail. Those two fields are the difference
 * between a bookkeeping record and a copy of somebody's identity, and a
 * guard that lives next to a test is worth more than a good intention in
 * a service three hundred lines long.
 *
 * Pure, so the row can be checked without a network.
 */

/** What this row knows about, and nothing more. */
export interface SheetPurchase {
  invoiceNo: string
  invoiceDate: Date
  sellerName: string
  sellerPhone: string | null
  sellerEmail: string | null
  stockNo: number
  brand: string | null
  reference: string
  serial: string | null
  /** Minor units, in `currency`. */
  amount: number
  currency: string
  /** Minor units, in the base currency every report adds up in. */
  amountBase: number
  paymentMethod: string
  vatScheme: string
  recordedBy: string | null
}

/**
 * The columns, in order, once.
 *
 * Header and row are generated from one list so they cannot drift — a
 * spreadsheet whose headings stopped matching its columns is worse than
 * one with no headings, because it is quietly read as though they match.
 */
const COLUMNS: Array<{ heading: string; of: (purchase: SheetPurchase) => string }> = [
  { heading: 'Invoice', of: (p) => p.invoiceNo },
  { heading: 'Date', of: (p) => isoDay(p.invoiceDate) },
  { heading: 'Seller', of: (p) => p.sellerName },
  { heading: 'Phone', of: (p) => p.sellerPhone ?? '' },
  { heading: 'Email', of: (p) => p.sellerEmail ?? '' },
  { heading: 'Stock no', of: (p) => String(p.stockNo) },
  { heading: 'Brand', of: (p) => p.brand ?? '' },
  { heading: 'Reference', of: (p) => p.reference },
  { heading: 'Serial', of: (p) => p.serial ?? '' },
  /*
   * Figures as plain numbers, not "210,000 AED".
   *
   * A spreadsheet is a thing people total. A formatted string with a comma
   * and a currency code in it is text, and a column of text sums to zero
   * — silently, with no error anywhere, which is the worst way for a
   * number to be wrong.
   */
  { heading: 'Amount', of: (p) => majorUnits(p.amount) },
  { heading: 'Currency', of: (p) => p.currency },
  { heading: 'Amount (AED)', of: (p) => majorUnits(p.amountBase) },
  { heading: 'Paid by', of: (p) => p.paymentMethod },
  { heading: 'VAT', of: (p) => p.vatScheme },
  { heading: 'Recorded by', of: (p) => p.recordedBy ?? '' },
]

/** The fields that are deliberately not in the sheet, named so a test can say so. */
export const WITHHELD = ['idNumber', 'addressLine1', 'addressLine2'] as const

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}

/** Minor units as a plain decimal a spreadsheet will treat as a number. */
function majorUnits(minor: number): string {
  return (minor / 100).toFixed(2)
}

export function sheetHeader(): string[] {
  return COLUMNS.map((column) => column.heading)
}

export function sheetRow(purchase: SheetPurchase): string[] {
  return COLUMNS.map((column) => column.of(purchase))
}

/**
 * The sheet id out of whatever somebody pasted.
 *
 * Alex sent a link rather than an id, which is what anybody would do —
 * the id is the thing in the middle of the URL and nobody thinks of a
 * spreadsheet as having one. Both are accepted, and a bare id is passed
 * through so the field keeps working for somebody who does know.
 */
export function spreadsheetIdFrom(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const inUrl = /\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/.exec(trimmed)
  if (inUrl) return inUrl[1]!
  // A bare id: Google's are long and have no slashes or spaces in them.
  return /^[a-zA-Z0-9-_]{20,}$/.test(trimmed) ? trimmed : null
}
