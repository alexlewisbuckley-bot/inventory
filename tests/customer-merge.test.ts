import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MOVES, fillable, fillableFrom } from '@/server/services/customer-merge'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

describe('moving a merged customer’s history', () => {
  it('knows about every table that points at a customer', () => {
    /*
     * The guard that matters most here, and the one a future change will
     * trip.
     *
     * A merge that skips a table leaves a customer who cannot be deleted
     * and a history split across a record that still exists and one that
     * no longer does — and nothing says so until somebody goes looking for
     * a sale that isn't there. So the count is pinned against the schema
     * itself: add a table that references a customer and this fails until
     * the merge is taught to move it.
     */
    const schema = read('src/server/db/schema.ts')
    /*
     * Counted as plain mentions of the column, not as a parsed
     * declaration. The declarations are written four different ways —
     * inline, across two lines, with and without the `AnyPgColumn`
     * annotation the circular ones need — and a regex that understands
     * all four is a regex that will quietly stop understanding the fifth.
     * In this file the primary key is only ever named to point at it.
     */
    const references = schema.match(/customers\.id/g) ?? []
    expect(references.length).toBeGreaterThan(0)
    expect(MOVES).toHaveLength(references.length)
  })

  it('names the tables that can collide rather than hoping they do not', () => {
    /*
     * A customer's brand interests are keyed on (customer, brand), so
     * moving "likes Rolex" onto somebody who already likes Rolex is a
     * primary key violation, not a merge. The only way to find this
     * without the flag is to merge two people who like the same brand.
     */
    const colliding = MOVES.filter((move) => move.collides).map((move) => move.table)
    expect(colliding).toEqual(['customer_brands'])
  })

  it('can say one of a thing as well as several', () => {
    /*
     * "1 deals" is the sort of thing that makes a screen look unfinished,
     * and this list is where the words come from.
     */
    for (const move of MOVES) {
      expect(move.one.length).toBeGreaterThan(0)
      expect(move.many.length).toBeGreaterThan(0)
    }
    expect(MOVES.find((m) => m.table === 'deals')?.one).toBe('deal')
    expect(MOVES.find((m) => m.table === 'activities')?.one).toBe('activity entry')
    const service = read('src/server/services/customer-merge.ts')
    expect(service).toContain('count === 1 ? move.one : move.many')
  })

  it('moves the money-bearing tables, which is the point of merging', () => {
    const tables = MOVES.map((move) => move.table)
    for (const table of ['sales', 'brokerages', 'buybacks', 'watch_purchases']) {
      expect(tables).toContain(table)
    }
  })
})

describe('what one record fills in on the other', () => {
  it('fills a blank', () => {
    // The whole reason there are two records: each knows something the
    // other does not.
    expect(fillable({ email: null }, { email: 'alex@example.com' }))
      .toEqual([{ field: 'email', value: 'alex@example.com' }])
  })

  it('never overwrites a value the survivor already holds', () => {
    /*
     * The line between a merge and a choice nobody was asked to make. If
     * both records carry a phone number, picking one of them silently is
     * deciding which is right.
     */
    expect(fillable({ phone: '+971501111111' }, { phone: '+971509999999' })).toEqual([])
  })

  it('treats whitespace as the blank it is', () => {
    // An empty string and a space are how a form records "not filled in".
    expect(fillable({ company: '   ' }, { company: 'Boneta' }))
      .toEqual([{ field: 'company', value: 'Boneta' }])
    expect(fillable({ company: null }, { company: '  ' })).toEqual([])
  })

  it('offers nothing when the other record is empty', () => {
    expect(fillable({ email: null, phone: null }, { email: null, phone: null })).toEqual([])
  })

  it('covers the fields a duplicate actually differs on', () => {
    const both = fillable(
      { email: null, phone: null, idNumber: null, addressLine1: null, notes: null },
      {
        email: 'a@b.com', phone: '+971501234567', idNumber: '784199012345671',
        addressLine1: '22 Example Villas', notes: 'Prefers WhatsApp',
      },
    )
    expect(both.map((f) => f.field))
      .toEqual(['email', 'phone', 'idNumber', 'addressLine1', 'notes'])
  })
})

describe('filling blanks from more than one record', () => {
  it('takes the first record that offers a value', () => {
    /*
     * Three records of one account, each knowing a different thing. The
     * order is the order they were picked, which is the only ordering the
     * person has expressed an opinion about.
     */
    expect(fillableFrom(
      { email: null, phone: null },
      [{ email: 'first@example.com', phone: null }, { email: 'second@example.com', phone: '+971501234567' }],
    )).toEqual([
      { field: 'email', value: 'first@example.com' },
      { field: 'phone', value: '+971501234567' },
    ])
  })

  it('does not let the second record overwrite what the first just filled', () => {
    /*
     * The bug this function exists to prevent. Applying `fillable` to each
     * record against the untouched survivor would offer the field twice,
     * and the last one written would win — so the value used would depend
     * on the order the patch object happened to be built in.
     */
    const fills = fillableFrom(
      { company: null },
      [{ company: 'Trend Sourcing' }, { company: 'Trendsourcing Dubai' }],
    )
    expect(fills).toEqual([{ field: 'company', value: 'Trend Sourcing' }])
  })

  it('still never overwrites what the survivor already holds', () => {
    expect(fillableFrom({ phone: '+971501111111' }, [{ phone: '+971509999999' }])).toEqual([])
  })
})

describe('the merge itself', () => {
  const service = read('src/server/services/customer-merge.ts')

  it('does the whole thing or none of it', () => {
    // A merge that stops halfway is worse than one that never ran.
    expect(service).toContain('await withTransaction(async () => {')
  })

  it('keeps the record that loses, rather than destroying it', () => {
    /*
     * Its reference may be written on an invoice somebody is holding. A
     * person reading that paper in two years has to be able to find out
     * where it went.
     */
    expect(service).toContain('deletedAt: new Date()')
    expect(service).toMatch(/notes: `Merged into \$\{keep\.reference\}/)
  })

  it('refuses the three ways a merge can be nonsense', () => {
    /*
     * The survivor in its own list of casualties, which would move every
     * row onto itself and then delete the record. An empty list, which is
     * a merge of one. And the same record twice, which would be merged
     * away and then looked for.
     *
     * Checked on both the preview and the merge, because the preview is
     * what the screen calls and a refusal that only the writer makes is a
     * refusal somebody meets at the worst moment.
     */
    const same = service.match(/loseIds\.includes\(keepId\)/g) ?? []
    expect(same).toHaveLength(2)
    const empty = service.match(/loseIds\.length === 0/g) ?? []
    expect(empty).toHaveLength(2)
    expect(service).toContain('new Set(loseIds).size !== loseIds.length')
  })

  it('keeps trade through a merge, from any of the records', () => {
    // If any record bought on trade terms then the person does, and a
    // merge is not the moment to take their terms away.
    expect(service).toMatch(
      /keep\.customerType !== 'TRADE' && loses\.some\(\(lose\) => lose\.customerType === 'TRADE'\)/,
    )
  })

  it('moves the colliding table one record at a time', () => {
    /*
     * The case that only appears with three. Two of the records folding
     * in can both like a brand the survivor does not — moving them in one
     * statement collides them with each other rather than with the
     * survivor, and the "not exists" check cannot see it coming.
     */
    const collide = service.slice(service.indexOf('if (move.collides)'))
    expect(collide.slice(0, 1400)).toContain('for (const loseId of loseIds)')
  })

  it('keeps every retired reference, not just the last one', () => {
    // Somebody holding an invoice that says C-0032 has to be able to find
    // out where C-0032 went.
    expect(service).toContain('loses\n      .map((lose) => `Merged in ${lose.reference}')
  })
})
