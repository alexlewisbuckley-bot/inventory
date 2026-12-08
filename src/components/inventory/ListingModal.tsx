'use client'
import { useState } from 'react'
import {
  Button, Modal, SegmentedField, SelectField, TextField, useCurrency, useToast,
} from '@/components/ui'
import {
  LISTING_BASES, LISTING_BASIS_HINTS, LISTING_BASIS_LABELS, basePrice, unpricedCount,
  withMargin, type ListingBasis,
} from '@/lib/listing'
import { parseMoneyInput } from '@/lib/money'
import { CURRENCIES, type CurrencyCode } from '@/lib/enums'

export interface ListableWatch {
  id: string
  stockNo: number
  model: string
  brandName: string
  /** Base minor units, as the book holds them. */
  estSaleGbp: number | null
  tradePriceGbp: number | null
}

/**
 * Put a list of watches together and send it as a document.
 *
 * Alex: "multi select watches and generate a PDF format product listing
 * based on either trade or retail with margin modification where
 * applicable."
 *
 * Three things, in the order they are decided. Who it is for, which
 * fixes the basis. What margin goes on top, which is one number applied
 * to every line. Then the lines themselves, each still editable —
 * because a percentage is how a list is drafted and a figure typed over
 * one line is how it is finished.
 *
 * "Where applicable" is the interesting half. A watch with no trade
 * price has nothing for a trade margin to act on, so it is shown as
 * quoted on application and can be priced by hand. The alternative —
 * falling back to the retail price — would quietly put a retail figure
 * in front of a dealer, which is the one mistake this screen must not
 * make.
 */
export function ListingModal({ open, watches, onClose }: {
  open: boolean
  watches: ListableWatch[]
  onClose: () => void
}) {
  const toast = useToast()
  const { currency: display, convert } = useCurrency()

  const [title, setTitle] = useState('')
  const [preparedFor, setPreparedFor] = useState('')
  const [basis, setBasis] = useState<ListingBasis>('TRADE')
  const [currency, setCurrency] = useState<CurrencyCode>(display)
  const [margin, setMargin] = useState('0')
  const [showTotal, setShowTotal] = useState(true)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  /** Figures typed over the computed ones, by watch id. */
  const [overrides, setOverrides] = useState<Record<string, string>>({})

  const percent = Number(margin.replace('%', '').trim())

  /**
   * What each line will print, in the listing's currency.
   *
   * Converted from base once, then the margin, then any typed figure
   * wins outright — somebody who writes a number on a line means that
   * number, not that number plus ten per cent.
   */
  const priceOf = (watch: ListableWatch): number | null => {
    const typed = overrides[watch.id]
    if (typed !== undefined && typed.trim() !== '') return parseMoneyInput(typed)
    const base = basePrice(
      { tradeMinor: watch.tradePriceGbp, estSaleMinor: watch.estSaleGbp },
      basis,
    )
    if (base === null) return null
    return withMargin(Math.round(convert(base)), Number.isFinite(percent) ? percent : 0)
  }

  const lines = watches.map((watch) => ({ watch, priceMinor: priceOf(watch) }))
  const unpriced = unpricedCount(lines.map((line) => ({
    stockNo: line.watch.stockNo, description: '', serial: null, year: null,
    condition: null, boxPapers: null, priceMinor: line.priceMinor, imageId: null,
  })))
  const total = lines.reduce((sum, line) => sum + (line.priceMinor ?? 0), 0)

  const produce = async () => {
    setProblem(null)
    if (!title.trim()) { setProblem('Give the list a name — it is printed at the top.'); return }

    setBusy(true)
    try {
      const response = await fetch('/api/listings/pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim(),
          preparedFor: preparedFor.trim() || undefined,
          basis,
          currency,
          showTotal,
          lines: lines.map((line) => ({ watchId: line.watch.id, priceMinor: line.priceMinor })),
        }),
      })
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { error?: string } | null
        setProblem(payload?.error ?? 'That listing could not be produced.')
        return
      }

      /*
       * Downloaded rather than opened in a tab. It is a document to send
       * on, and a dealer wants the file, not a preview they then have to
       * save from a viewer.
       */
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${basis.toLowerCase()}-listing.pdf`
      link.click()
      URL.revokeObjectURL(url)

      toast.success(
        `${watches.length} ${watches.length === 1 ? 'watch' : 'watches'} listed`,
        `${LISTING_BASIS_LABELS[basis]} prices${percent ? `, ${percent > 0 ? '+' : ''}${percent}%` : ''}.`,
      )
      onClose()
    } finally {
      setBusy(false)
    }
  }

  const printed = (minor: number | null) => (minor === null
    ? 'On application'
    : `${currency} ${(minor / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}`)

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`List ${watches.length} ${watches.length === 1 ? 'watch' : 'watches'}`}
      description="A document to send. Choose who it is for, then what goes on top."
      size="lg"
      footer={(
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={produce} loading={busy}>Make the PDF</Button>
        </div>
      )}
    >
      {problem && (
        <p className="mb-4 rounded-md border border-state-danger/40 bg-state-danger/5 px-3 py-2 text-small text-content-primary">
          {problem}
        </p>
      )}

      <SegmentedField
        name="basis"
        label="Who it is for"
        value={basis}
        onChange={(value) => setBasis(value as ListingBasis)}
        options={LISTING_BASES.map((value) => ({
          value, label: LISTING_BASIS_LABELS[value], hint: LISTING_BASIS_HINTS[value],
        }))}
      />

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <TextField label="What the list is called" required value={title}
          onChange={(e) => setTitle(e.target.value)} placeholder="December availability" />
        <TextField label="Prepared for" value={preparedFor}
          onChange={(e) => setPreparedFor(e.target.value)} placeholder="Optional" />
        <TextField label="Margin" value={margin} onChange={(e) => setMargin(e.target.value)}
          hint="Per cent on every line. Negative discounts."
          error={Number.isFinite(percent) ? undefined : 'Enter a number.'} />
        <SelectField label="Currency" value={currency}
          onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
          options={CURRENCIES.map((c) => ({ value: c, label: c }))} />
      </div>

      <div className="mt-5 rounded-lg border border-line-subtle">
        <div className="flex items-center justify-between border-b border-line-subtle px-4 py-2.5">
          <p className="text-caption font-semibold text-content-primary">What goes on the list</p>
          {unpriced > 0 && (
            <p className="text-caption text-state-gold">
              {unpriced} with no {LISTING_BASIS_LABELS[basis].toLowerCase()} price
            </p>
          )}
        </div>
        <ul className="max-h-64 divide-y divide-line-subtle overflow-y-auto">
          {lines.map(({ watch, priceMinor }) => (
            <li key={watch.id} className="flex items-center gap-3 px-4 py-2.5">
              <span className="w-14 shrink-0 tabular-nums text-small text-content-secondary">
                {watch.stockNo}
              </span>
              <span className="min-w-0 flex-1 truncate text-small text-content-primary">
                <span className="font-semibold">{watch.model}</span>
                <span className="text-content-secondary"> · {watch.brandName}</span>
              </span>
              <span className={`w-28 shrink-0 text-right text-caption tabular-nums ${
                priceMinor === null ? 'text-state-gold' : 'text-content-secondary'}`}
              >
                {printed(priceMinor)}
              </span>
              <TextField
                label=""
                aria-label={`Price for stock ${watch.stockNo}`}
                className="w-32"
                value={overrides[watch.id] ?? ''}
                onChange={(e) => setOverrides((c) => ({ ...c, [watch.id]: e.target.value }))}
                placeholder="Override"
              />
            </li>
          ))}
        </ul>
        <label className="flex items-center justify-between gap-3 border-t border-line-subtle px-4 py-2.5">
          <span className="flex items-center gap-2 text-small text-content-primary">
            <input type="checkbox" checked={showTotal} onChange={(e) => setShowTotal(e.target.checked)} />
            Print a total
          </span>
          <span className="text-small font-bold tabular-nums text-content-primary">
            {currency} {(total / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}
          </span>
        </label>
      </div>
    </Modal>
  )
}
