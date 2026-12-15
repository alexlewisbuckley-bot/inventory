'use client'
import { useFormState, useFormStatus } from 'react-dom'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'
import { AlertCircle } from 'lucide-react'
import { Button, TextField, SelectField, TextareaField, Card, CardBody, CardFooter, ComboSelect, MoneyField, useToast, useCurrency } from '@/components/ui'
import { BrandField } from './BrandField'
import { ReadFromPhotos, type HeldPhoto } from './ReadFromPhotos'
import { downscaleImage } from '@/lib/downscale'
import type { IntakeReading } from '@/app/api/intake/read/route'
import { createWatchAction, updateWatchAction } from '@/app/actions/watches'
import { createSupplierInlineAction } from '@/app/actions/reference'
import { sellerDetailsAction } from '@/app/actions/customer-book'
import { splitName } from '@/lib/customer-matching'
import { ChevronDown } from 'lucide-react'
import type { ActionState } from '@/app/actions/auth'
import {
  accessoriesLabel, BASE_CURRENCY, CONDITIONS, CONDITION_LABELS, BOX_PAPERS, BOX_PAPERS_LABELS,
  DEFAULT_PRODUCT_TYPE, PRODUCT_TYPES, PRODUCT_TYPE_LABELS, PRODUCT_TYPE_NOUNS, referenceLabel,
  type CurrencyCode, type ProductType,
} from '@/lib/enums'
import { parseMoneyInput, toMajor } from '@/lib/money'
import { toBase } from '@/lib/currency'
import { toDateInput } from '@/lib/dates'

export interface Option { id: string; name: string }

export interface WatchFormValues {
  id?: string
  version?: number
  productType: ProductType
  brandId: string
  model: string
  serial: string
  year: string
  condition: string
  boxPapers: string
  supplierId: string
  /** TRADE buys from a business; RETAIL buys from a person over the counter. */
  sourceKind: 'TRADE' | 'RETAIL'
  sellerCustomerId: string
  sellerFirstName: string
  sellerLastName: string
  sellerEmail: string
  sellerPhone: string
  sellerAddressLine1: string
  sellerCity: string
  sellerCountry: string
  purchaseDate: string
  purchaseAmount: string
  purchaseCurrency: CurrencyCode
  estSaleAmount: string
  estSaleCurrency: CurrencyCode
  tradeAmount: string
  tradeCurrency: CurrencyCode
  modelName: string
  locationId: string
  ownerId: string
  caseSizeMm: string
  caseMaterial: string
  dial: string
  bracelet: string
  movement: string
  waterResistanceM: string
  description: string
  notes: string
}

const EMPTY: WatchFormValues = {
  productType: DEFAULT_PRODUCT_TYPE,
  brandId: '', model: '', serial: '', year: '',
  // Condition is genuinely unknown until somebody looks; box and papers is
  // not, because the shop buys full sets. The dropdown on the watch is one
  // click for the rest.
  condition: 'UNKNOWN', boxPapers: 'FULL_SET', supplierId: '',
  // Trade unless somebody says otherwise: most stock still comes from
  // dealers, and this is the answer that costs nobody an extra click.
  sourceKind: 'TRADE', sellerCustomerId: '',
  sellerFirstName: '', sellerLastName: '', sellerEmail: '', sellerPhone: '',
  sellerAddressLine1: '', sellerCity: '', sellerCountry: '',
  purchaseDate: toDateInput(new Date()),
  purchaseAmount: '', purchaseCurrency: BASE_CURRENCY,
  estSaleAmount: '', estSaleCurrency: BASE_CURRENCY,
  tradeAmount: '', tradeCurrency: BASE_CURRENCY,
  modelName: '',
  locationId: '', ownerId: '', notes: '',
  caseSizeMm: '', caseMaterial: '', dial: '', bracelet: '', movement: '',
  waterResistanceM: '', description: '',
}

/**
 * The reference field, named for what is being added.
 *
 * A watch has a manufacturer's reference and everybody quotes it; a handbag
 * has a model name. The field is the same one — the thing you would say to
 * identify the piece — so it stays one field and changes what it asks for.
 */
const REFERENCE_COPY: Record<ProductType, { hint: string; placeholder: string }> = {
  WATCH: {
    hint: 'The manufacturer’s reference, e.g. 126711CHNR.',
    placeholder: '126711CHNR',
  },
  JEWELLERY: {
    hint: 'What the piece is called, or its reference if it has one.',
    placeholder: 'Love bracelet, 18ct',
  },
  HANDBAG: {
    hint: 'The model and size, as the maker names it.',
    placeholder: 'Birkin 30',
  },
  ACCESSORY: {
    hint: 'What the item is, in the words you would use to ask for it.',
    placeholder: 'Cufflinks, onyx',
  },
  OTHER: {
    hint: 'What the item is, in the words you would use to ask for it.',
    placeholder: 'Describe the item',
  },
}

const INITIAL: ActionState = { ok: false }

/**
 * Create/edit form for a watch.
 *
 * The same component serves both modes so validation, layout and copy cannot
 * drift apart. In edit mode a hidden `version` field carries the optimistic
 * concurrency token read when the form was opened.
 */
export function WatchForm({
  mode, initial, brands, suppliers, customers = [], locations, owners = [], requestId,
  aiEnabled = false,
}: {
  mode: 'create' | 'edit'
  initial?: Partial<WatchFormValues>
  /** Set when intake is fulfilling a want: the action settles the request. */
  requestId?: string
  brands: Option[]
  suppliers: Option[]
  /** The book, for stock bought from a person rather than a business. */
  customers?: Option[]
  locations: Option[]
  owners?: Option[]
  /** Whether photographs can be read into the form. Off without an API key. */
  aiEnabled?: boolean
}) {
  const router = useRouter()
  const toast = useToast()
  const action = mode === 'create' ? createWatchAction : updateWatchAction
  const currency = useCurrency()
  const [state, formAction] = useFormState(action, INITIAL)
  const [values, setValues] = useState<WatchFormValues>({ ...EMPTY, ...initial })
  /** Held until the watch exists to own them. */
  const [photos, setPhotos] = useState<HeldPhoto[]>([])
  /*
   * Opened automatically when editing a record with something notable in here.
   *
   * Full set is not notable — it is what nearly every watch is, and now the
   * default, so counting it would open this section on every edit and the
   * fold would stop meaning anything. The exceptions still open it, which is
   * the whole point of opening it.
   */
  const [showOptional, setShowOptional] = useState(
    Boolean(initial && (
      (initial.condition && initial.condition !== 'UNKNOWN') ||
      (initial.boxPapers && initial.boxPapers !== 'UNKNOWN' && initial.boxPapers !== 'FULL_SET') ||
      initial.year
    )),
  )

  useEffect(() => {
    if (!state.ok) return
    void (async () => {
      // The photographs that filled this form in, filed against the watch
      // they describe. They could not be uploaded before now because the
      // watch did not exist to own them, and they are the pictures of this
      // piece — making somebody find the same two files again, on the
      // gallery, would be the whole saving given back.
      const attached = state.id ? await attachPhotos(state.id, photos) : null

      toast.success(
        mode === 'create'
          ? `${noun.charAt(0).toUpperCase()}${noun.slice(1)} added to stock`
          : 'Changes saved',
        attached === null || attached.failed === 0
          ? state.message
          : `${state.message ?? ''} ${attached.failed} of the photographs could not be attached — add them from the record.`.trim(),
      )
      router.push('/inventory')
    })()
    // Only fire on a successful submission.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.ok])

  const noun = PRODUCT_TYPE_NOUNS[values.productType]
  const reference = REFERENCE_COPY[values.productType]

  const set = (key: keyof WatchFormValues) => (
    event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>,
  ) => setValues((current) => ({ ...current, [key]: event.target.value }))

  const setField = (key: keyof WatchFormValues) => (value: string) =>
    setValues((current) => ({ ...current, [key]: value }))

  /**
   * What the photographs said, written into the form.
   *
   * Only over blanks. Somebody who typed the reference while the reading was
   * in flight has told us something a photograph has not, and having it
   * overwritten a second later by a machine is the behaviour that makes
   * people stop trusting the feature. A reading is a head start, not a
   * correction.
   */
  const applyReading = useCallback((reading: IntakeReading) => {
    setValues((current) => {
      const next: Record<string, string> = {}
      const fill = (key: keyof WatchFormValues, value: string | number | null) => {
        if (value === null || value === '') return
        if (String(current[key] ?? '').trim() !== '') return
        next[key] = String(value)
      }
      fill('brandId', reading.brandId)
      fill('model', reading.model)
      fill('serial', reading.serial)
      fill('modelName', reading.modelName)
      fill('year', reading.year)
      fill('dial', reading.dial)
      fill('caseMaterial', reading.caseMaterial)
      fill('bracelet', reading.bracelet)
      fill('caseSizeMm', reading.caseSizeMm)
      return { ...current, ...next }
    })
    // The fields below the fold are where most of a reading lands, and a
    // form that silently filled in six boxes somebody cannot see is worse
    // than one that filled in none.
    if (reading.year || reading.dial || reading.caseMaterial || reading.bracelet || reading.caseSizeMm) {
      setShowOptional(true)
    }
  }, [])


  /**
   * The three prices, sanity-checked as they are typed rather than rejected.
   *
   * Trade below cost is a loss somebody may be taking deliberately to clear a
   * piece, and trade above retail is almost always a typo — neither is the
   * form's business to forbid, but both are worth saying out loud while the
   * person who knows the answer is still looking at the field. Compared in
   * base units so three figures in three different currencies still compare.
   */
  const priceOrder = (() => {
    const { rates } = currency
    const base = (amount: string, code: CurrencyCode) => {
      const minor = parseMoneyInput(amount)
      return minor === null ? null : toBase(minor, code, rates)
    }
    const trade = base(values.tradeAmount, values.tradeCurrency)
    if (trade === null) return null
    const cost = base(values.purchaseAmount, values.purchaseCurrency)
    const retail = base(values.estSaleAmount, values.estSaleCurrency)
    if (retail !== null && trade > retail) return 'This is above the retail price — worth a second look.'
    if (cost !== null && trade < cost) return 'This is below what the watch cost.'
    return null
  })()

  return (
    <form action={formAction} noValidate>
      {requestId && <input type="hidden" name="requestId" value={requestId} />}
      {mode === 'edit' && (
        <>
          <input type="hidden" name="id" value={values.id ?? ''} />
          <input type="hidden" name="version" value={values.version ?? 1} />
        </>
      )}

      {/* Create only. An edit is a record that already answered these
          questions, and re-reading a photograph over it is a correction
          nobody asked for. */}
      {mode === 'create' && (
        <ReadFromPhotos enabled={aiEnabled} onReading={applyReading} onPhotos={setPhotos} />
      )}

      {state.message && !state.ok && (
        <div role="alert" className="mb-6 flex items-start gap-2 rounded-md border border-state-danger/30 bg-state-danger/8 px-4 py-3">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-state-danger" aria-hidden />
          <p className="text-small text-state-danger">{state.message}</p>
        </div>
      )}

      <Card>
        <CardBody className="grid gap-5 sm:grid-cols-2">
          {/* First, because it changes what the rest of the form asks for —
              and pre-set to Watch, because that is what nearly every intake
              is. Somebody adding a watch never has to touch it. */}
          <SelectField
            name="productType" label="Product type" className="sm:col-span-2"
            hint="Watch unless you change it — for the occasional piece of jewellery or handbag."
            value={values.productType}
            onChange={(event) => setValues((c) => ({ ...c, productType: event.target.value as ProductType }))}
            options={PRODUCT_TYPES.map((type) => ({ value: type, label: PRODUCT_TYPE_LABELS[type] }))}
            error={state.errors?.productType}
          />
          <BrandField
            options={brands}
            value={values.brandId}
            onChange={(v) => setValues((c) => ({ ...c, brandId: v }))}
            error={state.errors?.brandId}
          />
          <TextField
            name="model" label={referenceLabel(values.productType)} required
            value={values.model} onChange={set('model')}
            hint={reference.hint}
            placeholder={reference.placeholder} error={state.errors?.model}
          />
          {/*
            The name the piece is known by, as against its reference. A shop
            window headed "116518NG" is not what anybody calls a Daytona, and
            until now there was nowhere in this form to say so — the column
            existed, but only the seed ever filled it.
          */}
          <TextField
            name="modelName" label="Model"
            hint="What the piece is known as — shown to customers ahead of the reference."
            value={values.modelName} onChange={set('modelName')}
            placeholder="e.g. Daytona"
          />
          <TextField
            name="serial" label="Serial number"
            hint="Checked against existing stock to prevent duplicates."
            value={values.serial} onChange={set('serial')}
            error={state.errors?.serial}
          />
          {/*
            * Where it came from, which is not always a business.
            *
            * This field was only ever "Supplier", so a watch bought over
            * the counter from a member of the public could only be
            * recorded by inventing a supplier for the person — and the
            * list of businesses the firm buys from filled up with
            * customers. Alex: "we need to consider this the same way we
            * have the purchases tab and to have options for both supplier
            * (B2B) and also retail (B2C customers)."
            *
            * Two radios rather than a dropdown, because the choice
            * changes the field underneath it and a person should see that
            * before they commit to it rather than after.
            */}
          <div className="sm:col-span-2">
            <span className="mb-1.5 block text-small font-medium text-content-primary">
              Bought from
            </span>
            <div className="flex flex-wrap gap-2">
              {([
                { value: 'TRADE', label: 'A supplier', hint: 'Dealer or business' },
                { value: 'RETAIL', label: 'A customer', hint: 'Private seller, over the counter' },
              ] as const).map((option) => {
                const chosen = values.sourceKind === option.value
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setValues((c) => ({ ...c, sourceKind: option.value }))}
                    className={`flex-1 rounded-lg border px-3 py-2 text-left transition-colors ${
                      chosen
                        ? 'border-content-accent bg-surface-subtle'
                        : 'border-line-subtle hover:border-content-secondary'
                    }`}
                  >
                    <span className="block text-small font-bold text-content-primary">
                      {option.label}
                    </span>
                    <span className="block text-caption text-content-secondary">{option.hint}</span>
                  </button>
                )
              })}
            </div>
            <input type="hidden" name="sourceKind" value={values.sourceKind} />
          </div>

          {values.sourceKind === 'TRADE' ? (
            <ComboSelect
              name="supplierId" label="Supplier" required
              value={values.supplierId}
              onChange={(v) => setValues((c) => ({ ...c, supplierId: v }))}
              placeholder="Choose a supplier…"
              options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
              onCreate={async (label) => {
                const result = await createSupplierInlineAction(label)
                if (!result.ok || !result.id) { toast.error('Could not add supplier', result.message); return null }
                if (result.message) toast.success(result.message)
                return { value: result.id, label: result.name ?? label }
              }}
              createLabel="Add supplier"
              error={state.errors?.supplierId}
            />
          ) : (
            <ComboSelect
              name="sellerCustomerId" label="Customer" required
              value={values.sellerCustomerId}
              onChange={(v) => {
                /*
                 * Nobody chosen is not the same as nobody typed.
                 *
                 * Alex, having typed a name and pressed "Use this name":
                 * "this feature doesn't work." It genuinely did not, and
                 * this is the half that mattered. The create handler puts
                 * the typed name into `sellerFirstName` and
                 * `sellerLastName` and deliberately leaves the id empty —
                 * that empty id is how this form says "file them by name,
                 * the server will find or open the account". The picker
                 * then reports the new value, which is that same empty
                 * string, and this handler ran its "look the customer up
                 * and fill the boxes from their record" path against it:
                 * no record, no name, both boxes cleared. The name was
                 * gone a frame after it was typed, and with it the block
                 * of fields it would have appeared in.
                 */
                if (!v) {
                  setValues((c) => ({ ...c, sellerCustomerId: '' }))
                  return
                }
                const label = customers.find((c) => c.id === v)?.name ?? ''
                // The label carries the company after a separator; the
                // name fields want the person, not "Harley · Trend Sourcing".
                const person = label.split(' · ')[0]
                const split = splitName(person)
                setValues((c) => ({
                  ...c,
                  sellerCustomerId: v,
                  sellerFirstName: split.firstName,
                  sellerLastName: split.lastName,
                }))
                // What the book already holds, so the boxes below show
                // their phone and address rather than looking unfilled.
                {
                  void sellerDetailsAction(v).then((result) => {
                    if (!result.ok || !result.details) return
                    const d = result.details
                    setValues((c) => (c.sellerCustomerId !== v ? c : {
                      ...c,
                      sellerFirstName: d.firstName || c.sellerFirstName,
                      sellerLastName: d.lastName || c.sellerLastName,
                      sellerEmail: d.email,
                      sellerPhone: d.phone,
                      sellerAddressLine1: d.addressLine1,
                      sellerCity: d.city,
                      sellerCountry: d.country,
                    }))
                  })
                }
              }}
              placeholder="Search the customer book…"
              options={customers.map((c) => ({ value: c.id, label: c.name }))}
              onCreate={async (label) => {
                /*
                 * Typed, not created here.
                 *
                 * The name goes to the server, which files them through
                 * the same door as every other name in this system — so a
                 * returning seller joins the account they already have
                 * rather than opening a second one. Making a customer
                 * from this box would skip all of that.
                 */
                const split = splitName(label)
                setValues((c) => ({
                  ...c,
                  sellerCustomerId: '',
                  sellerFirstName: split.firstName,
                  sellerLastName: split.lastName,
                }))
                return { value: '', label }
              }}
              createLabel="Use this name"
              hint="Search for them, or type a name to add somebody new."
              error={state.errors?.sellerCustomerId}
            />
          )}

          {/*
            * What the business has to be able to say about them.
            *
            * Alex: "if customer is selected we should ask details like
            * first name, last name, phone number, email address, home
            * address etc ... keep it as short as possible but ensure we
            * retain critical information."
            *
            * So: the short list, and only once somebody is actually on
            * the form. An empty block sitting under an empty picker is
            * seven boxes asking to be filled about nobody.
            *
            * Picking an existing customer fills these from their record.
            * Anything typed into a box the record has nothing in is
            * written back; anything it already holds is left alone, which
            * is the same rule the purchase screen follows. A blank means
            * "not asked", never "no longer true".
            */}
          {values.sourceKind === 'RETAIL'
            && (values.sellerCustomerId || values.sellerFirstName || values.sellerLastName) && (
            <div className="rounded-lg border border-line-subtle bg-surface-subtle p-3 sm:col-span-2">
              <p className="mb-2 text-caption text-content-secondary">
                {values.sellerCustomerId
                  ? 'From the customer book. Anything blank here is saved against them.'
                  : 'New to the book. These are saved against them.'}
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <TextField
                  name="sellerFirstName" label="First name"
                  value={values.sellerFirstName} onChange={set('sellerFirstName')}
                  error={state.errors?.sellerFirstName}
                />
                <TextField
                  name="sellerLastName" label="Last name" required
                  value={values.sellerLastName} onChange={set('sellerLastName')}
                  error={state.errors?.sellerLastName}
                />
                <TextField
                  name="sellerPhone" label="Phone"
                  value={values.sellerPhone} onChange={set('sellerPhone')}
                  error={state.errors?.sellerPhone}
                />
                <TextField
                  name="sellerEmail" label="Email" type="email"
                  value={values.sellerEmail} onChange={set('sellerEmail')}
                  error={state.errors?.sellerEmail}
                />
                <TextField
                  name="sellerAddressLine1" label="Home address" className="sm:col-span-2"
                  value={values.sellerAddressLine1} onChange={set('sellerAddressLine1')}
                  error={state.errors?.sellerAddressLine1}
                />
                <TextField
                  name="sellerCity" label="City"
                  value={values.sellerCity} onChange={set('sellerCity')}
                  error={state.errors?.sellerCity}
                />
                <TextField
                  name="sellerCountry" label="Country"
                  value={values.sellerCountry} onChange={set('sellerCountry')}
                  error={state.errors?.sellerCountry}
                />
              </div>
            </div>
          )}
          <TextField
            name="purchaseDate" label="Date of purchase" type="date" required
            value={values.purchaseDate} onChange={set('purchaseDate')}
            error={state.errors?.purchaseDate}
          />
          <MoneyField
            label="Purchase price"
            required
            amountName="purchaseAmount"
            currencyName="purchaseCurrency"
            amount={values.purchaseAmount}
            currency={values.purchaseCurrency}
            onAmountChange={setField('purchaseAmount')}
            onCurrencyChange={(code: CurrencyCode) => setValues((c) => ({ ...c, purchaseCurrency: code }))}
            hint={values.sourceKind === 'RETAIL'
              ? 'The amount you actually agreed with the seller.'
              : 'The amount you actually agreed with the supplier.'}
            error={state.errors?.purchaseAmount}
          />
          {/* Between the two it sits between, so the three prices read in
              the order they rise and a trade price typed above retail is
              obvious on the page rather than in a report a week later. */}
          <MoneyField
            label="Trade price"
            amountName="tradeAmount"
            currencyName="tradeCurrency"
            amount={values.tradeAmount}
            currency={values.tradeCurrency}
            onAmountChange={setField('tradeAmount')}
            onCurrencyChange={(code: CurrencyCode) => setValues((c) => ({ ...c, tradeCurrency: code }))}
            hint={priceOrder ?? 'What another dealer pays. Leave blank if this one is not offered to the trade.'}
            error={state.errors?.tradeAmount}
          />
          <MoneyField
            label="Retail price"
            amountName="estSaleAmount"
            currencyName="estSaleCurrency"
            amount={values.estSaleAmount}
            currency={values.estSaleCurrency}
            onAmountChange={setField('estSaleAmount')}
            onCurrencyChange={(code: CurrencyCode) => setValues((c) => ({ ...c, estSaleCurrency: code }))}
            hint="Rounded up to the nearest AED 250. Leave blank and the watch is flagged as needing a price."
            error={state.errors?.estSaleAmount}
          />
          <SelectField
            name="locationId" label="Location" required
            value={values.locationId} onChange={set('locationId')}
            placeholder="Choose a location…"
            options={locations.map((l) => ({ value: l.id, label: l.name }))}
            error={state.errors?.locationId}
          />
          {/* Optional, unlike the location. Forcing a choice here would be
              answered by whoever is first in the list, and a wrong owner on a
              stock record is worse than an unanswered one. */}
          <SelectField
            name="ownerId" label="Owner"
            value={values.ownerId} onChange={set('ownerId')}
            placeholder="Not recorded yet"
            options={owners.map((o) => ({ value: o.id, label: o.name }))}
            hint="Whose watch this is. Can be set later."
            error={state.errors?.ownerId}
          />
          <TextareaField
            name="notes" label="Notes" className="sm:col-span-2"
            value={values.notes} onChange={set('notes')}
            placeholder="Condition detail, links, anything worth recording"
          />
        </CardBody>

        {/* Everything below is optional and can be filled in later from the
            watch record. Collapsed by default so the required path is short. */}
        <div className="border-t border-line-subtle">
          <button
            type="button"
            onClick={() => setShowOptional((v) => !v)}
            aria-expanded={showOptional}
            className="flex w-full items-center justify-between px-4 py-4 text-left sm:px-6"
          >
            <span>
              <span className="block text-body font-bold text-content-primary">Additional details</span>
              <span className="block text-caption text-content-secondary">
                Condition, {accessoriesLabel(values.productType).toLowerCase().replace('&', 'and')} and year — all optional, and editable later.
              </span>
            </span>
            <ChevronDown
              className={`h-4 w-4 shrink-0 text-content-secondary transition-transform ${showOptional ? 'rotate-180' : ''}`}
              aria-hidden
            />
          </button>

          {showOptional && (
            <div className="grid gap-5 px-4 pb-6 sm:grid-cols-2 sm:px-6">
              <SelectField
                name="condition" label="Condition"
                hint="Leave as “Not recorded” if you have not assessed it yet."
                value={values.condition} onChange={set('condition')}
                options={CONDITIONS.map((c) => ({ value: c, label: CONDITION_LABELS[c] }))}
              />
              <SelectField
                name="boxPapers" label={accessoriesLabel(values.productType)}
                value={values.boxPapers} onChange={set('boxPapers')}
                options={BOX_PAPERS.map((b) => ({ value: b, label: BOX_PAPERS_LABELS[b] }))}
              />
              <TextField
                name="year" label="Year" inputMode="numeric"
                value={values.year} onChange={set('year')}
                placeholder="e.g. 2021" error={state.errors?.year}
              />

              {/* The specification. This is what a reseller's customer reads,
                  and the reason their page could previously say nothing about
                  a watch beyond its reference and price. */}
              <p className="sm:col-span-2 -mb-1 text-caption font-bold uppercase tracking-wider text-content-secondary">
                Specification
              </p>
              <TextField
                name="caseSizeMm" label="Case size (mm)" inputMode="numeric"
                value={values.caseSizeMm} onChange={set('caseSizeMm')}
                placeholder="e.g. 41" error={state.errors?.caseSizeMm}
              />
              <TextField
                name="caseMaterial" label="Case material"
                value={values.caseMaterial} onChange={set('caseMaterial')}
                placeholder="e.g. Oystersteel"
              />
              <TextField
                name="dial" label="Dial"
                value={values.dial} onChange={set('dial')} placeholder="e.g. Black"
              />
              <TextField
                name="bracelet" label="Bracelet or strap"
                value={values.bracelet} onChange={set('bracelet')} placeholder="e.g. Oyster"
              />
              <TextField
                name="movement" label="Movement"
                value={values.movement} onChange={set('movement')} placeholder="e.g. Automatic"
              />
              <TextField
                name="waterResistanceM" label="Water resistance (m)" inputMode="numeric"
                value={values.waterResistanceM} onChange={set('waterResistanceM')}
                placeholder="e.g. 100" error={state.errors?.waterResistanceM}
              />
              <TextareaField
                name="description" label="Description" className="sm:col-span-2"
                value={values.description} onChange={set('description')}
                hint="Shown to customers on a reseller's page. Notes above stay internal."
                placeholder="A sentence or two about this particular piece."
              />
            </div>
          )}
        </div>
        {/*
          The way to save, kept on the screen.

          The form is 1,950 pixels tall on a phone, so adding a watch meant
          filling in twelve fields and then scrolling past all of them again
          to find the button — and a form whose ending you have to go
          looking for is one people abandon halfway. It sticks to the bottom
          of the card instead, which means the bottom of the screen for as
          long as there is form left below it, and settles into place at the
          end.

          The bottom bar's own height, plus whatever the phone reserves
          below that for its home indicator. Read from --bottom-bar rather
          than written out, because the selection bar on the stock list
          needs the same number and the two had already disagreed.
          Only below lg: above it the bar is hidden and the form fits.
        */}
        <CardFooter className="sticky bottom-[calc(var(--bottom-bar)+env(safe-area-inset-bottom))] z-10 bg-surface-raised lg:static">
          <Button type="button" variant="ghost" onClick={() => router.back()}>Cancel</Button>
          <SubmitButton mode={mode} noun={noun} />
        </CardFooter>
      </Card>
    </form>
  )
}

function SubmitButton({ mode, noun }: { mode: 'create' | 'edit'; noun: string }) {
  const { pending } = useFormStatus()
  return (
    <Button type="submit" loading={pending}>
      {mode === 'create' ? `Add ${noun} to stock` : 'Save changes'}
    </Button>
  )
}

export { toMajor }

/**
 * The photographs that filled the form in, filed against the new watch.
 *
 * Deliberately not fatal. The watch is in stock by the time this runs — that
 * is a fact, and a flaky upload must not unmake it or leave somebody staring
 * at a form that looks like it failed. What it can do is say how many did
 * not make it, so nobody discovers an empty gallery a week later.
 *
 * Each goes up at the gallery's own size, not the larger copy that was sent
 * to be read: the reading copy existed to make a serial legible and is of no
 * use once the serial has been read.
 */
async function attachPhotos(
  watchId: string,
  photos: HeldPhoto[],
): Promise<{ failed: number } | null> {
  if (photos.length === 0) return null

  let failed = 0
  for (const photo of photos) {
    try {
      const { file, width, height } = await downscaleImage(photo.file)
      const body = new FormData()
      body.set('file', file)
      body.set('watchId', watchId)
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
      body.set('width', String(width))
      body.set('height', String(height))
      const response = await fetch('/api/images/upload', { method: 'POST', body })
      if (!response.ok) failed += 1
    } catch {
      failed += 1
    }
  }
  return { failed }
}
