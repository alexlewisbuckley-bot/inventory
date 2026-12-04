'use client'
import { BASE_CURRENCY } from '@/lib/enums'
import { useMemo, useState } from 'react'
import {
  Modal, Button, TextField, SelectField, MoneyField, ComboSelect, Chip, SegmentedField,
  useToast, useCurrency,
} from '@/components/ui'
import { recordSaleAction } from '@/app/actions/watches'
import { sellerDetailsAction } from '@/app/actions/customer-book'
import { splitName } from '@/lib/customer-matching'
import type { SellerReading } from '@/lib/purchase-reading'
import { quickCreateCustomerAction } from '@/app/actions/crm'
import { IdDocumentUpload, uploadIdDocument } from '@/components/crm/IdDocumentUpload'
import { formatMoneyInput, formatPct, parseMoneyInput } from '@/lib/money'
import { fromBase, toBase, moneyPrefix } from '@/lib/currency'
import { toDateInput } from '@/lib/dates'
import { Loader2, UserPlus } from 'lucide-react'
import {
  CUSTOMER_TIERS, CUSTOMER_TIER_LABELS, CUSTOMER_TYPES, CUSTOMER_TYPE_DESCRIPTIONS,
  CUSTOMER_TYPE_LABELS, DELIVERY_STATUSES, DELIVERY_STATUS_LABELS,
  ID_DOCUMENT_KINDS, ID_DOCUMENT_KIND_LABELS,
  LEAD_SOURCES, LEAD_SOURCE_LABELS, PAYMENT_STATUSES, PAYMENT_STATUS_LABELS,
  SALE_CHANNELS, SALE_CHANNEL_LABELS, type CurrencyCode, type CustomerType,
} from '@/lib/enums'

export interface QuickSellTarget {
  id: string
  stockNo: number
  model: string
  brandName: string
  purchasePriceGbp: number
  estSaleGbp: number | null
}

export interface SellCustomerOption {
  id: string
  name: string
  company: string | null
  email: string | null
  phone: string | null
  country: string | null
  customerType: string
}

export interface SalesPersonOption {
  id: string
  name: string
}

export interface SellDealOption {
  id: string
  title: string
  stage: string
  valueGbp: number | null
  customerId: string | null
}

/**
 * Fast path for "this one sold".
 *
 * Four fields and a live profit figure, reachable directly from a row without
 * opening the record first. Defaults the sale price to the estimate and the
 * date to today, so the common case is two keystrokes and Enter.
 */
export function QuickSellModal({
  open, watch, customers = [], deals = [], salesPeople = [], onClose, onSold,
}: {
  open: boolean
  watch: QuickSellTarget | null
  customers?: SellCustomerOption[]
  deals?: SellDealOption[]
  /**
   * Who may be credited with the sale. Empty while nobody has been added,
   * in which case the field does not appear rather than offering an empty
   * menu nobody can satisfy.
   */
  salesPeople?: SalesPersonOption[]
  onClose: () => void
  onSold: () => void
}) {
  const toast = useToast()
  const { currency: display, rates, money, signed } = useCurrency()
  const [amount, setAmount] = useState('')
  const [currency, setCurrency] = useState<CurrencyCode>(display)
  const [invoiceNo, setInvoiceNo] = useState('')
  const [saleDate, setSaleDate] = useState(toDateInput(new Date()))
  const [channel, setChannel] = useState('RETAIL')
  const [soldById, setSoldById] = useState('')
  const [buyerFirst, setBuyerFirst] = useState('')
  const [buyerLast, setBuyerLast] = useState('')
  const [buyerCountry, setBuyerCountry] = useState('')
  const [buyerLine1, setBuyerLine1] = useState('')
  const [buyerLine2, setBuyerLine2] = useState('')
  const [buyerCity, setBuyerCity] = useState('')
  const [buyerPostcode, setBuyerPostcode] = useState('')
  // Identification, taken where it is actually obtainable: the document is in
  // the room. Asked for later, it is asked of somebody who has already left
  // with the watch.
  const [idKind, setIdKind] = useState('')
  const [idNumber, setIdNumber] = useState('')
  const [idIssuer, setIdIssuer] = useState('')
  const [idExpires, setIdExpires] = useState('')
  // The document itself. There is no customer to attach it to while the sale
  // is being typed, so it is held and sent the moment the record exists.
  const [idFile, setIdFile] = useState<File | null>(null)
  // What the document said, and whether it is still being read.
  const [reading, setReading] = useState(false)
  const [readNote, setReadNote] = useState<string | null>(null)
  const [buyerTier, setBuyerTier] = useState('STANDARD')
  const [buyerType, setBuyerType] = useState<CustomerType>('RETAIL')
  const [buyerSource, setBuyerSource] = useState('UNKNOWN')
  // The ledger's own name column, kept in step with whichever route was taken:
  // a customer picked from the book, or one being created here.
  const [customerName, setCustomerName] = useState('')
  const [customerCompany, setCustomerCompany] = useState('')
  const [customerEmail, setCustomerEmail] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')
  const [customerId, setCustomerId] = useState('')
  const [dealId, setDealId] = useState('')
  const [newBuyer, setNewBuyer] = useState(false)
  const [paymentStatus, setPaymentStatus] = useState('PAID')
  const [deliveryStatus, setDeliveryStatus] = useState('COLLECTED')
  const [deposit, setDeposit] = useState('')
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})

  // Reset when a different watch is opened. The estimate is stored in GBP, so
  // it is converted into whichever currency the field is currently showing.
  const [lastId, setLastId] = useState<string | null>(null)
  if (watch && watch.id !== lastId) {
    setLastId(watch.id)
    setCurrency(display)
    // Grouped like anything the user types into it, rather than arriving as
    // a bare 8284.14 beside fields that all format themselves.
    setAmount(watch.estSaleGbp !== null
      ? formatMoneyInput(String(fromBase(watch.estSaleGbp, display, rates) / 100))
      : '')
    setInvoiceNo('')
    setSoldById('')
    setSaleDate(toDateInput(new Date()))
    setCustomerName('')
    setCustomerCompany('')
    setCustomerEmail('')
    setCustomerPhone('')
    setBuyerFirst('')
    setBuyerLast('')
    setBuyerCountry('')
    setBuyerLine1('')
    setBuyerLine2('')
    setBuyerCity('')
    setBuyerPostcode('')
    setIdKind('')
    setIdNumber('')
    setIdIssuer('')
    setIdExpires('')
    setIdFile(null)
    setBuyerTier('STANDARD')
    setBuyerType('RETAIL')
    setBuyerSource('UNKNOWN')
    setNewBuyer(false)
    setPaymentStatus('PAID')
    setDeliveryStatus('COLLECTED')
    setDeposit('')
    // A deal already open against this watch is almost certainly the sale
    // being recorded, so it is pre-selected along with its customer.
    const candidate = deals.find((deal) => deal.customerId) ?? deals[0]
    setDealId(candidate?.id ?? '')
    setCustomerId(candidate?.customerId ?? '')
    setErrors({})
  }

  /**
   * Read the document that was just staged, and fill what is still blank.
   *
   * Alex: "Need to be able to add a customer ID against a sale that scans
   * the information and adds them to the customer book", and then, of this
   * screen: "Mark as sold should also have this ID feature."
   *
   * The fields were already here and so was the upload — what was missing
   * was the reading, so somebody stood at the counter typing fifteen digits
   * off a card they were holding up to a camera.
   *
   * Blanks only, in both directions. A number already typed is somebody
   * reading the card in their hand, which beats a photograph of it; and a
   * customer picked from the book keeps the name on their record rather
   * than having it rewritten by a reading of one document.
   */
  const readDocument = async (file: File | null) => {
    setIdFile(file)
    setReadNote(null)
    if (!file) return

    setReading(true)
    try {
      const body = new FormData()
      body.set('files', file)
      const response = await fetch('/api/customers/read-id', { method: 'POST', body })
      const payload = await response.json() as {
        seller?: SellerReading | null; error?: string | null; configured?: boolean
      }

      if (!response.ok || !payload.seller) {
        // Never a blocker: the fields are on screen and the card is in
        // their hand. Said once, quietly, under the upload.
        setReadNote(payload.configured === false
          ? 'No reader is configured, so type it in.'
          : payload.error ?? 'That document could not be read — type it in.')
        return
      }

      const seller = payload.seller
      const fill = (current: string, next: string | null | undefined) =>
        current.trim() !== '' || !next ? current : next

      setIdKind((current) => fill(current, seller.documentKind))
      setIdNumber((current) => fill(current, seller.idNumber))
      setIdIssuer((current) => fill(current, seller.nationality))
      setIdExpires((current) => fill(current, seller.expiresOn))
      if (!customerId) {
        setBuyerFirst((current) => fill(current, seller.firstName))
        setBuyerLast((current) => fill(current, seller.lastName))
      }

      const got = [
        seller.firstName || seller.lastName ? 'the name' : null,
        seller.idNumber ? 'the number' : null,
        seller.expiresOn ? 'the expiry' : null,
      ].filter(Boolean)
      setReadNote(got.length === 0
        ? 'Nothing could be read off that — type it in.'
        : `Read ${got.join(', ')}. Check it against the card.`
          + (seller.idNumberSuspect
            ? ' That number does not check out as an Emirates ID, so read it twice.'
            : ''))
    } catch {
      setReadNote('That document could not be read — type it in.')
    } finally {
      setReading(false)
    }
  }

  /** Picking a customer fills the buyer details from the record. */
  const chooseCustomer = (id: string) => {
    setCustomerId(id)
    setNewBuyer(false)
    const customer = customers.find((c) => c.id === id)
    if (!customer) return
    setCustomerName(customer.name)
    setCustomerCompany(customer.company ?? '')
    setCustomerEmail(customer.email ?? '')
    setCustomerPhone(customer.phone ?? '')

    /*
     * The name, from what is already on screen.
     *
     * Set here and not only from the fetch below. Alex picked a customer
     * and watched both name boxes stay empty: the fetch is the only thing
     * that filled them, and it can come back with nothing — a record
     * filed under a company, or a round trip that simply failed — and
     * then the one fact the screen was already showing was the one the
     * form did not have.
     *
     * Anything the picker can answer, the picker answers. The fetch is
     * for what it cannot: the address, and a better-split name.
     */
    const shown = splitName(customer.name.split(' · ')[0])
    setBuyerFirst(shown.firstName)
    setBuyerLast(shown.lastName)

    /*
     * The rest of what the book holds, which this list does not carry.
     *
     * Their address and the fuller form of their name, fetched once a
     * person is actually chosen. It only ever improves on the above, and
     * a failure leaves the screen exactly as it already was.
     */
    void sellerDetailsAction(id)
      .then((result) => {
        if (!result.ok || !result.details) return
        const d = result.details
        if (d.firstName || d.lastName) {
          setBuyerFirst(d.firstName)
          setBuyerLast(d.lastName)
        }
        setBuyerLine1((current) => current || d.addressLine1)
        setBuyerCity((current) => current || d.city)
        setBuyerCountry((current) => current || d.country)
      })
      .catch(() => { /* The boxes keep what the picker already gave them. */ })
    // The channel follows the customer: a dealer is a trade sale, and having
    // to remember to change it is how the split between the two lines of
    // business quietly stops being true.
    setChannel(customer.customerType === 'TRADE' ? 'TRADE' : 'RETAIL')
  }

  const projection = useMemo(() => {
    if (!watch) return null
    const entered = parseMoneyInput(amount)
    if (entered === null || watch.purchasePriceGbp === 0) return null
    // Compare like with like: convert to the GBP base before taking a margin.
    const saleGbp = toBase(entered, currency, rates)
    const profit = saleGbp - watch.purchasePriceGbp
    return { profit, margin: (profit / watch.purchasePriceGbp) * 100 }
  }, [amount, currency, rates, watch])

  if (!watch) return null

  const submit = async () => {
    setBusy(true)
    setErrors({})
    const data = new FormData()
    const minor = parseMoneyInput(amount)
    data.set('watchId', watch.id)
    data.set('invoiceNo', invoiceNo)
    data.set('soldById', soldById)
    data.set('saleDate', saleDate)
    data.set('saleAmount', minor !== null ? String(minor / 100) : '')
    data.set('saleCurrency', currency)
    data.set('channel', channel)
    data.set('customerName', customerName || [buyerFirst, buyerLast].filter(Boolean).join(' '))
    data.set('customerCompany', customerCompany)
    data.set('customerEmail', customerEmail)
    data.set('customerPhone', customerPhone)
    data.set('customerId', customerId)
    data.set('buyerFirstName', buyerFirst)
    data.set('buyerLastName', buyerLast)
    data.set('buyerCountry', buyerCountry)
    data.set('buyerAddressLine1', buyerLine1)
    data.set('buyerAddressLine2', buyerLine2)
    data.set('buyerCity', buyerCity)
    data.set('buyerPostcode', buyerPostcode)
    data.set('buyerIdKind', idKind)
    data.set('buyerIdNumber', idNumber)
    data.set('buyerIdIssuer', idIssuer)
    data.set('buyerIdExpiresOn', idExpires)
    data.set('buyerTier', buyerTier)
    data.set('buyerType', buyerType)
    data.set('buyerLeadSource', buyerSource)
    data.set('dealId', dealId)
    data.set('paymentStatus', paymentStatus)
    data.set('deliveryStatus', deliveryStatus)
    data.set('depositGbp', deposit ? deposit.replace(/[^0-9.]/g, '') : '')
    const result = await recordSaleAction({ ok: false }, data)
    setBusy(false)
    if (result.ok) {
      // The scan goes to whichever customer the sale landed on — the one
      // picked from the book, or the one it has just created.
      const buyer = customerId || result.customerId
      if (idFile && buyer) {
        const attached = await uploadIdDocument(idFile, buyer, idKind || 'PASSPORT')
        if (!attached.ok) {
          toast.error('Sale recorded, but the document did not attach', attached.error)
        }
      }
      setIdFile(null)
      toast.success('Sale recorded', `Stock ${watch.stockNo} moved to Sold.`)
      onClose()
      onSold()
    } else {
      setErrors(result.errors ?? {})
      if (result.message) toast.error('Could not record the sale', result.message)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Mark as sold"
      description={`Stock ${watch.stockNo} · ${watch.brandName} ${watch.model}`}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={submit} loading={busy} disabled={!amount || !invoiceNo}>Record the sale</Button>
        </>
      }
    >
      <div className="mb-4 flex items-center justify-between gap-4 rounded-md bg-surface-subtle px-4 py-3">
        <span className="text-small text-content-secondary">Bought for</span>
        <span className="text-small font-bold tabular-nums text-content-primary">
          {money(watch.purchasePriceGbp)}
        </span>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <MoneyField
          label="Sale amount"
          required
          autoFocus
          amount={amount}
          currency={currency}
          onAmountChange={setAmount}
          onCurrencyChange={setCurrency}
          hint={watch.estSaleGbp !== null ? 'Pre-filled from the estimate.' : undefined}
          error={errors.saleAmount}
        />
        <TextField
          label="Invoice number" required
          value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)}
          placeholder="INV-2026-001" error={errors.invoiceNo}
        />
        <TextField
          label="Sale date" type="date" required
          value={saleDate} onChange={(e) => setSaleDate(e.target.value)}
          error={errors.saleDate}
        />
        <SelectField
          label="Channel" value={channel} onChange={(e) => setChannel(e.target.value)}
          hint={channel === 'TRADE' ? 'Sold to another dealer.' : channel === 'RETAIL' ? 'Sold to an end customer.' : undefined}
          options={SALE_CHANNELS.map((c) => ({ value: c, label: SALE_CHANNEL_LABELS[c] }))}
        />
        {/* Who sold it, which is not who is typing. Left blank by default
            rather than guessing at the person signed in: on a busy day one
            person books in another's sales, and a name credited by accident
            is worse than a blank the report can tell you about. */}
        {/* Always rendered. Hiding it when the list is empty seemed careful
            and was not: the list is seeded, so empty only ever means the
            prop did not arrive — which is exactly what happened when this
            dialog turned out to open from two places and only one of them
            passed it. A field that disappears is a bug you cannot see. */}
        <SelectField
          label="Sold by"
          value={soldById}
          onChange={(e) => setSoldById(e.target.value)}
          placeholder="Not recorded"
          hint="Who closed it, not who is entering it."
          options={salesPeople.map((person) => ({ value: person.id, label: person.name }))}
          error={errors.soldById}
        />
      </div>

      {/* Who bought it.
          The buyer is a customer record wherever possible, so the sale lands on
          their timeline and their lifetime value. Typing the name into a box
          instead — which is all this form used to allow — is how a customer
          book and a sales ledger end up describing different people. */}
      <fieldset className="mt-5 border-t border-line-subtle pt-4">
        {/* One heading, not a visible label beside a screen-reader-only one
            saying the same word twice. */}
        <legend className="mb-3 text-caption font-semibold text-content-secondary">
          Buyer{channel === 'TRADE' ? ' — the dealer you sold to' : ''}
        </legend>

        <ComboSelect
          name="customerPicker"
          label="Customer"
          value={customerId}
          onChange={chooseCustomer}
          placeholder={customers.length === 0 ? 'Nobody on the book yet' : 'Search the customer book…'}
          emptyMessage="Not on the book — add their details below and they will be."
          onCreate={async (name) => {
            const result = await quickCreateCustomerAction(name)
            if (!result.ok || !result.id) {
              toast.error('Could not add the customer', result.message)
              return null
            }
            setCustomerName(result.label ?? name)
            toast.success(`${result.label} added to the book`)
            return { value: result.id, label: result.label ?? name }
          }}
          options={customers.map((customer) => ({
            value: customer.id,
            label: customer.company ? `${customer.name} · ${customer.company}` : customer.name,
          }))}
          hint="Linking the sale puts it on their record and their lifetime value."
        />

        <div className="mt-2 flex flex-wrap items-center gap-3">
          {customerId && (() => {
            const picked = customers.find((c) => c.id === customerId)
            return picked ? (
              <Chip tone={picked.customerType === 'TRADE' ? 'navy' : 'accent'}>
                {CUSTOMER_TYPE_LABELS[picked.customerType as CustomerType]}
              </Chip>
            ) : null
          })()}
          {customerId ? (
            <button
              type="button"
              onClick={() => {
                setCustomerId('')
                setCustomerName('')
                setCustomerCompany('')
                setCustomerEmail('')
                setCustomerPhone('')
                setBuyerFirst('')
                setBuyerLast('')
              }}
              className="text-caption font-bold text-content-accent hover:underline"
            >
              Clear and enter the buyer by hand
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setNewBuyer((value) => !value)}
              className="text-caption font-bold text-content-accent hover:underline"
            >
              {newBuyer ? 'Never mind — no buyer details' : 'Not on file — add them to the book'}
            </button>
          )}
        </div>

        {/*
          * Shown for somebody picked as well as somebody new.
          *
          * It used to appear only while adding a buyer, so choosing an
          * existing customer hid every box — and a sale to a known
          * customer captured nothing beyond their name, even when the
          * person at the till had their phone number in front of them.
          * Alex: "Mark as sold still doesn't capture the information we
          * need."
          *
          * What is typed here only ever fills blanks on their record. A
          * sale is not the place to overwrite an address somebody else
          * confirmed.
          */}
        {(newBuyer || customerId || buyerFirst || buyerLast || customerEmail) && (
          <div className="mt-4 rounded-md border border-line-subtle bg-surface-subtle/60 p-4">
            <p className="mb-3 flex items-center gap-2 text-caption font-semibold text-content-primary">
              <UserPlus className="h-4 w-4 text-content-accent" aria-hidden />
              {customerId
                ? 'From the customer book — anything blank here is saved against them'
                : `Adding ${channel === 'TRADE' ? 'this dealer' : 'this buyer'} to the customer book`}
            </p>

            {/*
              * Only while a record is being made.
              *
              * These three decide how a customer is opened, and for
              * somebody already in the book they decide nothing: what is
              * typed here only ever fills blanks, and a tier or a lead
              * source is never blank. Showing a control that cannot take
              * effect is how a screen comes to lie about what it does.
              */}
            {!customerId && (
            <SegmentedField
              name="buyerType"
              label="Which side of the business"
              className="mb-4"
              value={buyerType}
              onChange={(value) => {
                setBuyerType(value)
                setChannel(value === 'TRADE' ? 'TRADE' : 'RETAIL')
              }}
              options={CUSTOMER_TYPES.map((type) => ({
                value: type,
                label: CUSTOMER_TYPE_LABELS[type],
                description: CUSTOMER_TYPE_DESCRIPTIONS[type],
              }))}
            />
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <TextField
                label="First name"
                value={buyerFirst} onChange={(e) => setBuyerFirst(e.target.value)}
                placeholder="Priya"
                error={errors.buyerFirstName}
              />
              <TextField
                label="Surname"
                value={buyerLast} onChange={(e) => setBuyerLast(e.target.value)}
                placeholder="Raman"
                error={errors.buyerLastName}
              />
              <TextField
                label={channel === 'TRADE' ? 'Dealer or company' : 'Company'}
                value={customerCompany} onChange={(e) => setCustomerCompany(e.target.value)}
                placeholder="Optional"
                error={errors.customerCompany}
              />
              <TextField
                label="Country"
                value={buyerCountry} onChange={(e) => setBuyerCountry(e.target.value)}
                placeholder="Optional"
              />
              <TextField
                label="Email" type="email"
                value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)}
                placeholder="Optional"
                hint="An address already on the book links to that customer instead of making a second one."
                error={errors.customerEmail}
              />
              <TextField
                label="Phone"
                value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="Optional"
                error={errors.customerPhone}
              />
              {!customerId && (
                <>
                  <SelectField
                    label="Tier"
                    value={buyerTier}
                    onChange={(e) => setBuyerTier(e.target.value)}
                    options={CUSTOMER_TIERS.map((tier) => ({ value: tier, label: CUSTOMER_TIER_LABELS[tier] }))}
                  />
                  <SelectField
                    label="Where they came from"
                    value={buyerSource}
                    onChange={(e) => setBuyerSource(e.target.value)}
                    options={LEAD_SOURCES.map((source) => ({ value: source, label: LEAD_SOURCE_LABELS[source] }))}
                  />
                </>
              )}
            </div>

            {/* Where they live and who they are.

                A watch leaves the building against a name typed into a box,
                and for a five-figure sale that is a note of what somebody
                said rather than a record of who they are. Both are asked for
                here because here is where they can be got: the person is in
                front of you and the document is in their hand. */}
            <p className="mb-3 mt-5 border-t border-line-subtle pt-4 text-caption font-semibold text-content-primary">
              Where they are
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField label="Address"
                value={buyerLine1} onChange={(e) => setBuyerLine1(e.target.value)} placeholder="Optional" />
              <TextField label="Address line 2"
                value={buyerLine2} onChange={(e) => setBuyerLine2(e.target.value)} placeholder="Optional" />
              <TextField label="City"
                value={buyerCity} onChange={(e) => setBuyerCity(e.target.value)} placeholder="Optional" />
              <TextField label="Postcode"
                value={buyerPostcode} onChange={(e) => setBuyerPostcode(e.target.value)} placeholder="Optional" />
            </div>

            <p className="mb-1 mt-5 border-t border-line-subtle pt-4 text-caption font-semibold text-content-primary">
              Identification
            </p>
            <p className="mb-3 text-caption text-content-secondary">
              Drop the card in and it fills these from the document. Recorded against
              the customer with today&rsquo;s date and your name.
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField label="Document" value={idKind}
                onChange={(e) => setIdKind(e.target.value)}
                placeholder="None seen"
                options={ID_DOCUMENT_KINDS.map((k) => ({ value: k, label: ID_DOCUMENT_KIND_LABELS[k] }))} />
              <TextField label="Number" autoComplete="off"
                value={idNumber} onChange={(e) => setIdNumber(e.target.value)} placeholder="Optional" />
              <TextField label="Issued by"
                value={idIssuer} onChange={(e) => setIdIssuer(e.target.value)} placeholder="Country or authority" />
              <TextField label="Expires" type="date"
                value={idExpires} onChange={(e) => setIdExpires(e.target.value)} />

              <div className="sm:col-span-2">
                <IdDocumentUpload
                  customerId={customerId || null}
                  kind={idKind || 'PASSPORT'}
                  staged={idFile}
                  onStage={readDocument}
                />
                {/* Under the upload, where somebody is already looking. */}
                {reading && (
                  <p className="mt-2 flex items-center gap-2 text-caption text-content-secondary">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    Reading the document&hellip;
                  </p>
                )}
                {!reading && readNote && (
                  <p className="mt-2 text-caption text-content-secondary">{readNote}</p>
                )}
              </div>
            </div>

            <p className="mt-3 text-caption text-content-secondary">
              They get a customer record with this sale already on it, so the next
              time they call you can see what they bought and what it made.
            </p>
          </div>
        )}

        {deals.length > 0 && (
          <div className="mt-4 rounded-md border border-teal-500/40 bg-teal-100/40 px-4 py-3">
            <p className="text-caption font-semibold text-content-accent">
              {deals.length === 1 ? 'There is a deal open against this watch' : 'There are deals open against this watch'}
            </p>
            <div className="mt-2 flex flex-col gap-2">
              {deals.map((deal) => (
                <label key={deal.id} className="flex cursor-pointer items-center gap-2.5 text-small text-content-primary">
                  <input
                    type="radio"
                    name="dealChoice"
                    checked={dealId === deal.id}
                    onChange={() => {
                      setDealId(deal.id)
                      if (deal.customerId) chooseCustomer(deal.customerId)
                    }}
                    className="h-4 w-4 accent-teal-500"
                  />
                  <span className="min-w-0 flex-1 truncate">{deal.title}</span>
                  <Chip tone="neutral">{deal.stage.replace('_', ' ').toLowerCase()}</Chip>
                </label>
              ))}
              <label className="flex cursor-pointer items-center gap-2.5 text-small text-content-secondary">
                <input
                  type="radio"
                  name="dealChoice"
                  checked={dealId === ''}
                  onChange={() => setDealId('')}
                  className="h-4 w-4 accent-teal-500"
                />
                This sale is not from any of them
              </label>
            </div>
            {dealId && (
              <p className="mt-2 text-caption text-content-accent">
                Recording the sale will mark that deal as won.
              </p>
            )}
          </div>
        )}
      </fieldset>

      {/* What is still outstanding. A sale is rarely one clean moment: money
          and the watch itself move on different days, and a ledger that cannot
          say which has happened is one somebody keeps a spreadsheet beside. */}
      <fieldset className="mt-5 border-t border-line-subtle pt-4">
        <legend className="mb-3 text-caption font-semibold text-content-secondary">
          Payment and delivery
        </legend>
        <div className="grid gap-4 sm:grid-cols-3">
          <SelectField
            label="Payment"
            value={paymentStatus}
            onChange={(e) => setPaymentStatus(e.target.value)}
            options={PAYMENT_STATUSES.map((status) => ({ value: status, label: PAYMENT_STATUS_LABELS[status] }))}
          />
          {(paymentStatus === 'DEPOSIT' || paymentStatus === 'PENDING') && (
            <TextField
              label="Deposit taken"
              prefix={moneyPrefix(BASE_CURRENCY)}
              inputMode="decimal"
              value={deposit}
              onChange={(e) => setDeposit(e.target.value)}
              error={errors.depositGbp}
            />
          )}
          <SelectField
            label="The watch itself"
            value={deliveryStatus}
            onChange={(e) => setDeliveryStatus(e.target.value)}
            options={DELIVERY_STATUSES.map((status) => ({ value: status, label: DELIVERY_STATUS_LABELS[status] }))}
          />
        </div>
      </fieldset>

      <div className="mt-4 flex items-center justify-between gap-4 rounded-md bg-teal-100 px-4 py-3" aria-live="polite">
        <span className="text-caption font-semibold text-content-accent">Profit on this sale</span>
        <span className="text-h3 font-extrabold tabular-nums text-content-accent">
          {projection ? `${signed(projection.profit)} · ${formatPct(projection.margin)}` : '—'}
        </span>
      </div>
    </Modal>
  )
}
