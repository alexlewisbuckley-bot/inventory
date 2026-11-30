'use client'
import { useState, useTransition } from 'react'
import { Button, useToast } from '@/components/ui'
import { fileUnfiledAction } from '@/app/actions/customer-book'

/**
 * The names in the ledger that belong to nobody yet.
 *
 * Shown rather than done quietly. Pressing this opens customer records,
 * and how many it opens depends on how much of the ledger was recorded as
 * plain text — so the number goes on screen first and somebody decides.
 *
 * It disappears once there is nothing left to file, which is the only
 * state this should ever settle in.
 */
export function UnfiledDeals({ sales, commissions }: { sales: number; commissions: number }) {
  const [remaining, setRemaining] = useState(sales + commissions)
  const [pending, start] = useTransition()
  const toast = useToast()

  if (remaining === 0) return null

  const deals = `${remaining} deal${remaining === 1 ? '' : 's'}`
  // Said in the business's own words: a sale and a brokered fee are
  // different things, and "deals" alone would hide which is which.
  const breakdown = [
    sales > 0 ? `${sales} sale${sales === 1 ? '' : 's'}` : null,
    commissions > 0 ? `${commissions} brokered` : null,
  ].filter(Boolean).join(' · ')

  const file = () => start(async () => {
    const result = await fileUnfiledAction()
    if (!result.ok) {
      toast.error('They could not be filed', result.error)
      return
    }
    setRemaining(result.left ?? 0)
    toast.success(
      `Filed ${result.filed}`,
      result.left
        ? `${result.left} still need a name that can be matched.`
        : 'Every deal in the ledger now has a customer behind it.',
    )
  })

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-raised px-4 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium text-content-primary">
          {deals} name somebody who isn&rsquo;t in the book
        </p>
        <p className="text-xs text-content-secondary">
          {breakdown} · filing them opens a record for each new name and joins the rest
          to the customer they already belong to.
        </p>
      </div>
      <Button size="sm" variant="secondary" loading={pending} onClick={file}>
        File them
      </Button>
    </div>
  )
}
