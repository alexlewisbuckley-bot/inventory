import { describe, expect, it } from 'vitest'
import {
  EMIRATES, HOME_COUNTRY, HOME_EMIRATE,
  birthYearFrom, emiratesIdProblem, formatEmiratesId, idDigits, isValidEmiratesId,
} from '@/lib/emirates-id'

/*
 * Every number here is invented.
 *
 * The algorithm was checked once against a real Emirates ID, privately,
 * and that number is recorded nowhere — not in this file, not in a
 * comment, not in the history. These are made-up years and sequences with
 * their check digits computed, which exercise the same arithmetic without
 * any of them belonging to a person.
 */
const VALID = '784199012345007'
const ALSO_VALID = '784200198765008'

describe('a number that can be an Emirates ID', () => {
  it('takes fifteen digits beginning 784 that pass their check digit', () => {
    expect(isValidEmiratesId(VALID)).toBe(true)
    expect(isValidEmiratesId(ALSO_VALID)).toBe(true)
    // However it was typed or pasted.
    expect(isValidEmiratesId('784-1990-1234500-7')).toBe(true)
    expect(isValidEmiratesId(' 784 1990 1234500 7 ')).toBe(true)
  })

  it('refuses a number from somewhere else', () => {
    // Every Emirates ID starts with the UAE's country code.
    expect(isValidEmiratesId('123199012345007')).toBe(false)
  })

  it('refuses the wrong length', () => {
    expect(isValidEmiratesId('78419901234500')).toBe(false)
    expect(isValidEmiratesId('7841990123450077')).toBe(false)
    expect(isValidEmiratesId('')).toBe(false)
  })

  it('catches two digits swapped, which is the whole point of the check digit', () => {
    /*
     * The commonest way a number gets copied wrong off a card, and the
     * only class of error a length test cannot see. Swapping the 2 and
     * the 3 leaves fifteen digits starting 784 that are still wrong.
     */
    expect(isValidEmiratesId('784199013245007')).toBe(false)
    // And a single digit mistyped.
    expect(isValidEmiratesId('784199012345008')).toBe(false)
  })
})

describe('saying what is wrong with it', () => {
  it('says nothing about an empty box', () => {
    /*
     * Whether identification is required is the form's question. This one
     * only answers whether what is written down can be an Emirates ID,
     * and an empty field is not a wrong answer — it is no answer.
     */
    expect(emiratesIdProblem('')).toBeNull()
    expect(emiratesIdProblem('   ')).toBeNull()
  })

  it('says nothing about a good one', () => {
    expect(emiratesIdProblem(VALID)).toBeNull()
    expect(emiratesIdProblem('784-1990-1234500-7')).toBeNull()
  })

  it('names the prefix when it is the prefix', () => {
    expect(emiratesIdProblem('123199012345007')).toContain('784')
  })

  it('counts the digits when there are the wrong number of them', () => {
    expect(emiratesIdProblem('78419901234')).toContain('11 digits')
    expect(emiratesIdProblem('7841990123450077')).toContain('16 digits')
  })

  it('tells somebody holding the card to read it again, not to "enter a valid ID"', () => {
    /*
     * The sentence that earns its place. Fifteen digits that fail their
     * own check digit almost always mean two were swapped on the way
     * across — so the useful instruction names that, and sends them back
     * to the document rather than leaving them staring at a red box.
     */
    const said = emiratesIdProblem('784199013245007')
    expect(said).toContain('swapped')
    expect(said).toContain('card')
  })
})

describe('printing it the way the card prints it', () => {
  it('groups it 3-4-7-1', () => {
    expect(formatEmiratesId(VALID)).toBe('784-1990-1234500-7')
  })

  it('formats what has been typed so far, because it runs while somebody types', () => {
    expect(formatEmiratesId('784')).toBe('784')
    expect(formatEmiratesId('7841990')).toBe('784-1990')
    expect(formatEmiratesId('78419901234')).toBe('784-1990-1234')
    expect(formatEmiratesId('')).toBe('')
  })

  it('does not run past fifteen digits', () => {
    // Otherwise a pasted number with something after it grows a fifth group.
    expect(formatEmiratesId('784199012345007999')).toBe('784-1990-1234500-7')
  })

  it('ignores whatever punctuation somebody pasted', () => {
    expect(idDigits('784-1990-1234500-7')).toBe(VALID)
    expect(formatEmiratesId('784/1990/1234500/7')).toBe('784-1990-1234500-7')
  })
})

describe('the year the number carries', () => {
  it('reads it out of the second group', () => {
    expect(birthYearFrom(VALID)).toBe(1990)
    expect(birthYearFrom(ALSO_VALID)).toBe(2001)
  })

  it('declines to guess from an incomplete number', () => {
    expect(birthYearFrom('78419901234')).toBeNull()
  })

  it('declines a year that cannot be a birth year', () => {
    // Offered as a cross-check against the date on the card, never as a
    // source of truth — so an implausible one is no answer rather than a
    // wrong one.
    expect(birthYearFrom('784300012345009')).toBeNull()
  })
})

describe('what the form already knows', () => {
  it('opens on where the business is', () => {
    expect(HOME_COUNTRY).toBe('United Arab Emirates')
    expect(HOME_EMIRATE).toBe('Dubai')
    expect(EMIRATES).toContain(HOME_EMIRATE)
  })

  it('offers all seven, so nobody types "DXB"', () => {
    /*
     * Free text gave "dubai", "DXB" and "Dubai, UAE" for one place, which
     * is three rows in any report that groups by it — the same splitting
     * the vocabulary work exists to prevent.
     */
    expect(EMIRATES).toHaveLength(7)
    expect(EMIRATES).toContain('Abu Dhabi')
    expect(EMIRATES).toContain('Ras Al Khaimah')
  })
})
