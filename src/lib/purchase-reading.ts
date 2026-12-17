import { ID_DOCUMENT_KINDS, type IdDocumentKind, type ImageKind } from './enums'
import { formatEmiratesId, isValidEmiratesId } from './emirates-id'
import { filedKind } from '@/lib/photo-match'

/**
 * What the photographs said, and what the form should do about it.
 *
 * Pure, and separated from the call that fetches it, because this is
 * where the guarantees live. A vision model under pressure to be helpful
 * will return a plausible identity number for a card it could not read;
 * everything that stops that reaching a record happens here, against
 * values a test can hand over directly.
 */

export interface SellerReading {
  firstName: string | null
  lastName: string | null
  /** As printed. Formatted, never corrected. */
  idNumber: string | null
  nationality: string | null
  /** ISO, or null where the document showed none this could parse. */
  expiresOn: string | null
  documentKind: IdDocumentKind | null
  /**
   * Whether the number it read is a well-formed Emirates ID.
   *
   * Carried rather than acted on. A number that fails its own check digit
   * is still offered — the dealer is holding the card and can see which
   * of them is wrong — but it is offered with a warning rather than
   * quietly filled in as though it were read cleanly.
   */
  idNumberSuspect: boolean
}

const text = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * A date the document showed, or nothing.
 *
 * Only an unambiguous ISO date is taken. "10/04/2028" is the tenth of
 * April in Dubai and the fourth of October in New York, and an expiry
 * silently six months out is worse than an empty box somebody fills in
 * from the card in their hand.
 */
function isoDate(value: unknown): string | null {
  const raw = text(value)
  if (!raw) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null
  const parsed = new Date(`${raw}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return null
  // Round-tripped, so "2026-02-31" is rejected rather than rolled forward
  // into March by Date's own arithmetic.
  if (parsed.toISOString().slice(0, 10) !== raw) return null

  /*
   * And a date that could be an expiry rather than a misreading.
   *
   * Found by a mutation test, which showed the format check above catches
   * nothing the round-trip does not — every non-ISO string is already
   * rejected by one or the other. What neither caught was "0000-01-01",
   * which passes both and is plainly a misread rather than a date. An
   * identity document expires within a human lifetime of now; anything
   * outside that is the reader mangling the digits, and an empty box is
   * the better answer.
   */
  const year = parsed.getUTCFullYear()
  const now = new Date().getUTCFullYear()
  return year >= now - 30 && year <= now + 30 ? raw : null
}

function documentKind(value: unknown): IdDocumentKind | null {
  const raw = text(value)?.toUpperCase()
  if (!raw) return null
  return (ID_DOCUMENT_KINDS as readonly string[]).includes(raw) ? (raw as IdDocumentKind) : null
}

/**
 * The tool's arguments, turned into a seller.
 *
 * The number is formatted but never repaired. Grouping fifteen digits as
 * the card groups them is presentation; changing one of them would be the
 * software deciding it knows better than the document, which is the one
 * thing it must not do with an identity number.
 */
export function coerceSeller(input: unknown): SellerReading {
  if (!input || typeof input !== 'object') {
    return {
      firstName: null, lastName: null, idNumber: null, nationality: null,
      expiresOn: null, documentKind: null, idNumberSuspect: false,
    }
  }
  const raw = input as Record<string, unknown>
  const kind = documentKind(raw.documentKind)
  const number = text(raw.idNumber)

  /*
   * Treated as an Emirates ID when it is called one OR when it looks like
   * one. A reader that gets the kind wrong but the digits right should
   * still have its digits grouped and checked — the number is the part
   * that matters, and fifteen digits beginning 784 are not ambiguous.
   */
  const emirates = kind === 'EMIRATES_ID' || (number !== null && /^\s*784\d/.test(number))

  return {
    firstName: text(raw.firstName),
    lastName: text(raw.lastName),
    idNumber: number && emirates ? formatEmiratesId(number) : number,
    nationality: text(raw.nationality),
    expiresOn: isoDate(raw.expiresOn),
    documentKind: kind ?? (emirates ? 'EMIRATES_ID' : null),
    idNumberSuspect: Boolean(number) && emirates && !isValidEmiratesId(number!),
  }
}

/**
 * Which of the dropped files is which, by position.
 *
 * The reading returns one kind per image in the order they were sent, so
 * this only has to keep the two lists in step and have an answer when it
 * cannot. An image the reader said nothing about is a picture of the
 * watch, because that is what most photographs of a watch purchase are
 * and because WATCH is the one kind that is never wrong in a damaging
 * way: a card filed as a watch photograph is untidy, while an identity
 * document filed as one would put somebody's passport in the gallery
 * that feeds the public catalogue.
 */
export function kindsFor(count: number, said: readonly string[] | undefined): ImageKind[] {
  const valid: readonly string[] = ['WATCH', 'TRADE', 'CARD', 'DOCUMENT']
  return Array.from({ length: count }, (_, index) => {
    const kind = said?.[index]
    // Through the filing rule, so a photograph of the watch lands among
    // the trade shots rather than in the section the website leads with.
    return filedKind((valid.includes(kind as string) ? kind : 'WATCH') as ImageKind)
  })
}

/** One line per thing the photographs settled, for the panel above the form. */
export interface Found { field: string; value: string; suspect?: boolean }

/**
 * What to tell somebody the photographs gave them.
 *
 * Listed rather than summarised in a sentence, because the point is for a
 * dealer to glance down it against the documents on the counter. Only
 * what was actually found: a list padded with "Dial: not found" is a list
 * nobody reads to the bottom of.
 */
export function foundIn(
  watch: { brand: string | null; model: string | null; serial: string | null; year: number | null },
  seller: SellerReading,
): Found[] {
  const found: Found[] = []
  const add = (field: string, value: string | number | null, suspect?: boolean) => {
    if (value === null || value === '') return
    found.push({ field, value: String(value), ...(suspect ? { suspect: true } : {}) })
  }

  const name = [seller.firstName, seller.lastName].filter(Boolean).join(' ')
  add('Seller', name || null)
  add('ID number', seller.idNumber, seller.idNumberSuspect)
  add('Nationality', seller.nationality)
  add('ID expires', seller.expiresOn)
  add('Brand', watch.brand)
  add('Reference', watch.model)
  add('Serial', watch.serial)
  add('Year', watch.year)
  return found
}
