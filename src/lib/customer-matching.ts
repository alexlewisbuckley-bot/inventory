/**
 * When two names in the book are the same person, and when they are not.
 *
 * Kept away from the database on purpose. Deciding that "Trend Sourcing"
 * and "TREND SOURCING LLC" are one customer is a judgement, and a
 * judgement should be readable and testable on its own, without a
 * connection string and a fixture.
 *
 * The rule throughout is that linking two records wrongly is far worse
 * than leaving two records. A customer filed twice is untidy and can be
 * put right; two different people merged into one account have had their
 * purchase histories mixed, and nothing in the data says where to cut.
 * So the keys below are deliberately narrow: they catch the same thing
 * typed differently, not different things that look alike.
 */

/** Everything that is not a letter or a digit, which is never the identity. */
const NOISE = /[^a-z0-9]/g

/**
 * The legal dress on a company's name, which the same company wears
 * inconsistently. "Boneta Inc" and "Boneta" are the one account; nobody
 * types the suffix the same way twice and nobody means a different firm
 * by it.
 *
 * Note what is NOT here: a place. "Acme Dubai" and "Acme London" may well
 * be two businesses, and this cannot tell. Those stay apart.
 */
const LEGAL_FORMS = [
  'limited', 'ltd', 'llc', 'lc', 'inc', 'incorporated', 'corp', 'corporation',
  'plc', 'gmbh', 'sarl', 'bv', 'nv', 'pte', 'pty',
  // The free-zone forms a Dubai book is full of.
  'fzco', 'fze', 'fzc', 'fzllc', 'dmcc', 'difc', 'jlt',
  'co', 'company', 'trading', 'general', 'est', 'establishment',
]

export function emailKey(email: string | null | undefined): string {
  return (email ?? '').trim().toLowerCase()
}

/**
 * A phone number as the person owns it, not as it was typed.
 *
 * The same UAE mobile is written +971 50 123 4567, 00971501234567 and
 * 0501234567 by three different members of staff. The last nine digits
 * are the same in all three and are what the number actually is.
 *
 * Short strings return nothing. An extension, a half-typed number or a
 * "123" placeholder must never match anybody, and a four-digit suffix
 * would match plenty.
 */
export function phoneKey(phone: string | null | undefined): string {
  const digits = (phone ?? '').replace(/\D/g, '')
  if (digits.length < 7) return ''
  return digits.slice(-9)
}

export function companyKey(company: string | null | undefined): string {
  const words = (company ?? '')
    .toLowerCase()
    // "L.L.C." is one word wearing three full stops. Taken out before the
    // split, or the suffix below never recognises it.
    .replace(/\./g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  // Suffixes come off the end only. "Trading Post" is a name; a trailing
  // "trading" is a legal form.
  while (words.length > 1 && LEGAL_FORMS.includes(words[words.length - 1])) words.pop()
  return words.join('')
}

/** The digits of an identity document, however it was punctuated. */
export function idKey(idNumber: string | null | undefined): string {
  return (idNumber ?? '').replace(/\D/g, '')
}

/**
 * A person's name, flattened.
 *
 * The weakest key in the book, and the only one that can put the wrong
 * two people together, so it is never used on its own — see
 * `contradicts` below.
 */
export function personKey(
  first: string | null | undefined,
  last: string | null | undefined,
): string {
  return `${first ?? ''} ${last ?? ''}`.toLowerCase().replace(NOISE, '')
}

/**
 * A name typed into one box, split the way a dealer files it.
 *
 * The quick-sell screen asks for "customer", not for a first name and a
 * surname, and most of the book was written that way. One word goes in
 * the surname; the last word is the surname and everything before it is
 * the rest of the name, so "Mohammed bin Rashid" files under Rashid.
 */
export function splitName(full: string | null | undefined): { firstName: string; lastName: string } {
  const words = (full ?? '').trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return { firstName: '', lastName: '' }
  if (words.length === 1) return { firstName: '', lastName: words[0] }
  return { firstName: words.slice(0, -1).join(' '), lastName: words[words.length - 1] }
}

export interface Identity {
  email?: string | null
  phone?: string | null
  idNumber?: string | null
}

/**
 * Does something here say these two are definitely not the same person?
 *
 * Asked before a name is allowed to link anybody. Two records that both
 * carry an email address and carry different ones are two people, whatever
 * the name says — and a book of Dubai customers has more than one David.
 *
 * A blank on either side settles nothing and contradicts nothing: most of
 * the book has no email, and treating "unknown" as "different" would stop
 * the matching working at all.
 */
export function contradicts(a: Identity, b: Identity): boolean {
  const pairs: Array<[string, string]> = [
    [emailKey(a.email), emailKey(b.email)],
    [phoneKey(a.phone), phoneKey(b.phone)],
    [idKey(a.idNumber), idKey(b.idNumber)],
  ]
  return pairs.some(([left, right]) => Boolean(left) && Boolean(right) && left !== right)
}
