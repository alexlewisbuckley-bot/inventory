import { type NextRequest } from 'next/server'
import { and, desc, eq, isNull } from 'drizzle-orm'
import { getSessionUser } from '@/server/auth/session'
import { db } from '@/server/db/client'
import { supplierDocuments } from '@/server/db/schema'
import { purchaseForInvoice } from '@/server/services/purchase-service'
import { recordAudit } from '@/server/services/audit'
import { can } from '@/lib/permissions'
import { NotFoundError } from '@/lib/errors'

export const dynamic = 'force-dynamic'

/**
 * The seller's identity document, as a picture the page can draw.
 *
 * The invoice route already serves this document, bound into a PDF. A
 * clipboard will not take a PDF — a real Chromium refuses the type
 * outright — so the only way a team gets the ID in one paste is as part
 * of an image, and an image has to be drawn from the bytes themselves.
 *
 * Same door as the invoice, and the same reason: this is somebody's
 * identity document, so it is behind the session, behind the permission
 * that guards what the business paid, and audited on the way out.
 */
export async function GET(_request: NextRequest, { params }: { params: { id: string } }) {
  const user = await getSessionUser()
  if (!user) return new Response('Unauthorised', { status: 401 })
  if (!can(user.role, 'cost:read')) return new Response('Forbidden', { status: 403 })

  try {
    const purchase = await purchaseForInvoice(params.id)

    /*
     * The most recent identity document on the seller's record — the
     * same one the invoice binds in, chosen the same way, so the sheet
     * and the PDF never disagree about who sold us the watch.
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

    /*
     * 404 rather than a placeholder. The sheet draws a line saying the
     * ID is not on file, which is a thing somebody should act on — a
     * grey box would read as a loading failure instead.
     */
    if (!document?.data) return new Response('No identity document on file', { status: 404 })

    await recordAudit({
      entityType: 'Customer', entityId: purchase.customerId, action: 'EXPORT', actorId: user.id,
      summary: `Seller's ID drawn onto the purchase sheet for invoice ${purchase.invoiceNo}`,
    })

    return new Response(Buffer.from(document.data), {
      headers: {
        'Content-Type': document.mimeType,
        // Never cached anywhere but the tab that drew it.
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (error) {
    if (error instanceof NotFoundError) return new Response('Not found', { status: 404 })
    throw error
  }
}
