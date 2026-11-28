/**
 * What Xero said about an invoice, and whether it still says it.
 *
 * Alex: "it shows every single reconciliation every single time rather than
 * hiding ones that have already been reconciled."
 *
 * Hiding what is settled is only safe if the system can tell when a settled
 * invoice has stopped being settled. An invoice dealt with in March and
 * edited in April — voided, re-dated, paid, the amount corrected — must come
 * back, or the quiet list is quiet because it is wrong.
 *
 * So settling stores the figures as they stood, and the next sighting is
 * compared against them. A snapshot rather than a hash, because the question
 * is not "did this change" but "what changed": a total that moved from
 * 183,621 to 180,000 has to be able to say so on the page.
 *
 * Six fields, which are the six Xero owns. Everything else about a sale —
 * stock, cost, who sold it, notes — belongs to this system and cannot make
 * a Xero invoice unsettled.
 */

export interface XeroSnapshot {
  invoiceNo: string
  contactName: string
  /** ISO date only. A timestamp would reopen every invoice on a timezone. */
  invoiceDate: string | null
  currency: string
  /** Minor units, in the invoice's own currency. */
  total: number
  status: string
}

/** What a snapshot is taken of: any shape carrying the six fields. */
export interface SnapshotSource {
  invoiceNo: string
  contactName: string
  invoiceDate: Date | string | null
  currency: string
  total: number
  status: string
}

/**
 * The invoice number as an identity.
 *
 * INV-77, inv 77 and INV77 are one invoice and three strings. Dealers type
 * the separator differently on different days, and an export carries
 * whatever was typed, so the key ignores everything but the letters and
 * digits — the same rule `sameReference` uses for a watch.
 */
export function invoiceKey(invoiceNo: string): string {
  return invoiceNo.toUpperCase().replace(/[^A-Z0-9]+/g, '')
}

const isoDay = (value: Date | string | null): string | null => {
  if (value === null) return null
  if (typeof value === 'string') return value.slice(0, 10)
  return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10)
}

export function snapshotOf(invoice: SnapshotSource): XeroSnapshot {
  return {
    invoiceNo: invoice.invoiceNo.trim(),
    contactName: invoice.contactName.trim(),
    invoiceDate: isoDay(invoice.invoiceDate),
    currency: invoice.currency,
    total: invoice.total,
    status: invoice.status,
  }
}

/** The words a person reads, in the order the page shows them. */
export const SNAPSHOT_LABELS: Record<keyof XeroSnapshot, string> = {
  invoiceNo: 'Invoice number',
  contactName: 'Customer',
  invoiceDate: 'Invoice date',
  currency: 'Currency',
  total: 'Total',
  status: 'Status',
}

export interface SnapshotChange {
  field: keyof XeroSnapshot
  label: string
  from: string | number | null
  to: string | number | null
}

/**
 * What Xero has changed since this invoice was settled.
 *
 * An empty list is the common and quiet answer: the invoice is still what
 * it was, and the worklist leaves it alone. A non-empty one reopens it, and
 * the page says which figures moved rather than asking somebody to find out.
 *
 * Compared field by field rather than by equality on the whole object, so
 * a snapshot written before a field existed — and read back as undefined —
 * reports nothing for it instead of reporting everything.
 */
export function changedSince(
  settled: XeroSnapshot | null | undefined,
  current: XeroSnapshot,
): SnapshotChange[] {
  if (!settled) return []
  const out: SnapshotChange[] = []
  for (const key of Object.keys(SNAPSHOT_LABELS) as Array<keyof XeroSnapshot>) {
    const was = settled[key]
    if (was === undefined) continue
    const now = current[key]
    if (was === now) continue
    out.push({ field: key, label: SNAPSHOT_LABELS[key], from: was, to: now })
  }
  return out
}

/**
 * Where an invoice stands, as one word the page can group by.
 *
 *   open      — never settled. The worklist's job.
 *   reopened  — settled, and Xero has changed it since. Back on the list,
 *               with what moved.
 *   settled   — dealt with, and still as it was. Out of the way, counted.
 */
export type InvoiceStanding = 'open' | 'reopened' | 'settled'

export function standingOf(
  settledAt: Date | null | undefined,
  changes: SnapshotChange[],
): InvoiceStanding {
  if (!settledAt) return 'open'
  return changes.length > 0 ? 'reopened' : 'settled'
}
