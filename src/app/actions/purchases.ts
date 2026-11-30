'use server'
import { requireCapability } from '@/server/auth/session'
import { rateLimit, LIMITS } from '@/server/auth/rate-limit'
import {
  deletePurchase, listPurchases, recordPurchase, suggestInvoiceNo, type PurchaseInput,
} from '@/server/services/purchase-service'
import { revalidatePath } from 'next/cache'
import { ValidationError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import type { CurrencyCode, IdDocumentKind, PaymentMethod } from '@/lib/enums'

/**
 * Recording a watch bought from the person who owned it.
 *
 * One action, because it is one gesture: the seller, the watch, the money
 * and the document are a single thing that either happened or did not.
 * Splitting it into "create the customer, then the watch, then the
 * invoice" would mean a half-finished purchase is a state the business can
 * be left in, and the half that exists is always the wrong half.
 */

export interface PurchaseFormState {
  ok: boolean
  message?: string
  fields?: Record<string, string>
  /** Where to send them next: the invoice they now have to hand over. */
  purchaseId?: string
  /** So the form can file the photographs it is holding against it. */
  watchId?: string
  stockNo?: number
  invoiceNo?: string
  customerId?: string
}

function text(form: FormData, key: string): string {
  const value = form.get(key)
  return typeof value === 'string' ? value.trim() : ''
}

export async function recordPurchaseAction(form: FormData): Promise<PurchaseFormState> {
  // Buying stock is creating stock, so it is the same door.
  const actor = await requireCapability('watch:create')
  rateLimit({ key: `mutate:${actor.id}`, ...LIMITS.mutation })

  /*
   * The amount arrives as what somebody typed — "210,000" or "210000" —
   * and is held in minor units like every other figure in the book. Done
   * here rather than in the service so the service takes a number and can
   * be tested with one.
   */
  const typed = text(form, 'amount').replace(/[^0-9.]/g, '')
  const amount = Math.round(Number(typed || '0') * 100)

  const dateText = text(form, 'invoiceDate')
  const invoiceDate = dateText ? new Date(`${dateText}T00:00:00Z`) : new Date()

  const input: PurchaseInput = {
    invoiceNo: text(form, 'invoiceNo') || null,
    invoiceDate,
    customerId: text(form, 'customerId') || null,
    firstName: text(form, 'firstName'),
    lastName: text(form, 'lastName'),
    email: text(form, 'email') || null,
    phone: text(form, 'phone') || null,
    addressLine1: text(form, 'addressLine1'),
    addressLine2: text(form, 'addressLine2') || null,
    city: text(form, 'city') || null,
    country: text(form, 'country') || null,
    idKind: (text(form, 'idKind') || null) as IdDocumentKind | null,
    idNumber: text(form, 'idNumber') || null,
    idExpiresOn: text(form, 'idExpiresOn') || null,
    idIssuer: text(form, 'idIssuer') || null,
    brand: text(form, 'brand') || 'Unknown',
    model: text(form, 'model'),
    serial: text(form, 'serial') || null,
    year: Number(text(form, 'year')) || null,
    amount,
    currency: (text(form, 'currency') || 'AED') as CurrencyCode,
    paymentMethod: (text(form, 'paymentMethod') || 'CASH') as PaymentMethod,
    bankAccountName: text(form, 'bankAccountName') || null,
    bankName: text(form, 'bankName') || null,
    bankAccountNumber: text(form, 'bankAccountNumber') || null,
    bankIban: text(form, 'bankIban') || null,
    bankSwift: text(form, 'bankSwift') || null,
    notes: text(form, 'notes') || null,
  }

  try {
    const result = await recordPurchase(input, actor)
    return {
      ok: true,
      purchaseId: result.purchaseId,
      watchId: result.watchId,
      stockNo: result.stockNo,
      invoiceNo: result.invoiceNo,
      customerId: result.customerId,
      message: `Stock ${result.stockNo} is in, on invoice ${result.invoiceNo}.`,
    }
  } catch (error) {
    if (error instanceof ValidationError) {
      return { ok: false, message: error.message, fields: (error.details ?? {}) as Record<string, string> }
    }
    logger.error('purchase failed', { error: (error as Error).message, actorId: actor.id })
    return { ok: false, message: 'The purchase could not be recorded. Nothing has been changed.' }
  }
}

/** The number to put in the box before anybody types in it. */
export async function suggestInvoiceNoAction(): Promise<string> {
  await requireCapability('watch:create')
  return suggestInvoiceNo()
}

export async function listPurchasesAction() {
  await requireCapability('watch:read')
  return listPurchases()
}

/**
 * Striking a purchase off, which only the owner may do.
 *
 * `purchase:delete` rather than `watch:delete`: a manager tidying a
 * duplicate off the stock list is doing something different from unmaking
 * a document a member of the public is holding a copy of.
 */
export async function deletePurchaseAction(id: string): Promise<{ ok: boolean; message?: string }> {
  const actor = await requireCapability('purchase:delete')
  rateLimit({ key: `mutate:${actor.id}`, ...LIMITS.mutation })
  try {
    await deletePurchase(id, actor)
    revalidatePath('/purchases')
    return { ok: true, message: 'The purchase and its watch have been removed.' }
  } catch (error) {
    if (error instanceof ValidationError) return { ok: false, message: error.message }
    logger.error('purchase delete failed', { error: (error as Error).message, actorId: actor.id })
    return { ok: false, message: 'That could not be removed. Nothing has been changed.' }
  }
}
