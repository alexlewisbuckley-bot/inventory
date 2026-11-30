'use client'
import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { BadgeCheck, CircleAlert, FileText, Loader2 } from 'lucide-react'
import {
  Button, ComboSelect, SegmentedField, SelectField, TextField, TextareaField, useToast,
} from '@/components/ui'
import { MoneyField } from '@/components/ui/MoneyField'
import { IdDocumentUpload, uploadIdDocument } from '@/components/crm/IdDocumentUpload'
import { PurchaseIntake, type HeldFile } from './PurchaseIntake'
import type { SellerReading } from '@/lib/purchase-reading'
import type { WatchReading } from '@/server/services/watch-ai'
import { recordPurchaseAction, suggestInvoiceNoAction } from '@/app/actions/purchases'
import {
  EMIRATES, HOME_COUNTRY, HOME_EMIRATE, emiratesIdProblem, formatEmiratesId, isValidEmiratesId,
} from '@/lib/emirates-id'
import {
  ID_DOCUMENT_KINDS, ID_DOCUMENT_KIND_LABELS, PAYMENT_METHOD_LABELS, needsBankDetails,
  type CurrencyCode, type IdDocumentKind, type PaymentMethod,
} from '@/lib/enums'
import { formatCurrency } from '@/lib/currency'
import { cn } from '@/lib/cn'

/**
 * Buying a watch from the person who owns it.
 *
 * Built around the Emirates ID, because that is what is actually on the
 * counter. Alex: "most customers will be UAE residents and Emirates ID
 * will be the main information ... it also looks very clunky and could be
 * slicker."
 *
 * Both halves of that are the same problem. The first version asked for
 * twenty-odd fields in four identical boxes, every one of them blank and
 * equally weighted, so the card in the dealer's hand — which carries the
 * name, the number, the nationality and the expiry — was worth nothing to
 * the screen. Now the document leads, the answers it settles are filled or
 * checked against it, and everything the business already knows is already
 * chosen: the country, the emirate, the currency.
 *
 * Sections rather than cards. Four bordered boxes stacked down a phone is
 * four times the chrome and no more structure than a heading and a rule,
 * and it is what made this read as a form to be endured rather than a
 * conversation to be had.
 */

export interface PurchaseFormProps {
  /** Every brand the book already knows, so nobody retypes "Rolex". */
  brands: Array<{ id: string; name: string }>
}

export function PurchaseForm({ brands }: PurchaseFormProps) {
  const router = useRouter()
  const toast = useToast()
  const [saving, setSaving] = useState(false)
  const [fields, setFields] = useState<Record<string, string>>({})

  const [method, setMethod] = useState<PaymentMethod>('CASH')
  const [currency, setCurrency] = useState<CurrencyCode>('AED')
  const [amount, setAmount] = useState('')
  const [invoiceNo, setInvoiceNo] = useState('')
  const [brand, setBrand] = useState('Rolex')

  const [idFile, setIdFile] = useState<File | null>(null)
  const [idKind, setIdKind] = useState<IdDocumentKind>('EMIRATES_ID')
  const [idNumber, setIdNumber] = useState('')

  /*
   * The fields the documents can answer, held here so a reading can fill
   * them. Uncontrolled would have been less code and would also have made
   * "fill this in from the photograph" impossible, which is the feature.
   */
  const [read, setRead] = useState<Record<string, string>>({})
  const [photos, setPhotos] = useState<HeldFile[]>([])
  const set = (field: string, value: string) =>
    setRead((current) => ({ ...current, [field]: value }))

  /*
   * What the photographs filled in, so the form can say so.
   *
   * A field the machine wrote and a field somebody typed look identical
   * once they are both text in a box, and they are not the same thing:
   * one has been checked by a person and one is waiting to be.
   */
  const [fromPhoto, setFromPhoto] = useState<Set<string>>(new Set())

  /*
   * Say which boxes the photographs filled in.
   *
   * A field the machine wrote and a field somebody typed look identical
   * once both are text in a box, and they are not the same thing: one has
   * been checked by a person and one is waiting to be. The note sits under
   * the field, where somebody comparing it against the document in their
   * hand is already looking.
   */
  const photoHint = (field: string, otherwise?: string) =>
    (fromPhoto.has(field) ? 'Read from the photograph' : otherwise)

  function absorb(watch: WatchReading & { brandId: string | null }, seller: SellerReading) {
    const filled = new Set<string>()
    const fill = (field: string, value: string | number | null) => {
      if (value === null || value === '') return
      set(field, String(value))
      filled.add(field)
    }

    fill('firstName', seller.firstName)
    fill('lastName', seller.lastName)
    fill('idIssuer', seller.nationality)
    fill('idExpiresOn', seller.expiresOn)
    fill('model', watch.model)
    fill('serial', watch.serial)
    fill('year', watch.year)

    if (seller.documentKind) { setIdKind(seller.documentKind); filled.add('idKind') }
    if (seller.idNumber) { setIdNumber(seller.idNumber); filled.add('idNumber') }
    // Only a brand the book already keeps. A maker it has never held is
    // left for the person to add deliberately, as the stock intake does.
    if (watch.brandId && watch.brand) { setBrand(watch.brand); filled.add('brand') }

    setFromPhoto(filled)
  }

  const emiratesId = idKind === 'EMIRATES_ID'

  /*
   * What the number says about itself, as it is typed.
   *
   * Checked here as well as on the server because the person who can fix
   * a mistyped ID is the one holding the card, and they are holding it
   * now. The server still refuses it — a browser check is a courtesy, not
   * a rule.
   */
  const idProblem = useMemo(
    () => (emiratesId ? emiratesIdProblem(idNumber) : null),
    [emiratesId, idNumber],
  )
  const idLooksRight = emiratesId && isValidEmiratesId(idNumber)

  useEffect(() => {
    let live = true
    suggestInvoiceNoAction()
      .then((next) => { if (live) setInvoiceNo((current) => current || next) })
      .catch(() => { /* The box stays empty and the server fills it. */ })
    return () => { live = false }
  }, [])

  async function submit(form: FormData) {
    setSaving(true)
    setFields({})
    try {
      const state = await recordPurchaseAction(form)
      if (!state.ok) {
        setFields(state.fields ?? {})
        toast.error('The purchase was not recorded', state.message)
        return
      }

      /*
        The photographs follow the watch, now that there is one.
        
        After the purchase rather than before, because a photograph
        attached to a watch that does not exist has nowhere to go — and a
        failure here must not undo a purchase that happened.
       */
      const forTheWatch = photos.filter((photo) => photo.kind !== 'DOCUMENT')
      if (forTheWatch.length > 0 && state.watchId) {
        for (const photo of forTheWatch) {
          const body = new FormData()
          body.set('file', photo.file)
          body.set('watchId', state.watchId)
          body.set('kind', photo.kind)
          await fetch('/api/images/upload', { method: 'POST', body }).catch(() => null)
        }
      }

      /*
        And the identity document follows the seller.

        Whichever came first: one dropped on the zone above and tagged
        DOCUMENT, or one attached by hand below. The dropped one wins,
        because it is the one the reading was taken from.
       */
      const dropped = photos.find((photo) => photo.kind === 'DOCUMENT')
      const identity = dropped?.file ?? idFile
      if (identity && state.customerId) {
        const sent = await uploadIdDocument(identity, state.customerId, idKind)
        if (!sent.ok) {
          toast.error(
            'The purchase is saved, but the ID did not upload',
            'Add it on the seller’s record, then open the invoice again.',
          )
        }
      }

      toast.success(`Stock ${state.stockNo} is in`, state.message)
      router.push(`/purchases/${state.purchaseId}`)
      router.refresh()
    } finally {
      setSaving(false)
    }
  }

  const transfer = needsBankDetails(method)
  const payable = Number(amount.replace(/[^0-9.]/g, '')) || 0

  return (
    <form action={submit} className="flex flex-col gap-8 pb-28 lg:pb-8">
      {/*
        Everything on the counter, first.

        Alex: "lead with drag and drop for ID & Watch & Card images that
        identify everything that is needed." The three documents between
        them carry the seller, their ID number, the reference and the
        serial — and the serial and the ID number are the two fields
        nobody can check afterwards, which is exactly why transcribing
        them by eye is the wrong way round.

        It fills the form and stops. Nothing below is locked, and every
        box it wrote says so underneath.
      */}
      <PurchaseIntake onRead={absorb} onFiles={setPhotos} />

      {/*
        The document, first.

        It is the one thing physically present at the moment of purchase,
        and everything below is either read off it or checked against it.
        Putting the name fields first — as the original did — asks somebody
        to type what they are holding before the screen has acknowledged
        they are holding anything.
      */}
      <Section
        title="Identification"
        hint="Goes out with the invoice as one PDF."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label="Document"
            value={idKind}
            onChange={(event) => setIdKind(event.target.value as IdDocumentKind)}
            options={ID_DOCUMENT_KINDS.map((kind) => ({
              value: kind, label: ID_DOCUMENT_KIND_LABELS[kind],
            }))}
          />
          <input type="hidden" name="idKind" value={idKind} />

          <TextField
            name="idNumber"
            label={emiratesId ? 'Emirates ID number' : 'Document number'}
            value={idNumber}
            // Grouped as the card groups it, so somebody checking the
            // screen against the document compares like with like.
            onChange={(event) => setIdNumber(
              emiratesId ? formatEmiratesId(event.target.value) : event.target.value,
            )}
            placeholder={emiratesId ? '784-0000-0000000-0' : ''}
            inputMode={emiratesId ? 'numeric' : 'text'}
            error={fields.idNumber}
          />

          {/*
            Said out loud, both ways.

            Fifteen digits that fail their own check digit almost always
            mean two were swapped on the way across from the card — so the
            instruction is to read it again, not "enter a valid ID". And a
            number that checks out says so, because a dealer who has just
            typed fifteen digits wants to know they are done.
          */}
          {(idProblem || idLooksRight) && (
            <p className={cn(
              'flex items-start gap-1.5 text-caption sm:col-span-2',
              idProblem ? 'text-content-warning' : 'text-content-secondary',
            )}>
              {idProblem
                ? <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                : <BadgeCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />}
              {idProblem ?? 'That number checks out.'}
            </p>
          )}

          {/*
            Paired at every width, not only from 640px.

            Both are short answers, and on a phone a full row each is two
            scrolls to say "2028" and "United Kingdom". The house default
            of stacking below sm is right for an address line and wrong
            for these.
          */}
          <div className="grid grid-cols-2 gap-4 sm:col-span-2">
            <TextField name="idExpiresOn"
            value={read.idExpiresOn ?? ''}
            onChange={(event) => set('idExpiresOn', event.target.value)}
            hint={photoHint('idExpiresOn')} label="Expires" type="date" />
            <TextField name="idIssuer"
            value={read.idIssuer ?? ''}
            onChange={(event) => set('idIssuer', event.target.value)}
            hint={photoHint('idIssuer')} label="Nationality" placeholder="United Kingdom" />
          </div>
        </div>

        <div className="mt-4">
          <IdDocumentUpload
            customerId={null}
            kind={idKind}
            staged={idFile}
            onStage={setIdFile}
            disabled={saving}
          />
          <p className="mt-2 text-caption text-content-tertiary">
            JPEG, PNG or PDF go inside the invoice. A HEIC off an iPhone cannot.
          </p>
        </div>
      </Section>

      <Section title="Who you are buying from" hint="The invoice is made out to them.">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField name="firstName"
            value={read.firstName ?? ''}
            onChange={(event) => set('firstName', event.target.value)}
            hint={photoHint('firstName')} label="First name" required error={fields.firstName} />
          <TextField name="lastName"
            value={read.lastName ?? ''}
            onChange={(event) => set('lastName', event.target.value)}
            hint={photoHint('lastName')} label="Surname" required error={fields.lastName} />
          <TextField name="phone" label="Phone" inputMode="tel" placeholder="+971" />
          <TextField name="email" label="Email" type="email" />
          <TextField
            name="addressLine1"
            label="Home address"
            required
            error={fields.addressLine1}
            className="sm:col-span-2"
          />
          {/*
            The emirate, from the seven. Free text gave "dubai", "DXB" and
            "Dubai, UAE" for one place, which is three rows in any report
            that ever groups by it.
          */}
          <SelectField
            name="city"
            label="Emirate"
            defaultValue={HOME_EMIRATE}
            options={EMIRATES.map((emirate) => ({ value: emirate, label: emirate }))}
          />
          <TextField name="country" label="Country" defaultValue={HOME_COUNTRY} />
        </div>
      </Section>

      <Section title="The watch">
        <div className="grid gap-4 sm:grid-cols-2">
          <ComboSelect
            name="brand"
            label="Brand"
            value={brand}
            onChange={setBrand}
            options={brands.map((row) => ({ value: row.name, label: row.name }))}
            placeholder="Choose a brand"
          />
          <TextField name="model"
            value={read.model ?? ''}
            onChange={(event) => set('model', event.target.value)}
            hint={photoHint('model')} label="Reference" required error={fields.model} placeholder="126710BLRO" />
          <TextField
            name="serial"
            value={read.serial ?? ''}
            onChange={(event) => set('serial', event.target.value)}
            hint={photoHint('serial', 'What makes the invoice about this watch rather than this model.')}
            label="Serial number"
          />
          <TextField name="year"
            value={read.year ?? ''}
            onChange={(event) => set('year', event.target.value)}
            hint={photoHint('year')} label="Year" inputMode="numeric" />
        </div>
      </Section>

      <Section title="What you are paying">
        <div className="flex flex-col gap-4">
          <MoneyField
            label="Purchase amount"
            amountName="amount"
            currencyName="currency"
            amount={amount}
            currency={currency}
            onAmountChange={setAmount}
            onCurrencyChange={setCurrency}
            required
            error={fields.amount}
          />

          <SegmentedField
            name="paymentMethod"
            label="How they were paid"
            value={method}
            onChange={setMethod}
            options={[
              { value: 'CASH', label: PAYMENT_METHOD_LABELS.CASH },
              { value: 'BANK_TRANSFER', label: PAYMENT_METHOD_LABELS.BANK_TRANSFER },
              { value: 'USDT', label: PAYMENT_METHOD_LABELS.USDT },
            ]}
          />

          {transfer && (
            <div className="grid gap-4 rounded-md border border-line-subtle bg-surface-subtle p-3 sm:grid-cols-2">
              <TextField
                name="bankAccountName"
                label="Account name"
                required
                error={fields.bankAccountName}
              />
              <TextField name="bankName" label="Bank name" />
              <TextField name="bankAccountNumber" label="Account number" />
              <TextField name="bankIban" label="IBAN" error={fields.bankIban} placeholder="AE…" />
              <TextField name="bankSwift" label="SWIFT / BIC" />
            </div>
          )}
        </div>
      </Section>

      <Section title="The invoice">
        <div className="grid grid-cols-2 gap-4">
          <TextField
            name="invoiceNo"
            label="Invoice number"
            value={invoiceNo}
            onChange={(event) => setInvoiceNo(event.target.value)}
            hint="The next in sequence. Change it if this one is going in late."
            error={fields.invoiceNo}
          />
          <TextField
            name="invoiceDate"
            label="Date of invoice"
            type="date"
            defaultValue={new Date().toISOString().slice(0, 10)}
          />
        </div>
        <TextareaField name="notes" label="Notes" rows={2} className="mt-4" />
      </Section>

      {/*
        The figure you are committing to, where your thumb already is.

        Sticky above the bottom bar on a phone and static on a desk. The
        original put Save at the end of a long scroll with the amount four
        sections above it, so the last thing on screen before committing
        two hundred thousand dirhams was a notes box.
      */}
      <div
        className={cn(
          'fixed inset-x-0 bottom-[calc(var(--bottom-bar)+env(safe-area-inset-bottom))] z-30',
          'flex items-center gap-3 border-t border-line-subtle bg-surface-raised px-4 py-3',
          'lg:static lg:border-0 lg:bg-transparent lg:px-0',
        )}
      >
        <div className="min-w-0 flex-1 lg:flex-none">
          <p className="text-caption text-content-secondary">Paying</p>
          <p className="truncate text-body font-bold tabular-nums text-content-primary">
            {payable > 0 ? formatCurrency(Math.round(payable * 100), currency) : '—'}
          </p>
        </div>
        <Button type="submit" disabled={saving} className="shrink-0">
          {saving
            ? <Loader2 className="size-4 animate-spin" aria-hidden />
            : <FileText className="size-4" aria-hidden />}
          {saving ? 'Recording…' : 'Record it'}
        </Button>
      </div>
    </form>
  )
}

/**
 * A heading, a rule, and the fields under it.
 *
 * What four bordered cards were doing, with none of the chrome. On a
 * phone a border costs two pixels of width and a rounded corner on every
 * side of every group, and it buys nothing a heading does not.
 */
function Section({ title, hint, children }: {
  title: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line-subtle pb-2">
        <h2 className="text-body font-bold text-content-primary">{title}</h2>
        {hint && <p className="text-caption text-content-secondary">{hint}</p>}
      </div>
      {children}
    </section>
  )
}
