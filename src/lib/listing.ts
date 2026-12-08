import type { CurrencyCode } from './enums'

/**
 * A list of watches, priced for whoever is being sent it.
 *
 * Alex: "multi select watches and generate a PDF format product listing
 * based on either trade or retail with margin modification where
 * applicable."
 *
 * The two bases are not two columns of the same table, they are two
 * audiences. A trade list goes to another dealer and carries the trade
 * price; a retail list goes to a customer and carries the asking price.
 * Sending the wrong one is the expensive mistake this feature can make,
 * which is why the basis is chosen first and printed on the document.
 */

export const LISTING_BASES = ['TRADE', 'RETAIL'] as const
export type ListingBasis = (typeof LISTING_BASES)[number]

export const LISTING_BASIS_LABELS: Record<ListingBasis, string> = {
  TRADE: 'Trade',
  RETAIL: 'Retail',
}

export const LISTING_BASIS_HINTS: Record<ListingBasis, string> = {
  TRADE: 'Dealer to dealer. Carries the trade price.',
  RETAIL: 'To a customer. Carries the asking price.',
}

/** What a watch is already priced at, in minor units of the base currency. */
export interface ListingSource {
  tradeMinor: number | null
  estSaleMinor: number | null
}

/**
 * The price this basis starts from, or null where the watch has none.
 *
 * Null rather than a fallback to the other basis, deliberately. A watch
 * with no trade price on a trade list is a decision for the person
 * sending it — quote it, or take it off — and silently printing the
 * retail price to a dealer would be the worst of the three.
 */
export function basePrice(source: ListingSource, basis: ListingBasis): number | null {
  const minor = basis === 'TRADE' ? source.tradeMinor : source.estSaleMinor
  return minor === null || minor <= 0 ? null : minor
}

/**
 * A price with a margin on it, rounded to a whole unit of currency.
 *
 * Rounded because nobody quotes a watch at 12,265.37. The rounding is
 * applied after the percentage so that the figure on the page is the
 * figure meant, rather than a hidden fraction that reappears in a total.
 *
 * A negative percentage is a discount and is allowed: putting a list
 * together at ten under is as ordinary as putting one together at ten
 * over. It cannot take a price below zero.
 */
export function withMargin(minor: number, percent: number): number {
  if (!Number.isFinite(percent) || percent === 0) return minor
  const adjusted = minor * (1 + percent / 100)
  return Math.max(0, Math.round(adjusted / 100) * 100)
}

/** One line as it will be printed. */
export interface ListingLine {
  stockNo: number
  /** "Rolex 126710GRNR", as the stock book says it. */
  description: string
  serial: string | null
  year: number | null
  condition: string | null
  boxPapers: string | null
  /** Minor units of the listing's currency, or null to print on application. */
  priceMinor: number | null
  /** The photograph to set beside it, where there is one. */
  imageId: string | null
}

export interface ListingDocument {
  /** What the list is called on the page, e.g. "December availability". */
  title: string
  /** Who it was put together for. Blank where it is a general list. */
  preparedFor: string | null
  basis: ListingBasis
  currency: CurrencyCode
  lines: ListingLine[]
  /** Set where the sender wants the sum printed. */
  showTotal: boolean
}

/**
 * The sum of the lines that carry a price.
 *
 * Lines quoted on application are left out rather than counted as zero: a
 * total that silently excludes three watches is a total somebody will
 * quote back.
 */
export function listingTotal(lines: readonly ListingLine[]): number {
  return lines.reduce((sum, line) => sum + (line.priceMinor ?? 0), 0)
}

/** How many lines carry no price, so the screen can say so before sending. */
export function unpricedCount(lines: readonly ListingLine[]): number {
  return lines.filter((line) => line.priceMinor === null).length
}
