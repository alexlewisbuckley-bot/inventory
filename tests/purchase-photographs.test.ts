import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { kindsFor } from '@/lib/purchase-reading'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')
const intake = read('src/components/inventory/PurchaseIntake.tsx')
const form = read('src/components/inventory/PurchaseForm.tsx')

describe('adding a second photograph', () => {
  it('keeps the first one instead of starting over', () => {
    /*
     * The documents do not arrive at once: the ID while the seller is
     * holding it, then the watch turned over for the serial, then the
     * card found in the box. Until now the only thing on offer after a
     * reading was "Start again", so a second photograph meant losing the
     * first. Alex: "Should be able to add a second image after the first
     * one."
     */
    expect(intake).toContain('const read = useCallback(async (files: File[], adding = false)')
    expect(intake).toContain('const next = adding ? [...heldRef.current, ...fresh] : fresh')
    expect(intake).toContain('Add another photograph')
  })

  it('merges what the second reading found, without repeating a field', () => {
    // Two photographs of the same card should not produce the ID number
    // twice, and the newer reading is the better one.
    expect(intake).toContain('const names = new Set(fresh.map((entry) => entry.field))')
    expect(intake).toContain('[...current.filter((entry) => !names.has(entry.field)), ...fresh]')
  })

  it('does not throw the panel away while the second one reads', () => {
    /*
     * It used to put "Drop the ID, the watch and its card" back on
     * screen, so for ten seconds the page looked as though it had
     * forgotten the first photograph and was asking for everything.
     */
    expect(intake).toContain("{phase === 'idle' || (phase === 'reading' && held.length === 0) ? (")
  })

  it('tells the parent outside the state updater', () => {
    /*
     * Setting state on another component from inside an updater is what
     * React warns about, and it runs twice in development — which is how
     * a list of photographs quietly doubles.
     */
    expect(intake).not.toMatch(/setHeld\(\([^)]*\) => \{[\s\S]{0,200}onFiles\(/)
    expect(intake).toContain('heldRef.current = next')
  })
})

describe('which photograph is the identity document', () => {
  it('falls back to a trade shot when the reading says nothing', () => {
    // Still why the label has to be correctable — the fallback buries an
    // ID just the same. What changed is where it buries it: the trade
    // drawer rather than the one the website publishes from, so a
    // mislabelled identity document is a filing error and not a leak.
    expect(kindsFor(1, [])).toEqual(['TRADE'])
    expect(kindsFor(2, ['DOCUMENT'])).toEqual(['DOCUMENT', 'TRADE'])
    expect(kindsFor(1, ['NONSENSE'])).toEqual(['TRADE'])
  })

  it('lets the person say what each photograph is', () => {
    /*
     * The reading guesses, and when it cannot read at all — no key, a
     * dark photograph, a refusal — every picture becomes "Watch". An
     * identity document labelled Watch is filed against the watch and
     * never reaches the seller's record, so the invoice goes out without
     * it and nothing on screen said a word.
     */
    expect(intake).toContain('const retag = (index: number, kind: HeldFile[\'kind\']) => {')
    expect(intake).toContain('onChange={(event) => retag(index, event.target.value as HeldFile[\'kind\'])}')
  })

  it('never loses the identity document in silence', () => {
    /*
     * Alex photographed an ID, the purchase saved, and the invoice went
     * out saying "Not on file" with nothing having mentioned it. A
     * self-billing invoice exists to show who the watch was bought from.
     *
     * Not a refusal — the money moved and the purchase is real — but it
     * must be said.
     */
    expect(form).toContain('} else if (selfBilled && !company) {')
    expect(form).toContain("'The purchase is saved, but there is no ID on file'")
  })
})

describe('the supplier row behind a private seller', () => {
  it('adopts a row of the same name rather than failing the purchase', () => {
    /*
     * Supplier names are unique, so inserting blindly turns an ordinary
     * purchase into a database constraint error on the screen — which
     * happens when somebody was entered as a supplier by hand before
     * this existed, or when a customer record was removed and the
     * supplier row behind it stayed.
     */
    const service = read('src/server/services/trade-source.ts')
    const fn = service.slice(service.indexOf('export async function privateSellerFor'))
    expect(fn).toContain('const [sameName] = await db.select({ id: suppliers.id }).from(suppliers)')
    expect(fn.indexOf('if (sameName)')).toBeLessThan(fn.indexOf('await db.insert(suppliers)'))
  })
})

describe('what a reading actually fills in', () => {
  const form = read('src/components/inventory/PurchaseForm.tsx')
  const absorb = form.slice(form.indexOf('function absorb'), form.indexOf('const company ='))

  it('puts the watch on the line the form renders', () => {
    /*
     * It wrote `model`, `serial` and `year` into the record the seller's
     * fields live in, and nothing renders them there — the watch fields
     * moved onto the line rows when a purchase learned to carry several
     * watches, and this was left pointing at where they used to be.
     *
     * So a photograph of the watch read the reference, the serial and
     * the year, said all three in the panel, and filled in nothing. Two
     * and a half thousand tests passed either way, because every one of
     * them asked what the reading returned rather than where it landed.
     */
    expect(absorb).toContain('setRow(0, line)')
    for (const field of ['model', 'serial', 'year', 'brand']) {
      expect(absorb).toContain(`onLine('${field}'`)
    }
  })

  it('keeps the seller on the record the seller fields read', () => {
    // The other half of the same question: these are rendered from the
    // flat record and must stay there.
    for (const field of ['firstName', 'lastName', 'idIssuer', 'idExpiresOn']) {
      expect(absorb).toContain(`fill('${field}'`)
    }
  })

  it('fills only what the line has not got', () => {
    /*
     * A field somebody typed and watched get overwritten a second later
     * by a machine is the behaviour that makes people stop trusting the
     * feature — and a second photograph can now be read minutes after
     * the first, with the reference corrected by hand in between.
     */
    expect(absorb).toContain("if (String(rows[0]?.[field] ?? '').trim() !== '') return")
  })

  it('leaves a maker the book has never held for a person to add', () => {
    // The picker offers the book's brands and nothing else, so a brand
    // it does not keep would be a value that is not among the options.
    expect(absorb).toContain("if (watch.brandId && watch.brand) onLine('brand', watch.brand)")
  })
})
