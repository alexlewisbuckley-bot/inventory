import { describe, expect, it } from 'vitest'
import { tidyProposals, vocabularyKey, type TidyRow } from '@/lib/vocabulary-tidy'

const row = (over: Partial<TidyRow> & Pick<TidyRow, 'id' | 'stockNo'>): TidyRow => ({
  dial: null, dialStyle: null, caseMaterial: null, bracelet: null, ...over,
})

describe('the key two spellings of one value share', () => {
  it('ignores case, spacing and punctuation', () => {
    expect(vocabularyKey('Oyster')).toBe(vocabularyKey('oyster'))
    expect(vocabularyKey('Mother of pearl')).toBe(vocabularyKey('Mother-of-Pearl'))
    expect(vocabularyKey(' Steel ')).toBe(vocabularyKey('Steel'))
  })

  it('treats "and" and "&" as the same word, because they are', () => {
    expect(vocabularyKey('Steel and Yellow gold')).toBe(vocabularyKey('Steel & Yellow gold'))
  })

  it('does not decide that a missing word was meant', () => {
    /*
     * The line this feature lives or dies on. "Steel and gold" is not a
     * misspelling of "Steel & Yellow gold" — it might be rose. Collapsing
     * them would be the invention this system refuses everywhere else, and
     * it would be silent.
     */
    expect(vocabularyKey('Steel and gold')).not.toBe(vocabularyKey('Steel & Yellow gold'))
    expect(vocabularyKey('Blue')).not.toBe(vocabularyKey('Light blue'))
  })
})

describe('settling on one spelling', () => {
  it('adopts the shop’s spelling where it has an entry', () => {
    const rows = [row({ id: 'a', stockNo: 1, bracelet: 'oyster' })]
    const out = tidyProposals(rows, { bracelet: ['Oyster', 'Jubilee'] })
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ field: 'bracelet', was: 'oyster', value: 'Oyster', kind: 'spelling' })
    expect(out[0].evidence).toContain('The shop files this')
  })

  it('falls back to how the rest of the book writes it', () => {
    // No vocabulary read — the shop is unreachable or not configured — and
    // five records against one is still evidence about this business.
    const rows = [
      row({ id: 'a', stockNo: 1, caseMaterial: 'Steel & Yellow gold' }),
      row({ id: 'b', stockNo: 2, caseMaterial: 'Steel & Yellow gold' }),
      row({ id: 'c', stockNo: 3, caseMaterial: 'steel and yellow gold' }),
    ]
    const out = tidyProposals(rows, {})
    expect(out.map((t) => [t.stockNo, t.value])).toEqual([[3, 'Steel & Yellow gold']])
  })

  it('leaves a tie alone rather than breaking it', () => {
    /*
     * One each is not a majority, and a proposal that flips direction the
     * moment somebody buys another watch is worse than no proposal: it
     * teaches people that accepting these does not settle anything.
     */
    const rows = [
      row({ id: 'a', stockNo: 1, dial: 'Mother of pearl' }),
      row({ id: 'b', stockNo: 2, dial: 'Mother of Pearl' }),
    ]
    expect(tidyProposals(rows, {})).toEqual([])
  })

  it('does not call a watch wrong for being the only one of its kind', () => {
    // A single record spelling something its own way is not disagreeing
    // with anybody. There is nothing to align it to.
    const rows = [row({ id: 'a', stockNo: 1, dial: 'Meteorite' })]
    expect(tidyProposals(rows, {})).toEqual([])
  })

  it('says nothing about a watch that already agrees', () => {
    const rows = [
      row({ id: 'a', stockNo: 1, bracelet: 'Oyster' }),
      row({ id: 'b', stockNo: 2, bracelet: 'Oyster' }),
    ]
    expect(tidyProposals(rows, { bracelet: ['Oyster'] })).toEqual([])
  })
})

describe('a value the shop has no entry for', () => {
  it('is reported as a question, not corrected into a guess', () => {
    /*
     * The real row out of the book: five watches in "Steel & Yellow gold"
     * and one in "Steel and gold". The sixth is not spelled wrong, it is
     * under-specified, and the honest output is to say so and let a dealer
     * choose.
     */
    const rows = [row({ id: 'a', stockNo: 1, caseMaterial: 'Steel and gold' })]
    const out = tidyProposals(rows, { material: ['Steel', 'Steel & Yellow gold', 'White gold'] })
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ kind: 'unlisted', was: 'Steel and gold', value: null })
    expect(out[0].evidence).toContain('the website will file this watch under none')
  })

  it('is not reported at all when the shop could not be read', () => {
    /*
     * An unreachable shop is not evidence that a value is wrong, and a
     * worklist that fills with every watch in the book whenever Shopify is
     * down is a worklist people stop opening.
     */
    const rows = [row({ id: 'a', stockNo: 1, caseMaterial: 'Steel and gold' })]
    expect(tidyProposals(rows, {})).toEqual([])
  })
})

describe('what it refuses to touch', () => {
  it('never coarsens a shade the way the storefront filter does', () => {
    /*
     * The trap this whole module is written around. `ALIASES` maps "Olive
     * green" to "Green" so a browser clicking Green finds the watch, and
     * shopify-metafields is explicit that the shade stays on the record:
     * "only the thing the storefront files it under is coarsened".
     *
     * Running that table back over the book would quietly delete the
     * olive, the D-Blue and the mother-of-pearl — the detail a dealer
     * sells on — in the name of tidiness. The filter is already tidy. It
     * is tidied on the way out.
     */
    const rows = [
      row({ id: 'a', stockNo: 1, dial: 'Olive green' }),
      row({ id: 'b', stockNo: 2, dial: 'D-Blue' }),
      row({ id: 'c', stockNo: 3, dial: 'Pink mother-of-pearl' }),
    ]
    const out = tidyProposals(rows, { dial: ['Green', 'Blue', 'Mother of Pearl'] })
    // Reported as unlisted, so somebody can look — never rewritten.
    expect(out.every((t) => t.kind === 'unlisted' && t.value === null)).toBe(true)
    expect(out.map((t) => t.was)).toEqual(['Olive green', 'D-Blue', 'Pink mother-of-pearl'])
  })

  it('leaves a description on the record', () => {
    // "Black with grey subdials" is what the watch is. The push trims it to
    // Black for the shop's filter; the book keeps the whole of it.
    const rows = [row({ id: 'a', stockNo: 1, dial: 'Black with grey subdials' })]
    const out = tidyProposals(rows, { dial: ['Black'] })
    expect(out.every((t) => t.value === null)).toBe(true)
  })

  it('says nothing about a blank', () => {
    // Blanks are the gap scanner's business, and a field nobody has filled
    // in is not disagreeing with anybody about how to spell it.
    const rows = [row({ id: 'a', stockNo: 1, dial: '   ', bracelet: null })]
    expect(tidyProposals(rows, { dial: ['Black'], bracelet: ['Oyster'] })).toEqual([])
  })
})
