'use client'
import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useToast } from '@/components/ui'
import { IdDocumentUpload, uploadIdDocument } from '@/components/crm/IdDocumentUpload'
import { fileIdentityAction } from '@/app/actions/customer-book'
import type { SellerReading } from '@/lib/purchase-reading'
import { ID_DOCUMENT_KIND_LABELS, type IdDocumentKind } from '@/lib/enums'

/**
 * The identity document that turned up afterwards.
 *
 * Alex: "it isn't seamless at all for recording and documenting both at
 * the time or after the sale."
 *
 * After was the half that could not be done at all. A purchase is
 * create-only, so a seller who handed their card over an hour later had
 * nowhere to put it: this page said "Not on file — the invoice will go
 * out without it" and offered nothing to do about it. A dealer buying
 * over the counter does not always get the card at the moment the watch
 * changes hands, and the invoice is reprinted from the record every time
 * it is opened — so a document filed an hour late still ends up on every
 * copy anybody issues from then on.
 *
 * One drop does all three things: files the document against the seller,
 * reads the numbers off it, and saves those onto their record where the
 * invoice looks for them.
 */
export function PurchaseIdentity({ customerId, sellerName }: {
  customerId: string
  sellerName: string
}) {
  const toast = useToast()
  const router = useRouter()
  const [busy, setBusy] = useState(false)

  const attach = async (file: File | null) => {
    if (!file) return
    setBusy(true)
    try {
      /*
       * Read first, because the reading says what kind of document this
       * is — and the document is filed under its kind. Filing it as a
       * passport and then learning it was an Emirates ID would leave the
       * label wrong on the one record that exists to be checked.
       */
      let seller: SellerReading | null = null
      try {
        const body = new FormData()
        body.set('files', file)
        const response = await fetch('/api/customers/read-id', { method: 'POST', body })
        const payload = await response.json() as { seller?: SellerReading | null }
        seller = payload.seller ?? null
      } catch {
        // A reading that fails is not a reason to lose the document.
      }

      const kind: IdDocumentKind = seller?.documentKind ?? 'PASSPORT'
      const attached = await uploadIdDocument(file, customerId, kind)
      if (!attached.ok) {
        toast.error('That document could not be filed', attached.error)
        return
      }

      /*
       * Then the numbers, onto blanks only. Their record is the
       * authority on what somebody has already confirmed.
       */
      if (seller?.idNumber || seller?.expiresOn || seller?.nationality) {
        await fileIdentityAction(customerId, {
          idKind: seller.documentKind,
          idNumber: seller.idNumber,
          idIssuer: seller.nationality,
          idExpiresOn: seller.expiresOn,
        })
      }

      toast.success(
        `Filed against ${sellerName}`,
        seller?.idNumber
          ? `${ID_DOCUMENT_KIND_LABELS[kind]} ${seller.idNumber}. It goes out behind every copy of the invoice from now on.`
          : 'It goes out behind every copy of the invoice from now on. Nothing could be read off it, so the number is still blank on their record.',
      )
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-1">
      <IdDocumentUpload customerId={null} kind="PASSPORT" staged={null} onStage={attach} />
      {busy && (
        <p className="mt-2 flex items-center gap-2 text-caption text-content-secondary">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          Reading and filing it&hellip;
        </p>
      )}
    </div>
  )
}
