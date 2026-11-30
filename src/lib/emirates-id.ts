/**
 * The number on an Emirates ID, and whether it can be one.
 *
 * Alex: "most customers will be UAE residents and Emirates ID will be the
 * main information". So this is the spine of a seller's record rather than
 * one optional field among twenty, and it is worth the system knowing what
 * a real one looks like.
 *
 * Fifteen digits, always beginning 784 — the UAE's ISO 3166 numeric code —
 * then the year of birth, a seven-digit sequence, and a check digit. The
 * check digit is an ordinary Luhn over the preceding fourteen, which is
 * what makes this more than a length test: a transposed pair of digits,
 * far and away the commonest way a number gets copied wrong off a card,
 * fails it.
 *
 * It cannot tell you the number belongs to the person in front of you.
 * Nothing here can. It tells you the number was typed correctly, which is
 * the difference between a record that can be checked later and one that
 * quietly cannot.
 */

/** Every Emirates ID starts with the UAE's country code. */
const COUNTRY_PREFIX = '784'
const LENGTH = 15

/** The seven, in the order the country lists them. */
export const EMIRATES = [
  'Abu Dhabi', 'Dubai', 'Sharjah', 'Ajman', 'Umm Al Quwain', 'Ras Al Khaimah', 'Fujairah',
] as const
export type Emirate = (typeof EMIRATES)[number]

/** Where the business is, so the form opens on the answer it nearly always wants. */
export const HOME_COUNTRY = 'United Arab Emirates'
export const HOME_EMIRATE: Emirate = 'Dubai'

/** Just the digits. Dealers type the dashes, or paste them, or neither. */
export function idDigits(value: string): string {
  return value.replace(/\D/g, '')
}

/**
 * Luhn, over the whole fifteen.
 *
 * Doubling every second digit from the right and casting out nines is the
 * same check a bank card uses. Written out rather than pulled from a
 * package because it is six lines and this is the only place it is needed.
 */
function luhnPasses(digits: string): boolean {
  let total = 0
  for (let i = 0; i < digits.length; i += 1) {
    // From the right: every second digit is doubled.
    const fromRight = digits.length - 1 - i
    let digit = Number(digits[i])
    if (fromRight % 2 === 1) {
      digit *= 2
      if (digit > 9) digit -= 9
    }
    total += digit
  }
  return total % 10 === 0
}

/**
 * "784-1988-1870709-7", the way it is printed on the card.
 *
 * Grouped as it is grouped on the document, so somebody checking the
 * screen against the card in their hand is comparing like with like
 * rather than counting along a run of fifteen digits.
 *
 * Formats whatever it is given, including a partial number, because this
 * runs while somebody is still typing.
 */
export function formatEmiratesId(value: string): string {
  /*
   * No cap needed before the slicing, though an early draft had one.
   *
   * The four groups below read indices 0 to 15 and nothing past them, so
   * trimming first cannot change the answer — a mutation test caught the
   * line doing no work. The last group is written `slice(14, 15)` rather
   * than `slice(14)` precisely so that stays true of a pasted number with
   * something after it.
   */
  const digits = idDigits(value)
  const parts = [
    digits.slice(0, 3),
    digits.slice(3, 7),
    digits.slice(7, 14),
    digits.slice(14, 15),
  ].filter((part) => part.length > 0)
  return parts.join('-')
}

export function isValidEmiratesId(value: string): boolean {
  const digits = idDigits(value)
  return digits.length === LENGTH
    && digits.startsWith(COUNTRY_PREFIX)
    && luhnPasses(digits)
}

/**
 * What is wrong with it, in a sentence, or null when nothing is.
 *
 * Three different problems, said three different ways, because "invalid"
 * on a form tells somebody holding the card nothing about which of the
 * fifteen digits to look at again.
 *
 * An empty field is not a problem here. Whether identification is
 * required is the form's question; this one only ever answers whether
 * what is written down can be an Emirates ID.
 */
export function emiratesIdProblem(value: string): string | null {
  const digits = idDigits(value)
  if (digits.length === 0) return null

  if (!digits.startsWith(COUNTRY_PREFIX)) {
    return 'An Emirates ID starts 784. Check the first digits, or change the kind of ID above.'
  }
  if (digits.length !== LENGTH) {
    return digits.length < LENGTH
      ? `That is ${digits.length} digits. An Emirates ID has ${LENGTH}.`
      : `That is ${digits.length} digits. An Emirates ID has ${LENGTH}.`
  }
  if (!luhnPasses(digits)) {
    /*
     * The one worth phrasing carefully. The number is the right shape and
     * still fails its own check digit, which almost always means two
     * digits swapped on the way across from the card — so the useful
     * instruction is to read it again, not to "enter a valid ID".
     */
    return 'That is fifteen digits but it does not check out — two are probably swapped. Read it off the card again.'
  }
  return null
}

/**
 * The year of birth the number carries, where it is plausible.
 *
 * Digits four to seven. Offered as a cross-check against a date of birth
 * read off the card rather than as a source of truth: the field is known
 * to be the birth year by convention rather than by guarantee, and a
 * record that disagrees with itself is worth a human glance, not an
 * automatic correction.
 */
export function birthYearFrom(value: string): number | null {
  const digits = idDigits(value)
  if (digits.length !== LENGTH) return null
  const year = Number(digits.slice(3, 7))
  const now = new Date().getUTCFullYear()
  return year >= 1900 && year <= now ? year : null
}
