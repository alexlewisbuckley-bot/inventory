'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  Button, ComboSelect, Modal, SelectField, TextField, useCurrency, useToast,
} from '@/components/ui'
import { recordSaleBatchAction } from '@/app/actions/watches'
import { toDateInput } from '@/lib/dates'
import { parseMoneyInput } from '@/lib/money'
import {
  CURRENCIES, DELIVERY_STATUSES, DELIVERY_STATUS_LABELS, PAYMENT_STATUSES,
  PAYMENT_STATUS_LABELS, SALE_CHANNELS, SALE_CHANNEL_LABELS, type CurrencyCode,
} from '@/lib/enums'

export interface SellableWatch {
  id: string
  stockNo: number
  model: string
  brandName: string
  /** What it is asked for, in base minor units, to prefill the amount. */
  estSaleGbp: number | null
}

/**
 * Several watches, one buyer, one invoice.
 *
 * Alex, with two rows ticked: "still can't sell 2 watches in 1 go."
 *
 * The ledger holds one row per watch, which is right — a margin belongs
 * to a piece, not to an invoice. What was missing was a way to say that
 * two of those rows are the same sale. Booking them separately meant
 * inventing a second invoice number or reusing the first by hand, and
 * the buyer's record then showed two unrelated purchases on the same
 * afternoon.
 *
 * So everything that makes it one sale is asked once, and only the price
 * is per watch. An evenly split total would be the easy thing to build
 * and would make every margin on the invoice fiction.
 *
 * The buyer is the book's own picker: somebody already on it is chosen,
 * somebody new is typed and opened on the server through the same door
 * as every other name. The fuller buyer block — address, identification
 * — stays on the single-watch sale, where there is room for it; a
 * document can be filed against them afterwards from their record.
 */
export function BulkSellModal({
  open, watches, customers, salesPeople, onClose, onSold,
}: {
  open: boolean
  watches: SellableWatch[]
  customers: Array<{ id: string; name: string }>
  salesPeople: Array<{ id: string; name: string }>
  onClose: () => void
  onSold: () => void
}) {
  const toast = useToast()
  const router = useRouter()
  const { currency: display, convert } = useCurrency()

  const [invoiceNo, setInvoiceNo] = useState('')
  const [saleDate, setSaleDate] = useState(toDateInput(new Date()))
  const [currency, setCurrency] = useState<CurrencyCode>(display)
  const [channel, setChannel] = useState('RETAIL')
  const [soldById, setSoldById] = useState('')
  const [customerId, setCustomerId] = useState('')
  const [customerName, setCustomerName] = useState('')
  const [paymentStatus, setPaymentStatus] = useState('PAID')
  const [deliveryStatus, setDeliveryStatus] = useState('COLLECTED')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  /** The asking price of each, as a starting figure in the chosen currency. */
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [primed, setPrimed] = useState(false)
  if (open && !primed) {
    setPrimed(true)
    const start: Record<string, string> = {}
    for (const watch of watches) {
      /*
       * The asking price as a starting figure, converted into whatever
       * currency is on screen. Converted rather than shown raw, because a
       * GBP number in a box marked AED is how a watch gets sold for a
       * quarter of its price — the same mistake the tray intake made.
       */
      start[watch.id] = watch.estSaleGbp
        ? String(Math.round(convert(watch.estSaleGbp) / 100))
        : ''
    }
    setAmounts(start)
  }
  if (!open && primed) setPrimed(false)

  /*
   * In minor units, because that is what `parseMoneyInput` hands back and
   * what the server will be given. Divided only where it is printed —
   * showing the sum raw read "AED 2,196,200" for an invoice of 21,962,
   * which is the sort of figure somebody signs off without looking twice.
   */
  const totalMinor = watches.reduce(
    (sum, watch) => sum + (parseMoneyInput(amounts[watch.id] ?? '') ?? 0), 0,
  )

  const sell = async () => {
    setProblem(null)
    /*
     * Checked here as well as on the server, because the server's answer
     * names a watch by its position on the list and this one can point at
     * the row.
     */
    const missing = watches.find((watch) => !(parseMoneyInput(amounts[watch.id] ?? '') ?? 0))
    if (missing) {
      setProblem(`Stock ${missing.stockNo} has no price on it. Every watch on the invoice needs one.`)
      return
    }

    setBusy(true)
    const result = await recordSaleBatchAction(
      {
        invoiceNo, saleDate, saleCurrency: currency, channel, soldById,
        customerId, customerName, paymentStatus, deliveryStatus,
      },
      watches.map((watch) => ({ watchId: watch.id, saleAmount: amounts[watch.id] ?? '' })),
    )
    setBusy(false)

    if (!result.ok) {
      setProblem(result.message ?? Object.values(result.errors ?? {})[0] ?? 'That could not be recorded.')
      return
    }
    toast.success(
      `${result.sold} watches sold`,
      `On invoice ${invoiceNo}${customerName ? `, to ${customerName}` : ''}.`,
    )
    onSold()
    onClose()
    router.refresh()
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Sell ${watches.length} watches`}
      description="One buyer, one invoice. Each watch keeps its own price."
      size="lg"
      footer={(
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={sell} loading={busy} disabled={!invoiceNo.trim()}>
            Record the sale
          </Button>
        </div>
      )}
    >
      {problem && (
        <p className="mb-4 rounded-md border border-state-danger/40 bg-state-danger/5 px-3 py-2 text-small text-content-primary">
          {problem}
        </p>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Invoice number" required value={invoiceNo}
          onChange={(e) => setInvoiceNo(e.target.value)} placeholder="INV-2026-001" />
        <TextField label="Sale date" type="date" required value={saleDate}
          onChange={(e) => setSaleDate(e.target.value)} />
        <SelectField label="Channel" value={channel}
          onChange={(e) => setChannel(e.target.value)}
          options={SALE_CHANNELS.map((c) => ({ value: c, label: SALE_CHANNEL_LABELS[c] }))} />
        <SelectField label="Sold by" value={soldById} placeholder="Not recorded"
          onChange={(e) => setSoldById(e.target.value)}
          options={salesPeople.map((p) => ({ value: p.id, label: p.name }))} />
      </div>

      <div className="mt-4">
        <ComboSelect
          name="customerId"
          label="Customer"
          value={customerId}
          onChange={(value) => {
            setCustomerId(value)
            setCustomerName(customers.find((c) => c.id === value)?.name ?? '')
          }}
          placeholder="Search the customer book…"
          options={customers.map((c) => ({ value: c.id, label: c.name }))}
          onCreate={async (label) => {
            // Named here, opened on the server, so a returning buyer joins
            // the account they already have.
            setCustomerId('')
            setCustomerName(label)
            return { value: '', label }
          }}
          createLabel="Use this name"
          hint="One buyer for the whole invoice. Search, or type a name to add somebody new."
        />
      </div>

      {/*
        One row per watch, because the price is the one thing that cannot
        be shared: a margin belongs to a piece.
      */}
      <div className="mt-5 rounded-lg border border-line-subtle">
        <div className="flex items-center justify-between border-b border-line-subtle px-4 py-2.5">
          <p className="text-caption font-semibold text-content-primary">What is on this invoice</p>
          <SelectField label="" aria-label="Currency" value={currency} className="w-28"
            onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
            options={CURRENCIES.map((c) => ({ value: c, label: c }))} />
        </div>
        <ul className="divide-y divide-line-subtle">
          {watches.map((watch) => (
            <li key={watch.id} className="flex items-center gap-3 px-4 py-2.5">
              <span className="w-16 shrink-0 tabular-nums text-small text-content-secondary">
                {watch.stockNo}
              </span>
              <span className="min-w-0 flex-1 truncate text-small text-content-primary">
                <span className="font-semibold">{watch.model}</span>
                <span className="text-content-secondary"> · {watch.brandName}</span>
              </span>
              <TextField
                label=""
                aria-label={`Price for stock ${watch.stockNo}`}
                className="w-40"
                value={amounts[watch.id] ?? ''}
                onChange={(e) => setAmounts((c) => ({ ...c, [watch.id]: e.target.value }))}
                placeholder="0"
              />
            </li>
          ))}
        </ul>
        <div className="flex items-center justify-between border-t border-line-subtle px-4 py-2.5">
          <p className="text-small font-bold text-content-primary">Invoice total</p>
          <p className="text-small font-bold tabular-nums text-content-primary">
            {currency} {(totalMinor / 100).toLocaleString(undefined, {
              minimumFractionDigits: 0, maximumFractionDigits: 2,
            })}
          </p>
        </div>
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <SelectField label="Payment" value={paymentStatus}
          onChange={(e) => setPaymentStatus(e.target.value)}
          options={PAYMENT_STATUSES.map((p) => ({ value: p, label: PAYMENT_STATUS_LABELS[p] }))} />
        <SelectField label="The watches themselves" value={deliveryStatus}
          onChange={(e) => setDeliveryStatus(e.target.value)}
          options={DELIVERY_STATUSES.map((d) => ({ value: d, label: DELIVERY_STATUS_LABELS[d] }))} />
      </div>
    </Modal>
  )
}
