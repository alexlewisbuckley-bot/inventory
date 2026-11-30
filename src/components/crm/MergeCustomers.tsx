'use client'
import { useEffect, useState, useTransition } from 'react'
import { ArrowRight } from 'lucide-react'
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
 * Putting two records of the same person back together.
 *
 * The dialog exists because this cannot be undone by pressing anything.
 * Once a hundred sales have moved onto one record, separating them again
 * means knowing which sale came from which — and nothing in the data says.
 * So the screen shows what will move and which record goes away, and the
 * person chooses which one survives rather than the system picking.
 *
 * Which to keep is a real decision, not a formality: the surviving
 * reference is the one that stays on new paperwork, and the older record
 * is usually the one the business has been quoting.
 */
export function MergeCustomers({ ids, onClose, onMerged }: {
  ids: [string, string]
  onClose: () => void
  onMerged: () => void
}) {
  // Which of the two survives. Flipping this re-reads the preview, because
  // what moves and what gets filled in both depend on it.
  const [keepFirst, setKeepFirst] = useState(true)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const toast = useToast()

  const keepId = keepFirst ? ids[0] : ids[1]
  const loseId = keepFirst ? ids[1] : ids[0]

  useEffect(() => {
    let live = true
    setPreview(null)
    setError(null)
    mergePreviewAction(keepId, loseId).then((result) => {
      if (!live) return
      if (result.ok && result.preview) setPreview(result.preview)
      else setError(result.error ?? 'That could not be read.')
    })
    return () => { live = false }
  }, [keepId, loseId])

  const merge = () => start(async () => {
    const result = await mergeCustomersAction(keepId, loseId)
    if (!result.ok) {
      toast.error('They were not merged', result.error)
      return
    }
    toast.success(
      `${result.loseReference} merged into ${result.keepReference}`,
      result.moved
        ? `${result.moved} linked record${result.moved === 1 ? '' : 's'} moved across.`
        : 'There was nothing linked to move.',
    )
    onMerged()
  })

  const side = (person: Preview['keep'], surviving: boolean) => (
    <div
      className={`rounded-lg border p-3 ${surviving
        ? 'border-content-accent bg-surface-subtle'
        : 'border-line-subtle opacity-70'}`}
    >
      <p className="text-caption uppercase tracking-wide text-content-secondary">
        {surviving ? 'Survives' : 'Goes away'}
      </p>
      <p className="mt-1 text-body font-bold text-content-primary">{person.name || '—'}</p>
      <p className="text-caption text-content-secondary">{person.reference}</p>
      {/* When it was opened, which is the fact somebody actually chooses
          on: the older reference is the one the business has been quoting
          and the one most likely to be written on paper already. */}
      <p className="text-caption text-content-muted">Added {formatDate(person.createdAt)}</p>
      {person.company ? (
        <p className="mt-1 text-caption text-content-secondary">{person.company}</p>
      ) : null}
      {person.email ? (
        <p className="truncate text-caption text-content-secondary">{person.email}</p>
      ) : null}
      {person.phone ? (
        <p className="text-caption text-content-secondary">{person.phone}</p>
      ) : null}
    </div>
  )

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Merge two customers"
      description="Everything on one record moves to the other. This cannot be undone."
      footer={(
        <div className="flex items-center justify-between gap-3">
          <Button variant="ghost" onClick={() => setKeepFirst((value) => !value)} disabled={pending}>
            Swap which one survives
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose} disabled={pending}>Cancel</Button>
            <Button onClick={merge} loading={pending} disabled={!preview}>
              Merge
            </Button>
          </div>
        </div>
      )}
    >
      {error ? (
        <p className="text-small text-content-danger">{error}</p>
      ) : !preview ? (
        <p className="text-small text-content-secondary">Reading both records…</p>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
            {side(preview.lose, false)}
            <ArrowRight className="h-4 w-4 text-content-secondary" aria-hidden />
            {side(preview.keep, true)}
          </div>

          {/*
            * Said only when it is worth saying.
            *
            * Keeping the newer record is sometimes right — a tidy new
            * entry replacing a half-finished old one — but it is the case
            * where somebody is most likely to be throwing away the
            * reference their invoices already carry. So it is flagged,
            * not prevented.
            */}
          {new Date(preview.keep.createdAt) > new Date(preview.lose.createdAt) && (
            <p className="rounded-md bg-surface-subtle px-3 py-2 text-caption text-content-secondary">
              {preview.lose.reference} is the older record. If your invoices already quote it,
              swap so it is the one that survives.
            </p>
          )}

          <div>
            <p className="text-small font-bold text-content-primary">What moves across</p>
            {preview.moving.length === 0 ? (
              /* Worth saying out loud. A record with nothing linked to it
                 is a duplicate that was never used, and merging it is
                 tidying rather than surgery. */
              <p className="mt-1 text-small text-content-secondary">
                Nothing is linked to {preview.lose.reference}, so only the record itself goes.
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
              What {preview.lose.reference} fills in
            </p>
            {preview.filling.length === 0 ? (
              <p className="mt-1 text-small text-content-secondary">
                Nothing — {preview.keep.reference} already has everything the other record holds.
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
