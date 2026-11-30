'use client'
import { useState, useTransition } from 'react'
import { Button, useToast } from '@/components/ui'
import { markPrivateSellersAction } from '@/app/actions/reference'

/**
 * Suppliers that are really people.
 *
 * Every one of these was made because a watch had to name a supplier and
 * the only field on offer was a business — so the list of companies the
 * firm buys stock from filled up with members of the public.
 *
 * Shown with the names in it rather than just a count, because
 * reclassifying somebody is a judgement and the person pressing it should
 * see who they are agreeing about. Nothing is deleted and no stock moves:
 * the supplier row stays exactly where it is, because watches point at
 * it. All that changes is that the book says what the row is.
 */
export function MisfiledSuppliers({ rows }: {
  rows: Array<{ supplierName: string; reference: string; watches: number }>
}) {
  const [remaining, setRemaining] = useState(rows.length)
  const [pending, start] = useTransition()
  const toast = useToast()

  if (remaining === 0) return null

  const mark = () => start(async () => {
    const result = await markPrivateSellersAction()
    if (!result.ok) {
      toast.error('They were not marked', result.error)
      return
    }
    setRemaining(0)
    toast.success(
      `${result.marked} marked as private sellers`,
      'They stay on their stock and come off the list of businesses to buy from.',
    )
  })

  return (
    <div className="mb-4 rounded-lg border border-border bg-surface-raised px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-content-primary">
            {remaining} supplier{remaining === 1 ? '' : 's'} here{' '}
            {remaining === 1 ? 'is' : 'are'} a customer, not a business
          </p>
          <p className="text-xs text-content-secondary">
            Each has a customer of the same name in the book. Marking them keeps their stock
            exactly where it is and takes them off the list of businesses to buy from.
          </p>
        </div>
        <Button size="sm" variant="secondary" loading={pending} onClick={mark}>
          Mark as private sellers
        </Button>
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {rows.map((row) => (
          <li key={row.supplierName} className="text-xs text-content-secondary">
            {row.supplierName} · {row.reference}
            {row.watches > 0 && ` · ${row.watches} watch${row.watches === 1 ? '' : 'es'}`}
          </li>
        ))}
      </ul>
    </div>
  )
}
