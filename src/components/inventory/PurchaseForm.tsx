'use client'
import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { BadgeCheck, CircleAlert, FileText, Loader2, Plus, Trash2 } from 'lucide-react'
import {
  Button, ComboSelect, SegmentedField, SelectField, TextField, TextareaField, useToast,
} from '@/components/ui'
import { IdDocumentUpload, uploadIdDocument } from '@/components/crm/IdDocumentUpload'
import { PurchaseIntake, type HeldFile } from './PurchaseIntake'
import type { SellerReading } from '@/lib/purchase-reading'
import type { WatchReading } from '@/server/services/watch-ai'
import { recordPurchaseAction, suggestInvoiceNoAction } from '@/app/actions/purchases'
import {
  EMIRATES, HOME_COUNTRY, HOME_EMIRATE, emiratesIdProblem, formatEmiratesId, isValidEmiratesId,
} from '@/lib/emirates-id'
import {
  ID_DOCUMENT_KINDS, ID_DOCUMENT_KIND_LABELS, PAYMENT_METHOD_LABELS,
  CURRENCIES, SELLER_KINDS, SELLER_KIND_LABELS, VAT_SCHEMES, VAT_SCHEME_LABELS,
  needsBankDetails,
  type CurrencyCode, type IdDocumentKind, type PaymentMethod, type SellerKind, type VatScheme,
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

/** One watch being bought, while it is still being typed. */
interface WatchRow {
  /** Stable across re-renders, so removing row two does not retype row three. */
  key: string
  brand: string
  model: string
  serial: string
  year: string
  amount: string
}

let rowCounter = 0
function blankRow(): WatchRow {
  rowCounter += 1
  return { key: `row-${rowCounter}`, brand: 'Rolex', model: '', serial: '', year: '', amount: '' }
}

export interface PurchaseFormProps {
  /** Every brand the book already knows, so nobody retypes "Rolex". */
  brands: Array<{ id: string; name: string }>
  /** The dealers the shop already buys from. Private sellers are not here. */
  suppliers: Array<{ id: string; name: string }>
}

export function PurchaseForm({ brands, suppliers }: PurchaseFormProps) {
  const router = useRouter()
  const toast = useToast()
  const [saving, setSaving] = useState(false)
  const [fields, setFields] = useState<Record<string, string>>({})

  const [method, setMethod] = useState<PaymentMethod>('CASH')
  const [currency, setCurrency] = useState<CurrencyCode>('AED')
  const [invoiceNo, setInvoiceNo] = useState('')
  /*
   * Which dealer, by id rather than by what somebody typed.
   *
   * Alex: "we have two ways we can purchase a watch — from a dealer,
   * supplier or other watch trader, or a retail customer ... the
   * functionality does not work well."
   *
   * This is the dealer half of that. A company purchase used to carry a
   * typed company name and nothing else, and the name was matched against
   * the supplier book on the way in — so "Chrono Hub" and "Chrono hub"
   * were two dealers, their stock and their balances split between them,
   * and nothing on the screen gave any sign of it. The same mistake the
   * private-seller side already fixed, left standing on the side that
   * does the volume.
   *
   * Empty means a dealer not on the book yet, whose typed name opens one.
   */
  const [supplierId, setSupplierId] = useState('')
  const [supplierName, setSupplierName] = useState('')

  const [sellerKind, setSellerKind] = useState<SellerKind>('INDIVIDUAL')
  const [selfBilled, setSelfBilled] = useState(true)
  const [vatScheme, setVatScheme] = useState<VatScheme>('MARGIN')

  /*
   * The watches, as rows.
   *
   * Alex: "if we're buying multiple watches not just 1", and a price per
   * watch rather than a total split — two watches on one invoice are
   * rarely worth the same, and a divided cost is an invented figure that
   * then follows each of them through every margin the business reports.
   */
  const [rows, setRows] = useState<WatchRow[]>([blankRow()])
  const setRow = (index: number, patch: Partial<WatchRow>) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)))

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
    /*
     * The watch goes on the first line, not into the flat record.
     *
     * This wrote `model`, `serial` and `year` into the same place the
     * seller's fields live, and nothing renders them there — the watch
     * fields moved onto the line rows when a purchase learned to carry
     * several watches, and this was left pointing at where they used to
     * be. So a photograph of the watch read the reference, the serial
     * and the year, said so in the panel, and filled in nothing.
     *
     * The first line, because that is the one a single-watch purchase
     * has and the one somebody photographing a watch is filling in.
     */
    const line: Partial<WatchRow> = {}
    const onLine = (field: keyof WatchRow, value: string | number | null) => {
      if (value === null || value === '') return
      /*
       * Never over a value somebody typed.
       *
       * The stock intake has always worked this way and says why: a
       * field somebody typed and watched get overwritten a second later
       * by a machine is the behaviour that makes people stop trusting
       * the feature. It matters more here now that a second photograph
       * can be read minutes after the first, with the reference already
       * corrected by hand in between.
       */
      if (String(rows[0]?.[field] ?? '').trim() !== '') return
      line[field] = String(value)
      filled.add(field)
    }
    onLine('model', watch.model)
    onLine('serial', watch.serial)
    onLine('year', watch.year)
    /*
     * Only a brand the book already keeps, which is the rule this had
     * before and still the right one: the picker offers the book's
     * brands and nothing else, so a maker it has never held would be a
     * value that is not among the options.
     */
    if (watch.brandId && watch.brand) onLine('brand', watch.brand)
    if (Object.keys(line).length > 0) setRow(0, line)

    if (seller.documentKind) { setIdKind(seller.documentKind); filled.add('idKind') }
    if (seller.idNumber) { setIdNumber(seller.idNumber); filled.add('idNumber') }
    /*
     * Added to, not replaced.
     *
     * A second photograph read later fills different fields, and
     * replacing the set would take the "Read from the photograph" note
     * off everything the first one settled — so the ID's fields would
     * silently stop being marked the moment the watch was photographed.
     */
    setFromPhoto((current) => new Set([...current, ...filled]))
  }

  const company = sellerKind === 'COMPANY'
  const emiratesId = !company && idKind === 'EMIRATES_ID'

  /*
   * The scheme follows the kind until somebody says otherwise.
   *
   * A private individual cannot charge VAT, so margin is the only honest
   * answer; a registered company usually can. Changed rather than forced,
   * because Alex asked to pick — this only moves the starting point.
   */
  function chooseSeller(kind: SellerKind) {
    setSellerKind(kind)
    setVatScheme(kind === 'COMPANY' ? 'STANDARD' : 'MARGIN')
    // A company usually sends its own invoice; a person has none to send.
    setSelfBilled(kind !== 'COMPANY')
  }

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
      /*
       * Against the first watch on the purchase.
       *
       * A photograph cannot say which of three watches it is of, and
       * guessing would scatter one watch's pictures across three records.
       * The first is where somebody will look for them, and moving one
       * afterwards is a drag in the gallery.
       */
      const firstWatch = state.watchIds?.[0]
      if (forTheWatch.length > 0 && firstWatch) {
        for (const photo of forTheWatch) {
          const body = new FormData()
          body.set('file', photo.file)
          body.set('watchId', firstWatch)
          body.set('kind', photo.kind)
          /*
           * Dropped here to be read, so never public.
           *
           * Alex, with a storefront page showing a phone snap of a watch in
           * its box beside its warranty card: "these images scanned dont
           * make themselves shown on website at any costs". A scanning
           * photograph contains a watch and is classified WATCH quite
           * correctly, so the kind could never hold this line.
           */
          body.set('origin', 'SCAN')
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
      } else if (selfBilled && !company) {
        /*
         * Said out loud, because losing it silently is how it was lost.
         *
         * Alex photographed an identity document, the purchase saved,
         * and the invoice went out saying "Not on file" — with nothing
         * anywhere having mentioned it. A self-billing invoice exists to
         * show who the watch was bought from; going out without the
         * document is the one outcome this feature must never reach
         * quietly.
         *
         * Not a refusal: the purchase happened and the money moved, and
         * refusing to record it because a photograph is missing would be
         * worse. It is a sentence telling somebody what is still owed.
         */
        toast.error(
          'The purchase is saved, but there is no ID on file',
          identity
            ? 'The seller has no customer record yet — add the ID on their record.'
            : 'Tag the photograph as ID above, or add one on the seller’s record,'
              + ' then open the invoice again.',
        )
      }

      toast.success(
        state.stockNos?.length === 1 ? `Stock ${state.stockNos[0]} is in` : 'They are in',
        state.message,
      )
      router.push(`/purchases/${state.purchaseId}`)
      router.refresh()
    } finally {
      setSaving(false)
    }
  }

  const transfer = needsBankDetails(method)
  /*
   * What the whole purchase comes to, added here as the form adds it.
   *
   * The server adds the same lines again rather than trusting this
   * number — a total posted from a browser is a figure anybody can
   * change, and the one that matters is the one the lines come to.
   */
  const payable = rows.reduce(
    (sum, row) => sum + Math.round((Number(row.amount.replace(/[^0-9.]/g, '')) || 0) * 100),
    0,
  )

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
      <Section title="Who you are buying from">
        <SegmentedField
          name="sellerKind"
          value={sellerKind}
          onChange={chooseSeller}
          options={SELLER_KINDS.map((kind) => ({ value: kind, label: SELLER_KIND_LABELS[kind] }))}
        />
      </Section>

      <Section
        title={company ? 'The company' : 'Identification'}
        hint={company ? undefined : 'Goes out with the invoice as one PDF.'}
      >
        {company ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <input type="hidden" name="companyName" value={supplierName} />
            <ComboSelect
              name="supplierId"
              label="Which dealer"
              required
              className="sm:col-span-2"
              value={supplierId}
              onChange={(value) => {
                setSupplierId(value)
                setSupplierName(suppliers.find((s) => s.id === value)?.name ?? '')
              }}
              placeholder="Search the suppliers you buy from…"
              options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
              onCreate={async (label) => {
                /*
                 * Named, not created here. The name goes to the server,
                 * which opens the supplier through the same door as every
                 * other — so a dealer already on the book joins their own
                 * row rather than getting a second one.
                 */
                setSupplierId('')
                setSupplierName(label)
                return { value: '', label }
              }}
              createLabel="Buy from"
              hint="Search for them, or type a name to add a dealer who is new."
              error={fields.companyName}
            />
            <TextField name="tradeLicence" label="Trade licence no." />
            <TextField name="taxNumber" label="TRN" hint="If they are registered for VAT." />
          </div>
        ) : (
        <>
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
        </>
        )}
      </Section>

      <Section
        title={company ? 'Who signs for them' : 'Their details'}
        hint={company
          ? 'The person you are dealing with, and where to send the money.'
          : 'The invoice is made out to them.'}
      >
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

      <Section
        title={rows.length === 1 ? 'The watch' : `The watches (${rows.length})`}
        hint="Each one priced on its own."
      >
        <div className="flex flex-col gap-4">
          {rows.map((row, index) => (
            <div
              key={row.key}
              className="grid gap-4 rounded-md border border-line-subtle p-3 sm:grid-cols-2"
            >
              <div className="flex items-center justify-between sm:col-span-2">
                <p className="text-caption font-semibold text-content-secondary">
                  Watch {index + 1}
                </p>
                {rows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setRows((current) => current.filter((_, i) => i !== index))}
                    className="inline-flex items-center gap-1 text-caption text-content-secondary hover:text-content-primary"
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                    Remove
                  </button>
                )}
              </div>

              <ComboSelect
                name={`watches[${index}].brand`}
                label="Brand"
                value={row.brand}
                onChange={(value) => setRow(index, { brand: value })}
                options={brands.map((brand) => ({ value: brand.name, label: brand.name }))}
                placeholder="Choose a brand"
              />
              <TextField
                name={`watches[${index}].model`}
                label="Reference"
                required
                value={row.model}
                onChange={(event) => setRow(index, { model: event.target.value })}
                placeholder="126710BLRO"
                hint={index === 0 ? photoHint('model') : undefined}
              />
              <TextField
                name={`watches[${index}].serial`}
                label="Serial number"
                value={row.serial}
                onChange={(event) => setRow(index, { serial: event.target.value })}
                hint={index === 0 ? photoHint('serial') : undefined}
              />
              <div className="grid grid-cols-2 gap-4">
                <TextField
                  name={`watches[${index}].year`}
                  label="Year"
                  inputMode="numeric"
                  value={row.year}
                  onChange={(event) => setRow(index, { year: event.target.value })}
                />
                <TextField
                  name={`watches[${index}].amount`}
                  label="Price"
                  required
                  inputMode="decimal"
                  value={row.amount}
                  onChange={(event) => setRow(index, { amount: event.target.value })}
                />
              </div>
            </div>
          ))}

          <div>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setRows((current) => [...current, blankRow()])}
            >
              <Plus className="size-4" aria-hidden />
              Another watch
            </Button>
          </div>
        </div>
      </Section>

      <Section title="What you are paying">
        <div className="flex flex-col gap-4">
          {/*
            The total is the lines, added up.

            There was a box here asking for one amount, left over from
            when a purchase was one watch. With a price against each
            watch it is a second, contradictable answer to a question
            already answered — and the version that disagreed would be
            the one on the invoice.
          */}
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField
              name="currency"
              label="Currency"
              value={currency}
              onChange={(event) => setCurrency(event.target.value as CurrencyCode)}
              options={CURRENCIES.map((code) => ({ value: code, label: code }))}
            />
            <div className="flex flex-col justify-end">
              <p className="text-caption text-content-secondary">
                {rows.length === 1 ? 'Total' : `Total of ${rows.length} watches`}
              </p>
              <p className="text-body font-bold tabular-nums text-content-primary">
                {payable > 0 ? formatCurrency(payable, currency) : '—'}
              </p>
            </div>
          </div>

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
        <div className="mb-4 grid gap-4 sm:grid-cols-2">
          <SelectField
            name="vatScheme"
            label="VAT treatment"
            value={vatScheme}
            onChange={(event) => setVatScheme(event.target.value as VatScheme)}
            options={VAT_SCHEMES.map((scheme) => ({
              value: scheme, label: VAT_SCHEME_LABELS[scheme],
            }))}
            hint="Printed on the face of the invoice."
          />
          {/*
            Who wrote the document.

            A person has nothing to invoice us on, so we self-bill. A
            company usually sends its own, and issuing a second one for
            the same transaction is how a purchase gets counted twice.
          */}
          <SelectField
            name="selfBilled"
            label="The invoice is"
            value={selfBilled ? 'true' : 'false'}
            onChange={(event) => setSelfBilled(event.target.value === 'true')}
            options={[
              { value: 'true', label: 'Ours — we self-bill them' },
              { value: 'false', label: 'Theirs — they invoiced us' },
            ]}
          />
        </div>

        {!selfBilled && (
          <TextField
            name="supplierInvoiceNo"
            label="Their invoice number"
            required
            error={fields.supplierInvoiceNo}
            hint="Quoted, not issued — our own sequence is untouched."
            className="mb-4"
          />
        )}

        <div className={cn('grid grid-cols-2 gap-4', !selfBilled && 'hidden')}>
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
            {payable > 0 ? formatCurrency(payable, currency) : '—'}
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
