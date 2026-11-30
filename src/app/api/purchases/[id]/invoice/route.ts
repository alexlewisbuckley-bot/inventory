import { type NextRequest } from 'next/server'
import { and, desc, eq, isNull } from 'drizzle-orm'
import { getSessionUser } from '@/server/auth/session'
import { db } from '@/server/db/client'
import { supplierDocuments } from '@/server/db/schema'
import { purchaseForInvoice } from '@/server/services/purchase-service'
import { buildPurchaseInvoice } from '@/server/services/purchase-invoice-pdf'
import { recordAudit } from '@/server/services/audit'
import { can } from '@/lib/permissions'
import { NotFoundError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import type { PaymentMethod } from '@/lib/enums'

export const dynamic = 'force-dynamic'

/**
 * The customer's copy: the self-billing invoice with their ID behind it.
 *
 * Built on request rather than stored, because it is a view of records
 * that can be corrected. An address fixed on the customer's record should
 * appear on the next copy printed; a PDF frozen at the moment of purchase
 * would quietly go stale, and nobody would know which copy was current.
 *
 * Behind the session check and audited on the way out. This file contains
 * somebody's identity document, so who opened it and when is part of what
 * the business has to be able to say afterwards.
 */
export async function GET(_request: NextRequest, { params }: { params: { id: string } }) {
  const user = await getSessionUser()
  if (!user) return new Response('Unauthorised', { status: 401 })
  /*
   * Costs, not stock. The invoice states what the business paid, so
   * reading it is reading a purchase price — the same door that guards
   * every other figure of that kind.
   */
  if (!can(user.role, 'cost:read')) return new Response('Forbidden', { status: 403 })

  try {
    const purchase = await purchaseForInvoice(params.id)

    /*
     * No document where we did not write one.
     *
     * A company that invoiced us has already issued the invoice for this
     * transaction. Producing a second one on our letterhead would be two
     * documents for one purchase, which is how a purchase ends up counted
     * twice — so this refuses rather than inventing one.
     */
    if (!purchase.selfBilled) {
      return new Response(
        'This purchase was invoiced by the seller, so there is no self-billing invoice to produce.',
        { status: 409 },
      )
    }

    /*
     * The most recent identity document on the seller's record.
     *
     * Most recent rather than the one current when the watch was bought:
     * a renewed passport is still proof of the same person, and an expired
     * document is the weaker evidence of the two.
     */
    const [document] = await db
      .select({
        mimeType: supplierDocuments.mimeType,
        data: supplierDocuments.data,
      })
      .from(supplierDocuments)
      .where(and(
        eq(supplierDocuments.customerId, purchase.customerId),
        isNull(supplierDocuments.deletedAt),
      ))
      .orderBy(desc(supplierDocuments.createdAt))
      .limit(1)

    const address = [
      purchase.addressLine1, purchase.addressLine2, purchase.city, purchase.country,
    ].filter((line): line is string => Boolean(line?.trim()))

    const { bytes, attachmentWarning } = await buildPurchaseInvoice(
      {
        invoiceNo: purchase.invoiceNo,
        invoiceDate: purchase.invoiceDate,
        // A company is addressed by its trading name, a person by theirs.
        sellerName: purchase.sellerKind === 'COMPANY'
          ? (purchase.companyName?.trim() || `${purchase.firstName ?? ''} ${purchase.lastName ?? ''}`.trim())
          : `${purchase.firstName ?? ''} ${purchase.lastName ?? ''}`.trim(),
        addressLines: address,
        tradeLicence: purchase.tradeLicence,
        taxNumber: purchase.taxNumber,
        lines: purchase.lines.map((line) => ({
          brand: line.brandName,
          model: line.model,
          serial: line.serial,
          amount: line.amount,
        })),
        amount: purchase.amount,
        vatScheme: purchase.vatScheme,
        currency: purchase.currency,
        paymentMethod: purchase.paymentMethod as PaymentMethod,
        bankAccountName: purchase.bankAccountName,
        bankName: purchase.bankName,
        bankAccountNumber: purchase.bankAccountNumber,
        bankIban: purchase.bankIban,
        bankSwift: purchase.bankSwift,
      },
      document?.data
        ? { mimeType: document.mimeType, bytes: new Uint8Array(document.data) }
        : null,
    )

    await recordAudit({
      entityType: 'Customer', entityId: purchase.customerId, action: 'EXPORT', actorId: user.id,
      summary: `Purchase invoice ${purchase.invoiceNo} opened, with the seller's ID`,
    })

    if (attachmentWarning) {
      logger.warn('purchase invoice issued without the ID', {
        purchaseId: purchase.id, reason: attachmentWarning,
      })
    }

    return new Response(Buffer.from(bytes), {
      headers: {
        'Content-Type': 'application/pdf',
        // Named so a folder of them sorts and reads sensibly.
        'Content-Disposition': `inline; filename="purchase-invoice-${purchase.invoiceNo}.pdf"`,
        // It contains an identity document. It is never cached anywhere
        // but the tab it was opened in.
        'Cache-Control': 'private, no-store',
        // Said in a header so the screen can tell the person who can fix
        // it, without the customer's copy carrying an apology on page two.
        ...(attachmentWarning ? { 'X-Id-Attachment': 'missing' } : {}),
      },
    })
  } catch (error) {
    if (error instanceof NotFoundError) return new Response('Not found', { status: 404 })
    logger.error('purchase invoice failed', { error: (error as Error).message })
    return new Response('The invoice could not be produced.', { status: 500 })
  }
}
