'use client'
import { useEffect, useState, useTransition } from 'react'
import { Button, Modal, useToast } from '@/components/ui'
import { mergeCustomersAction, mergePreviewAction } from '@/app/actions/customer-book'
import { formatDate } from '@/lib/dates'

type Preview = NonNullable<Awaited<ReturnType<typeof mergePreviewAction>>['preview']>

/** The field names as a person would say them, not as the column is spelt. */
const FIELD_LABELS: Record<string, string> = {
  company: 'Company', email: 'Email', phone: 'Phone', altPhone: 'Other phone',
  idNumber: 'ID number', idKind: 'ID type', idIssuer: 'ID issuer',
  country: 'Country', city: 'City', addressLine1: 'Address', addressLine2: 'Address',
  postcode: 'Postcode', birthday: 'Birthday', language: 'Language',
  notes: 'Notes', riskNotes: 'Risk notes',
}

/**
 * Folding several records of the same customer into one.
 *
 * Two at a time was the first shape of this, and it was wrong the moment
 * it met real data: a company gets entered twice and the person who works
 * there a third time, so Alex picked three and found no button and no
 * explanation. Duplicates do not arrive in pairs.
 *
 * The survivor is picked rather than swapped, because with three records
 * "swap" has no meaning. Which one survives is a real decision — its
 * reference is the one that stays on new paperwork, and the older one is
 * usually what the business has been quoting — so it is chosen explicitly
 * and the screen says what each choice would cost.
 */
export function MergeCustomers({ ids, onClose, onMerged }: {
  ids: string[]
  onClose: () => void
  onMerged: () => void
}) {
  const [keepId, setKeepId] = useState(ids[0])
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const toast = useToast()

  const loseIds = ids.filter((id) => id !== keepId)

  useEffect(() => {
    let live = true
    setPreview(null)
    setError(null)
    mergePreviewAction(keepId, loseIds).then((result) => {
      if (!live) return
      if (result.ok && result.preview) setPreview(result.preview)
      else setError(result.error ?? 'That could not be read.')
    })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keepId, ids.join(',')])

  const merge = () => start(async () => {
    const result = await mergeCustomersAction(keepId, loseIds)
    if (!result.ok) {
      toast.error('They were not merged', result.error)
      return
    }
    const refs = result.loseReferences ?? []
    toast.success(
      `${refs.join(', ')} merged into ${result.keepReference}`,
      result.moved
        ? `${result.moved} linked record${result.moved === 1 ? '' : 's'} moved across.`
        : 'There was nothing linked to move.',
    )
    onMerged()
  })

  /** Everyone in the merge, survivor first, so the list reads as a decision. */
  const everyone = preview ? [preview.keep, ...preview.loses] : []
  const oldest = everyone.length
    ? everyone.reduce((a, b) => (new Date(a.createdAt) <= new Date(b.createdAt) ? a : b))
    : null

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Merge ${ids.length} customers`}
      description="Everything moves onto the one you keep. This cannot be undone."
      footer={(
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={pending}>Cancel</Button>
          <Button onClick={merge} loading={pending} disabled={!preview}>
            {preview ? `Merge ${loseIds.length} into ${preview.keep.reference}` : 'Merge'}
          </Button>
        </div>
      )}
    >
      {error ? (
        <p className="text-small text-content-danger">{error}</p>
      ) : !preview ? (
        <p className="text-small text-content-secondary">Reading the records…</p>
      ) : (
        <div className="space-y-4">
          <div>
            <p className="text-small font-bold text-content-primary">Which record survives</p>
            <div className="mt-2 space-y-2">
              {everyone.map((person) => {
                const surviving = person.id === keepId
                return (
                  <button
                    key={person.id}
                    type="button"
                    onClick={() => setKeepId(person.id)}
                    className={`flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors ${
                      surviving
                        ? 'border-content-accent bg-surface-subtle'
                        : 'border-line-subtle hover:border-content-secondary'
                    }`}
                  >
                    <span
                      aria-hidden
                      className={`mt-1 h-3.5 w-3.5 shrink-0 rounded-full border-2 ${
                        surviving ? 'border-content-accent bg-content-accent' : 'border-line-subtle'
                      }`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-body font-bold text-content-primary">
                        {person.name || person.company || '—'}
                      </span>
                      <span className="block text-caption text-content-secondary">
                        {person.reference} · added {formatDate(person.createdAt)}
                        {person.customerType === 'TRADE' ? ' · trade' : ''}
                      </span>
                      {[person.company, person.email, person.phone].filter(Boolean).length > 0 && (
                        <span className="block truncate text-caption text-content-secondary">
                          {[person.company, person.email, person.phone].filter(Boolean).join(' · ')}
                        </span>
                      )}
                      <span className="mt-0.5 block text-caption text-content-muted">
                        {surviving ? 'Survives — keeps this reference' : 'Goes away'}
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          {/*
            * Said only when it is worth saying.
            *
            * Keeping a newer record is sometimes right — a tidy new entry
            * replacing a half-finished old one — but it is the case where
            * somebody is most likely to be retiring the reference their
            * invoices already carry. Flagged, not prevented.
            */}
          {oldest && oldest.id !== keepId && (
            <p className="rounded-md bg-surface-subtle px-3 py-2 text-caption text-content-secondary">
              {oldest.reference} is the oldest record. If your invoices already quote it,
              keep that one instead.
            </p>
          )}

          <div>
            <p className="text-small font-bold text-content-primary">What moves across</p>
            {preview.moving.length === 0 ? (
              /* Worth saying out loud. Records with nothing linked to them
                 are duplicates that were never used, and merging them is
                 tidying rather than surgery. */
              <p className="mt-1 text-small text-content-secondary">
                Nothing is linked to the other {loseIds.length === 1 ? 'record' : 'records'},
                so only the records themselves go.
              </p>
            ) : (
              <ul className="mt-1 space-y-0.5">
                {preview.moving.map((row) => (
                  <li key={row.what} className="text-small text-content-secondary">
                    {row.count} {row.what}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <p className="text-small font-bold text-content-primary">
              What fills in on {preview.keep.reference}
            </p>
            {preview.filling.length === 0 ? (
              <p className="mt-1 text-small text-content-secondary">
                Nothing — {preview.keep.reference} already has everything the others hold.
              </p>
            ) : (
              <ul className="mt-1 space-y-0.5">
                {preview.filling.map((fill) => (
                  <li key={fill.field} className="truncate text-small text-content-secondary">
                    <span className="text-content-primary">
                      {FIELD_LABELS[fill.field] ?? fill.field}
                    </span>
                    {': '}{fill.value}
                  </li>
                ))}
              </ul>
            )}
            {/* The rule, said once, because it is the one thing somebody
                might reasonably fear a merge would get wrong. */}
            <p className="mt-2 text-caption text-content-secondary">
              Only blanks are filled. Nothing already on {preview.keep.reference} is overwritten.
            </p>
          </div>
        </div>
      )}
    </Modal>
  )
}
