import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  changedSince, invoiceKey, snapshotOf, standingOf, type XeroSnapshot,
} from '@/lib/xero-snapshot'

/**
 * Hiding what is settled, safely.
 *
 * Alex: "it shows every single reconciliation every single time rather than
 * hiding ones that have already been reconciled."
 *
 * The reason it showed everything is structural: every table hangs off the
 * import, so there was nowhere to record that an invoice had been dealt
 * with. Giving it somewhere is only half the job — hiding settled work is
 * safe only while the system can tell when settled work has stopped being
 * settled.
 */
const march: XeroSnapshot = {
  invoiceNo: 'INV-77',
  contactName: 'Sweepings Hands',
  invoiceDate: '2026-03-04',
  currency: 'AED',
  total: 18_362_100,
  status: 'AUTHORISED',
}

describe('an invoice as its own identity', () => {
  it('is the same invoice however the separator was typed', () => {
    // Dealers type it differently on different days and the export carries
    // whatever was typed.
    expect(invoiceKey('INV-77')).toBe('INV77')
    expect(invoiceKey('inv 77')).toBe('INV77')
    expect(invoiceKey('  Inv/77 ')).toBe('INV77')
    // And two genuinely different numbers stay different.
    expect(invoiceKey('INV-77')).not.toBe(invoiceKey('INV-78'))
  })

  it('takes the date as a day, not an instant', () => {
    /*
     * A timestamp would reopen every invoice in the book the first time a
     * clock or a timezone moved under it.
     */
    const snap = snapshotOf({ ...march, invoiceDate: new Date('2026-03-04T22:00:00Z') })
    expect(snap.invoiceDate).toBe('2026-03-04')
  })

  it('survives a date that is not one', () => {
    expect(snapshotOf({ ...march, invoiceDate: new Date('nonsense') }).invoiceDate).toBeNull()
  })
})

describe('whether a settled invoice is still settled', () => {
  it('says nothing changed when nothing changed', () => {
    expect(changedSince(march, { ...march })).toEqual([])
    expect(standingOf(new Date(), [])).toBe('settled')
  })

  it('names what moved rather than only that something did', () => {
    /*
     * The question on the next import is not "did this change" but "what
     * changed" — which is why the settle stores the figures rather than a
     * hash of them.
     */
    const changes = changedSince(march, { ...march, total: 18_000_000, status: 'VOIDED' })
    expect(changes.map((c) => c.field)).toEqual(['total', 'status'])
    expect(changes[0]).toMatchObject({ label: 'Total', from: 18_362_100, to: 18_000_000 })
    expect(standingOf(new Date(), changes)).toBe('reopened')
  })

  it('is open when it was never settled, whatever Xero says now', () => {
    expect(changedSince(null, march)).toEqual([])
    expect(standingOf(null, [])).toBe('open')
  })

  it('ignores a field the stored snapshot never had', () => {
    /*
     * A snapshot written before a field existed reads back as undefined.
     * Compared with equality on the whole object that is a difference in
     * every such invoice at once, which would reopen the entire book on the
     * day a seventh field is added.
     */
    const old = { ...march } as Partial<XeroSnapshot>
    delete old.status
    expect(changedSince(old as XeroSnapshot, march)).toEqual([])
  })

  it('does not reopen for anything this system owns', () => {
    // Stock, cost, who sold it, notes. Only the six Xero owns are in here.
    expect(Object.keys(march).sort()).toEqual(
      ['contactName', 'currency', 'invoiceDate', 'invoiceNo', 'status', 'total'],
    )
  })
})

/**
 * What the import settles, and what it leaves alone.
 *
 * The rule lives inside `applyImport`'s transaction, where it can see both
 * what was approved and what the review found. These guard its shape,
 * because the behaviour either side of it is the difference between a
 * worklist that shrinks and one that does not.
 */
describe('settling on apply', () => {
  const service = readFileSync('src/server/services/xero-service.ts', 'utf8')
  const applied = service.slice(service.indexOf('export async function applyImport'))

  it('settles an invoice with nothing left to write', () => {
    // Either its differences were just applied, or there were none.
    expect(applied).toMatch(/if \(!outstanding\) await settleInvoice\(invoice\.id, 'APPLIED', actor\)/)
  })

  it('settles one that is none of ours, since that is a decision too', () => {
    expect(applied).toMatch(/if \(invoice\.bucket === 'NOT_A_SALE'\)[\s\S]{0,80}'NOT_A_SALE'/)
  })

  it('leaves an unmatched invoice open however often it is exported', () => {
    // An invoice matched to nothing is an open question, not a quiet one.
    expect(applied).toMatch(/if \(invoice\.sales\.length === 0\) continue/)
  })

  it('leaves a declined difference open', () => {
    /*
     * Declining is a decision not yet made rather than a decision to leave
     * it. Settling those takes a deliberate act with a reason.
     */
    expect(applied).toMatch(/const outstanding = invoice\.sales\.some\(\(line\) => \{/)
    expect(applied).toMatch(/return line\.changes\.some\(\(change\) => !wanted\.includes\(change\.field\)\)/)
  })

  it('records the sighting without calling it a decision', () => {
    // Arriving in an export is the raw material for a decision, not one.
    // Bounded to the function: unbounded, the slice ran to the end of the
    // file and swept in `settleInvoice`, which is the thing it is meant to
    // be distinguished from.
    const sighting = service.slice(
      service.indexOf('async function noteSighting'),
      service.indexOf('export type SettleReason'),
    )
    expect(sighting).not.toMatch(/settledAt/)
    expect(sighting).toMatch(/lastSeenImportId/)
  })
})
