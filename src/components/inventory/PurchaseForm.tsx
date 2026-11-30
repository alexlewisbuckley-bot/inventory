'use client'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { FileText, Loader2 } from 'lucide-react'
import {
  Button, Card, CardBody, CardHeader, SegmentedField, SelectField, TextField, TextareaField,
  useToast,
} from '@/components/ui'
import { MoneyField } from '@/components/ui/MoneyField'
import { IdDocumentUpload, uploadIdDocument } from '@/components/crm/IdDocumentUpload'
import { recordPurchaseAction, suggestInvoiceNoAction } from '@/app/actions/purchases'
import {
  ID_DOCUMENT_KINDS, ID_DOCUMENT_KIND_LABELS, PAYMENT_METHOD_LABELS, needsBankDetails,
  type CurrencyCode, type IdDocumentKind, type PaymentMethod,
} from '@/lib/enums'

/**
 * Buying a watch from the person who owns it.
 *
 * One screen, in the order the conversation actually happens: who you are
 * buying from, what you are buying, what you are paying and how. A dealer
 * does this with the seller standing in front of them, so nothing here is
 * behind a second step — the form is long rather than deep, because a
 * wizard would mean the seller watching somebody click Next.
 *
 * The identity document is staged rather than uploaded, because there is
 * no customer to attach it to until the purchase is saved. That is exactly
 * the case `IdDocumentUpload` was built for, and the reason it already
 * takes an `onStage` callback.
 */
export function PurchaseForm() {
  const router = useRouter()
  const toast = useToast()
  const [saving, setSaving] = useState(false)
  const [fields, setFields] = useState<Record<string, string>>({})
  const [method, setMethod] = useState<PaymentMethod>('CASH')
  const [currency, setCurrency] = useState<CurrencyCode>('AED')
  const [amount, setAmount] = useState('')
  const [invoiceNo, setInvoiceNo] = useState('')
  const [idFile, setIdFile] = useState<File | null>(null)
  /*
   * A UAE Resident Identity Card is a residence permit, which is what the
   * example Alex sent is. Selectable, because a seller may hand over a
   * passport instead and filing it under the wrong kind makes it harder
   * to find later, not easier.
   */
  const [idKind, setIdKind] = useState<IdDocumentKind>('RESIDENCE_PERMIT')

  /*
   * The next number, fetched rather than guessed.
   *
   * Offered and editable: Alex is at 80 on a sequence kept in a folder of
   * Word documents, and a late entry has to be able to take a number out
   * of order without the box arguing about it.
   */
  useEffect(() => {
    let live = true
    suggestInvoiceNoAction()
      .then((next) => { if (live) setInvoiceNo((current) => current || next) })
      .catch(() => { /* The box simply stays empty and the server fills it. */ })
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
       * The ID follows the customer, now that there is one to attach it
       * to. Uploaded after the purchase rather than before, because a
       * document attached to a person who does not exist has nowhere to
       * go — and a failure here must not undo a purchase that happened.
       */
      if (idFile && state.customerId) {
        const sent = await uploadIdDocument(idFile, state.customerId, idKind)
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

  return (
    <form action={submit} className="flex flex-col gap-4">
      <Card>
        <CardHeader title="Who you are buying from" description="The invoice is made out to them, so this is what it prints." />
        <CardBody>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField name="firstName" label="First name" required error={fields.firstName} />
          <TextField name="lastName" label="Surname" required error={fields.lastName} />
          <TextField name="phone" label="Phone" inputMode="tel" />
          <TextField name="email" label="Email" type="email" />
          <TextField
            name="addressLine1"
            label="Home address"
            required
            error={fields.addressLine1}
            className="sm:col-span-2"
          />
          <TextField name="addressLine2" label="Address line 2" className="sm:col-span-2" />
          <TextField name="city" label="City" />
          <TextField name="country" label="Country" />
        </div>

        <div className="mt-4 border-t border-line-subtle pt-4">
          <SelectField
            label="Kind of identification"
            value={idKind}
            onChange={(event) => setIdKind(event.target.value as IdDocumentKind)}
            className="mb-3 sm:max-w-xs"
            options={ID_DOCUMENT_KINDS.map((kind) => ({
              value: kind, label: ID_DOCUMENT_KIND_LABELS[kind],
            }))}
          />
          <IdDocumentUpload
            customerId={null}
            kind={idKind}
            staged={idFile}
            onStage={setIdFile}
            disabled={saving}
          />
          <p className="mt-2 text-caption text-content-tertiary">
            Goes out with the invoice as one PDF. A JPEG, a PNG or a PDF can be
            placed inside it; a HEIC straight off an iPhone cannot, and the
            invoice will come out without it.
          </p>
        </div>
      </CardBody>
      </Card>

      <Card>
        <CardHeader title="What you are buying" />
        <CardBody>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField name="brand" label="Brand" defaultValue="Rolex" />
          <TextField name="model" label="Reference" required error={fields.model} />
          <TextField name="serial" label="Serial number" hint="What makes the invoice about this watch." />
          <TextField name="year" label="Year" inputMode="numeric" />
        </div>
      </CardBody>
      </Card>

      <Card>
        <CardHeader title="What you are paying" />
        <CardBody>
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

          {/*
            Only for a transfer, and only then.

            The attached template prints this block always, with the lines
            blank. Blank lines on a cash purchase invite the question "was
            this meant to be filled in?" — the one question a document
            handed over as evidence must never raise.
          */}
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
              <TextField name="bankIban" label="IBAN" error={fields.bankIban} />
              <TextField name="bankSwift" label="SWIFT / BIC" />
            </div>
          )}
        </div>
      </CardBody>
      </Card>

      <Card>
        <CardHeader title="The invoice" />
        <CardBody>
        <div className="grid gap-4 sm:grid-cols-2">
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
        <p className="mt-3 text-caption text-content-secondary">
          The watch goes straight into One Street Watches stock, owned by the
          house, under the VAT secondhand margin scheme.
        </p>
      </CardBody>
      </Card>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={saving}>
          {saving
            ? <Loader2 className="size-4 animate-spin" aria-hidden />
            : <FileText className="size-4" aria-hidden />}
          {saving ? 'Recording…' : 'Record it and make the invoice'}
        </Button>
      </div>
    </form>
  )
}
