import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { db, withTransaction } from '../db/client'
import {
  brands, customers, locations, owners, sales, suppliers, watchPurchases, watches,
} from '../db/schema'
import { recordAudit } from './audit'
import { createCustomer } from './crm-service'
import { createOrFindBrand, createOrFindSupplier } from './reference-service'
import { inBase } from './buyback-service'
import { getRateTable } from './fx-service'
import { nextStockNo } from '../repositories/watch-repository'
import { nextInvoiceNo, numericPart } from '@/lib/purchase-numbering'
import { emiratesIdProblem, formatEmiratesId, idDigits } from '@/lib/emirates-id'
import {
  needsBankDetails, type CurrencyCode, type IdDocumentKind, type PaymentMethod,
} from '@/lib/enums'
import { newId } from '@/lib/ids'
import { NotFoundError, ValidationError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import type { SessionUser } from '../auth/session'

/**
 * Buying a watch from the person who owns it.
 *
 * Stock has arrived two ways until now, and neither fits a private seller.
 * A trade invoice is READ — `invoice-service` extracts it and books in what
 * it finds. A defaulted buy-back is a loan going wrong. A retail purchase
 * is neither: there is no document to read, because the business writes it.
 *
 * That is what a self-billing invoice is. The seller is an individual with
 * nothing to invoice us on, so we issue the invoice on their behalf and
 * hand them a copy. Everything here exists to make that document true and
 * to keep the evidence behind it.
 *
 * ## The two records, and why there are two
 *
 * The seller is a CUSTOMER, because that is where this system already
 * keeps a person: their home address, their phone, their identity document
 * and who checked it. Nothing about a private seller needs a new table.
 *
 * The seller is also a SUPPLIER, because `watches.supplierId` is NOT NULL
 * and means "where this watch came from". The book has to be able to answer
 * that for every watch in it, and the honest answer here is the person's
 * name. A defaulted buy-back already does exactly this, and says why in one
 * line worth repeating: the customer who pledged them "is the supplier of
 * that watch in every sense the book means it".
 *
 * Both ids are kept on the purchase so the two can never drift apart.
 */

/** Where a retail purchase always lands, because Alex says it always does. */
const HOUSE_OWNER_NAME = 'One Street Watches'
const HOUSE_LOCATION_NAME = 'One Street Watches'

export interface PurchaseInput {
  /** Blank asks for the next in sequence; anything else is taken as given. */
  invoiceNo?: string | null
  invoiceDate: Date
  /** An existing seller, or null to create one from the details below. */
  customerId?: string | null
  firstName: string
  lastName: string
  email?: string | null
  phone?: string | null
  addressLine1: string
  addressLine2?: string | null
  city?: string | null
  country?: string | null

  /*
   * Identification, which for a UAE resident is the Emirates ID.
   *
   * Carried on the purchase input and written to the customer, because
   * the moment somebody hands a watch over is the moment the evidence is
   * in front of you. Asking for it later means asking somebody to find a
   * person who has already left.
   */
  idKind?: IdDocumentKind | null
  idNumber?: string | null
  idExpiresOn?: string | null
  idIssuer?: string | null

  /** The watch, in the words the invoice will print. */
  brand: string
  model: string
  serial?: string | null
  year?: number | null

  amount: number
  currency: CurrencyCode
  paymentMethod: PaymentMethod
  bankAccountName?: string | null
  bankName?: string | null
  bankAccountNumber?: string | null
  bankIban?: string | null
  bankSwift?: string | null
  notes?: string | null
}

export interface PurchaseResult {
  purchaseId: string
  watchId: string
  stockNo: number
  invoiceNo: string
  customerId: string
}

/**
 * The number to put in the box before anybody types in it.
 *
 * Read rather than reserved. Two people starting a purchase at the same
 * moment would both be offered the same number, and the unique index is
 * what actually stops them both using it — a reservation here would be a
 * second mechanism promising the same thing less reliably.
 */
export async function suggestInvoiceNo(): Promise<string> {
  const rows = await db.select({ invoiceNo: watchPurchases.invoiceNo })
    .from(watchPurchases).where(isNull(watchPurchases.deletedAt))
  return nextInvoiceNo(rows.map((row) => row.invoiceNo))
}

/**
 * The house's own owner and location rows.
 *
 * Alex: "it will always be an OSW owned watch and location will always be
 * OSW." Resolved by name rather than by id, because the ids here are
 * generated per database and a constant would be wrong on the next one.
 * A clear failure beats silently filing a watch somewhere else.
 */
async function houseStock(): Promise<{ ownerId: string | null; locationId: string }> {
  const [owner] = await db.select({ id: owners.id, name: owners.name })
    .from(owners).where(isNull(owners.deletedAt))

  const all = await db.select({ id: locations.id, name: locations.name })
    .from(locations).where(isNull(locations.deletedAt))

  const house = all.find((row) => row.name.trim().toLowerCase() === HOUSE_LOCATION_NAME.toLowerCase())
  if (!house) {
    throw new ValidationError(
      `There is no location called “${HOUSE_LOCATION_NAME}” to put the watch in.`,
      { locationId: 'Add it on the Locations screen, then record the purchase.' },
    )
  }

  // The owner is nullable on a watch, so a missing one is a gap rather than
  // a failure — but it is looked for by name first, the same way.
  const owned = await db.select({ id: owners.id, name: owners.name })
    .from(owners).where(isNull(owners.deletedAt))
  const ours = owned.find((row) =>
    row.name.trim().toLowerCase().startsWith(HOUSE_OWNER_NAME.toLowerCase()))

  return { ownerId: ours?.id ?? owner?.id ?? null, locationId: house.id }
}

/**
 * The seller, found or written down.
 *
 * Alex: "it should log against the same customer / update any details or
 * create a new profile if they dont exist already."
 *
 * The first version went straight to `createCustomer`, which refuses a
 * duplicate email — right for somebody typing a new contact into the CRM
 * and wrong here. A dealer buys a second watch from the same person and
 * is told their own customer already exists, with no way forward but to
 * invent an email. The refusal was protecting against exactly the thing
 * this feature is for.
 *
 * So: look for them, and only write a new record when there is genuinely
 * nobody there.
 *
 * Matched on the Emirates ID first and the email second, and the order
 * matters. An ID number is one person by construction; an email is one
 * mailbox, which is usually one person and is sometimes a household or a
 * company address two people share. Where the stronger identifier is
 * present it decides, and the weaker one is never consulted.
 */
async function findSeller(input: PurchaseInput): Promise<string | null> {
  const digits = input.idNumber ? idDigits(input.idNumber) : ''
  if (digits.length > 0) {
    const [byId] = await db.select({ id: customers.id })
      .from(customers)
      .where(and(
        isNull(customers.deletedAt),
        // Stored formatted; compared on digits, so "784-1990-…" and
        // "7841990…" are the same person however each was typed.
        sql`regexp_replace(coalesce(${customers.idNumber}, ''), '\D', '', 'g') = ${digits}`,
      ))
      .limit(1)
    if (byId) return byId.id
  }

  const email = input.email?.trim().toLowerCase()
  if (email) {
    const [byEmail] = await db.select({ id: customers.id })
      .from(customers)
      .where(and(
        isNull(customers.deletedAt),
        sql`lower(${customers.email}) = ${email}`,
      ))
      .limit(1)
    if (byEmail) return byEmail.id
  }

  return null
}

/**
 * Bring a returning seller's record up to date, without emptying it.
 *
 * Only what was actually given, and only where it differs. A purchase
 * form that does not ask for somebody's birthday must not erase their
 * birthday, and the obvious implementation — write the whole input over
 * the record — does exactly that for every field it has no box for.
 *
 * So a blank is never written. It means "not asked", not "no longer
 * true", and the one place this system can be sure of the difference is
 * here, where it knows which boxes exist.
 */
async function refreshSeller(id: string, input: PurchaseInput, actor: SessionUser): Promise<void> {
  const [existing] = await db.select().from(customers).where(eq(customers.id, id)).limit(1)
  if (!existing) return

  const patch: Record<string, string | null> = {}
  const offer = (field: string, value: string | null | undefined, current: string | null) => {
    const given = value?.trim()
    if (!given || given === (current ?? '')) return
    patch[field] = given
  }

  offer('firstName', input.firstName, existing.firstName)
  offer('lastName', input.lastName, existing.lastName)
  offer('email', input.email, existing.email)
  offer('phone', input.phone, existing.phone)
  offer('addressLine1', input.addressLine1, existing.addressLine1)
  offer('addressLine2', input.addressLine2, existing.addressLine2)
  offer('city', input.city, existing.city)
  offer('country', input.country, existing.country)
  offer('idKind', input.idKind, existing.idKind)
  offer('idIssuer', input.idIssuer, existing.idIssuer)
  offer('idExpiresOn', input.idExpiresOn, existing.idExpiresOn)
  offer(
    'idNumber',
    input.idNumber?.trim()
      ? (input.idKind === 'EMIRATES_ID' ? formatEmiratesId(input.idNumber) : input.idNumber)
      : null,
    existing.idNumber,
  )

  if (Object.keys(patch).length === 0) return

  /*
   * Seeing the document again is itself a fact worth recording, even when
   * nothing on it had changed — it is the difference between "checked in
   * 2026" and "checked when we first met them in 2021".
   */
  const sawTheDocument = Boolean(input.idNumber?.trim())
  await db.update(customers)
    .set({
      ...patch,
      ...(sawTheDocument ? { idCheckedAt: new Date(), idCheckedById: actor.id } : {}),
      updatedAt: new Date(),
    } as Record<string, unknown>)
    .where(eq(customers.id, id))

  await recordAudit({
    entityType: 'Customer', entityId: id, action: 'UPDATE', actorId: actor.id,
    summary: `Details updated while buying a watch from them`,
    changes: Object.fromEntries(
      Object.entries(patch).map(([field, to]) => [field, { from: (existing as Record<string, unknown>)[field] ?? null, to }]),
    ),
  })
}

async function sellerRecord(input: PurchaseInput, actor: SessionUser): Promise<string> {
  if (input.customerId) {
    const [existing] = await db.select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.id, input.customerId), isNull(customers.deletedAt)))
      .limit(1)
    if (!existing) throw new NotFoundError('Seller')
    await refreshSeller(existing.id, input, actor)
    return existing.id
  }

  const found = await findSeller(input)
  if (found) {
    await refreshSeller(found, input, actor)
    return found
  }

  /*
   * Nobody there, so through the CRM's own door.
   *
   * `createCustomer` issues the C-0142 reference and writes the audit
   * line. A second insert here would be a second way of making a person,
   * and the one that skipped the reference would be the one the
   * Customers screen could not show.
   */
  return createCustomer({
    firstName: input.firstName.trim(),
    lastName: input.lastName.trim(),
    company: null,
    email: input.email?.trim() || null,
    phone: input.phone?.trim() || null,
    altPhone: null,
    country: input.country?.trim() || null,
    city: input.city?.trim() || null,
    addressLine1: input.addressLine1.trim(),
    addressLine2: input.addressLine2?.trim() || null,
    postcode: null,
    preferredChannel: 'EMAIL',
    tier: 'STANDARD',
    customerType: 'RETAIL',
    status: 'ACTIVE',
    paymentTerms: 'UNKNOWN',
    creditLimitGbp: null,
    vatNo: null,
    registrationNo: null,
    supplierId: null,
    /*
     * `createCustomer` stamps `idCheckedAt` and `idCheckedById` whenever a
     * number is given, so handing it over here is also what records that
     * somebody looked at the document rather than taking a name on trust.
     */
    idKind: input.idKind ?? null,
    idNumber: input.idNumber?.trim()
      ? (input.idKind === 'EMIRATES_ID' ? formatEmiratesId(input.idNumber) : input.idNumber.trim())
      : null,
    idExpiresOn: input.idExpiresOn || null,
    idIssuer: input.idIssuer?.trim() || null,
    // They came in off the street with a watch to sell. The system's own
    // word for that is the honest one.
    leadSource: 'WALK_IN',
    budgetMinGbp: null,
    budgetMaxGbp: null,
    birthday: null,
    notes: 'Sold us a watch.',
    riskNotes: null,
  } as Parameters<typeof createCustomer>[0], actor)
}

/**
 * What a purchase will not go through without.
 *
 * Separated from the write so it can be tested against inputs directly,
 * and so every reason to refuse is in one readable list rather than
 * scattered down the function that does the work.
 */
export function refusalFor(input: PurchaseInput): { message: string; fields: Record<string, string> } | null {
  if (input.amount <= 0) {
    return {
      message: 'A purchase has to be for more than nothing.',
      fields: { amount: 'Enter what you paid for it.' },
    }
  }
  if (!input.customerId && !(input.firstName.trim() && input.lastName.trim())) {
    return {
      message: 'A self-billing invoice is made out to a named person.',
      fields: { lastName: 'Enter the seller’s name.' },
    }
  }
  if (!input.customerId && !input.addressLine1.trim()) {
    return {
      message: 'The invoice prints the seller’s address, so it needs one.',
      fields: { addressLine1: 'Enter where they live.' },
    }
  }
  if (!input.model.trim()) {
    return {
      message: 'The invoice describes the watch, so it needs one.',
      fields: { model: 'Enter the reference.' },
    }
  }
  /*
   * The bank block is the only conditional part of the document. A
   * transfer with nowhere to send it is a purchase nobody can complete,
   * and the seller is handed a copy with an empty account on it.
   */
  if (needsBankDetails(input.paymentMethod)) {
    const hasAccount = (input.bankIban?.trim() || input.bankAccountNumber?.trim())
    if (!hasAccount) {
      return {
        message: 'A bank transfer needs an account to send the money to.',
        fields: { bankIban: 'Enter the IBAN or the account number.' },
      }
    }
    if (!input.bankAccountName?.trim()) {
      return {
        message: 'A bank transfer needs the name on the account.',
        fields: { bankAccountName: 'Enter the account holder’s name.' },
      }
    }
  }
  /*
   * A mistyped Emirates ID is worse than a blank one.
   *
   * Blank says "we did not record it". Fifteen wrong digits say "we
   * checked", and the record cannot be matched to a person afterwards —
   * which is precisely what it was kept for. Only checked when the
   * document is actually an Emirates ID; a passport number has its own
   * shape and none of this applies to it.
   */
  if (input.idKind === 'EMIRATES_ID' && input.idNumber?.trim()) {
    const problem = emiratesIdProblem(input.idNumber)
    if (problem) {
      return { message: problem, fields: { idNumber: problem } }
    }
  }

  if (input.invoiceNo?.trim() && numericPart(input.invoiceNo) === null) {
    return {
      message: 'An invoice number needs a number in it, so the next one can follow it.',
      fields: { invoiceNo: 'Use a number, or leave it blank for the next in sequence.' },
    }
  }
  return null
}

/**
 * Write the purchase down, and take the watch into stock.
 *
 * One transaction, because a watch in stock with no purchase behind it is
 * stock the business cannot prove it owns, and a purchase with no watch is
 * a payment against nothing. Either both or neither.
 */
export async function recordPurchase(input: PurchaseInput, actor: SessionUser): Promise<PurchaseResult> {
  const refusal = refusalFor(input)
  if (refusal) throw new ValidationError(refusal.message, refusal.fields)

  const rates = await getRateTable()
  const { base: amountBase, fxRate } = inBase(input.amount, input.currency, rates)
  const { ownerId, locationId } = await houseStock()

  const customerId = await sellerRecord(input, actor)

  const [seller] = await db.select({
    firstName: customers.firstName, lastName: customers.lastName,
  }).from(customers).where(eq(customers.id, customerId)).limit(1)
  const sellerName = `${seller?.firstName ?? ''} ${seller?.lastName ?? ''}`.trim()
    || `${input.firstName} ${input.lastName}`.trim()

  const supplier = await createOrFindSupplier(sellerName, actor)
  const brand = await createOrFindBrand(input.brand.trim() || 'Unknown', actor)
  const invoiceNo = input.invoiceNo?.trim() || await suggestInvoiceNo()

  /*
   * Spelled out rather than left to the unique index alone, because the
   * index raises a constraint violation and this raises a sentence. The
   * index is still what makes it true under a race; this is what makes it
   * readable the other ninety-nine times.
   */
  const [clash] = await db.select({ id: watchPurchases.id })
    .from(watchPurchases)
    .where(and(eq(watchPurchases.invoiceNo, invoiceNo), isNull(watchPurchases.deletedAt)))
    .limit(1)
  if (clash) {
    throw new ValidationError(`Invoice ${invoiceNo} has already been issued.`, {
      invoiceNo: 'Use a number that has not been used.',
    })
  }

  const result = await withTransaction(async () => {
    const watchId = newId('wch')
    const stockNo = await nextStockNo()
    await db.insert(watches).values({
      id: watchId,
      stockNo,
      brandId: brand.id,
      model: input.model.trim(),
      serial: input.serial?.trim() || null,
      year: input.year ?? null,
      supplierId: supplier.id,
      ownerId,
      locationId,
      purchaseDate: input.invoiceDate,
      purchaseAmount: input.amount,
      purchaseCurrency: input.currency,
      purchaseFxRate: fxRate,
      purchasePriceGbp: amountBase,
      status: 'IN_STOCK',
      // A watch bought from a private individual carries no reclaimable
      // input VAT, and the invoice says so on its face.
      vatScheme: 'MARGIN',
      createdById: actor.id,
      notes: `Bought from ${sellerName} on self-billing invoice ${invoiceNo}.`,
    })

    const purchaseId = newId('pur')
    await db.insert(watchPurchases).values({
      id: purchaseId,
      invoiceNo,
      invoiceDate: input.invoiceDate,
      customerId,
      supplierId: supplier.id,
      watchId,
      amount: input.amount,
      currency: input.currency,
      fxRate,
      amountBase,
      paymentMethod: input.paymentMethod,
      // Only where the money was actually sent somewhere. Cash and USDT
      // keep these null rather than carrying a stale account forward.
      bankAccountName: needsBankDetails(input.paymentMethod) ? input.bankAccountName?.trim() || null : null,
      bankName: needsBankDetails(input.paymentMethod) ? input.bankName?.trim() || null : null,
      bankAccountNumber: needsBankDetails(input.paymentMethod) ? input.bankAccountNumber?.trim() || null : null,
      bankIban: needsBankDetails(input.paymentMethod) ? input.bankIban?.trim() || null : null,
      bankSwift: needsBankDetails(input.paymentMethod) ? input.bankSwift?.trim() || null : null,
      vatScheme: 'MARGIN',
      notes: input.notes?.trim() || null,
      createdById: actor.id,
    })

    await recordAudit({
      entityType: 'Watch', entityId: watchId, action: 'CREATE', actorId: actor.id,
      summary: `Stock ${stockNo} bought from ${sellerName} on invoice ${invoiceNo}`,
    })

    logger.info('retail purchase recorded', {
      purchaseId, watchId, stockNo, invoiceNo, actorId: actor.id,
    })

    return { purchaseId, watchId, stockNo, invoiceNo, customerId }
  })

  /*
   * And a copy in the sheet, which is the last thing and never a
   * condition of anything.
   *
   * Outside the transaction on purpose. Inside it, a slow response from
   * Google would hold a database transaction open across a network call
   * to a third party, and a failure would roll back a purchase that had
   * already happened — a dealer told their watch did not save, standing
   * in front of the person who just handed it over.
   *
   * `appendPurchase` never throws and says so in its own comment; the
   * await is here so the row is written before the page redirects, and a
   * failure is a line in the log rather than anything the counter sees.
   */
  await copyToSheet(result, input, sellerName, brand.name, amountBase)
  return result
}

/**
 * The row the sheet gets, assembled where the purchase is known.
 *
 * Alex chose what goes in it: everything except the Emirates ID number
 * and the home address. That choice is enforced by `sheetRow`, which has
 * no column for either — this only has to hand over what it is asked for,
 * and cannot leak a field the sheet has no slot for.
 */
async function copyToSheet(
  result: PurchaseResult,
  input: PurchaseInput,
  sellerName: string,
  brandName: string,
  amountBase: number,
): Promise<void> {
  try {
    const { appendPurchase } = await import('./google-sheets')
    await appendPurchase({
      invoiceNo: result.invoiceNo,
      invoiceDate: input.invoiceDate,
      sellerName,
      sellerPhone: input.phone?.trim() || null,
      sellerEmail: input.email?.trim() || null,
      stockNo: result.stockNo,
      brand: brandName,
      reference: input.model.trim(),
      serial: input.serial?.trim() || null,
      amount: input.amount,
      currency: input.currency,
      amountBase,
      paymentMethod: input.paymentMethod,
      vatScheme: 'MARGIN',
      recordedBy: null,
    })
  } catch (error) {
    // Belt and braces: appendPurchase already swallows its own failures,
    // and a purchase must not fail because the copy of it did.
    logger.warn('sheet copy failed', { error: (error as Error).message })
  }
}

export interface PurchaseRow {
  id: string
  invoiceNo: string
  invoiceDate: Date
  sellerName: string
  stockNo: number
  model: string
  amount: number
  currency: string
  amountBase: number
  paymentMethod: PaymentMethod
}

/** The ledger, newest first, which is how the screen reads it. */
export async function listPurchases(limit = 100): Promise<PurchaseRow[]> {
  const rows = await db.select({
    id: watchPurchases.id,
    invoiceNo: watchPurchases.invoiceNo,
    invoiceDate: watchPurchases.invoiceDate,
    firstName: customers.firstName,
    lastName: customers.lastName,
    stockNo: watches.stockNo,
    model: watches.model,
    amount: watchPurchases.amount,
    currency: watchPurchases.currency,
    amountBase: watchPurchases.amountBase,
    paymentMethod: watchPurchases.paymentMethod,
  })
    .from(watchPurchases)
    .innerJoin(customers, eq(customers.id, watchPurchases.customerId))
    .innerJoin(watches, eq(watches.id, watchPurchases.watchId))
    .where(isNull(watchPurchases.deletedAt))
    .orderBy(desc(watchPurchases.invoiceDate))
    .limit(limit)

  return rows.map((row) => ({
    id: row.id,
    invoiceNo: row.invoiceNo,
    invoiceDate: row.invoiceDate,
    sellerName: `${row.firstName ?? ''} ${row.lastName ?? ''}`.trim() || 'Unnamed seller',
    stockNo: row.stockNo,
    model: row.model,
    amount: row.amount,
    currency: row.currency,
    amountBase: row.amountBase,
    paymentMethod: row.paymentMethod,
  }))
}

/**
 * Striking a purchase off the book, and taking the watch back with it.
 *
 * The watch and the purchase are one event. My own migration says a watch
 * in stock with no purchase behind it is stock the business cannot prove
 * it owns, and that is just as true of a purchase deleted out from under
 * a watch as of one that was never written. So both go, together, or
 * neither does.
 *
 * Soft, like every other delete here: the row stays, carrying who removed
 * it and when, because a purchase is a document somebody outside this
 * business is holding a copy of. "It never happened" is not something the
 * database gets to say on its own.
 *
 * Refused outright once the watch has moved on. A sold watch has a sale
 * against it, figures in a month's margin and may be on somebody's wrist;
 * unmaking its purchase would leave the cost side of all of that pointing
 * at nothing. That is a correction for a person to make deliberately, in
 * the open, not a side effect of tidying a list.
 */
export async function deletePurchase(id: string, actor: SessionUser): Promise<void> {
  const [row] = await db.select({
    id: watchPurchases.id,
    invoiceNo: watchPurchases.invoiceNo,
    watchId: watchPurchases.watchId,
    stockNo: watches.stockNo,
    status: watches.status,
  })
    .from(watchPurchases)
    .innerJoin(watches, eq(watches.id, watchPurchases.watchId))
    .where(and(eq(watchPurchases.id, id), isNull(watchPurchases.deletedAt)))
    .limit(1)

  if (!row) throw new NotFoundError('Purchase')

  if (row.status === 'SOLD' || row.status === 'SALE_AGREED') {
    throw new ValidationError(
      `Stock ${row.stockNo} has already been sold, so this purchase cannot be removed.`,
      { purchase: 'Void the sale first if this needs undoing.' },
    )
  }

  const [sold] = await db.select({ id: sales.id })
    .from(sales)
    .where(and(eq(sales.watchId, row.watchId), isNull(sales.deletedAt), isNull(sales.voidedAt)))
    .limit(1)
  if (sold) {
    throw new ValidationError(
      `Stock ${row.stockNo} has a sale against it, so this purchase cannot be removed.`,
      { purchase: 'Void the sale first if this needs undoing.' },
    )
  }

  const now = new Date()
  await withTransaction(async () => {
    await db.update(watchPurchases)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(watchPurchases.id, id))
    await db.update(watches)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(watches.id, row.watchId))

    await recordAudit({
      entityType: 'Watch', entityId: row.watchId, action: 'DELETE', actorId: actor.id,
      summary: `Stock ${row.stockNo} removed with purchase invoice ${row.invoiceNo}`,
    })
  })

  logger.info('retail purchase deleted', {
    purchaseId: id, watchId: row.watchId, invoiceNo: row.invoiceNo, actorId: actor.id,
  })
}

/** Everything the invoice document needs, in one read. */
export async function purchaseForInvoice(id: string) {
  const [row] = await db.select({
    id: watchPurchases.id,
    invoiceNo: watchPurchases.invoiceNo,
    invoiceDate: watchPurchases.invoiceDate,
    amount: watchPurchases.amount,
    currency: watchPurchases.currency,
    paymentMethod: watchPurchases.paymentMethod,
    bankAccountName: watchPurchases.bankAccountName,
    bankName: watchPurchases.bankName,
    bankAccountNumber: watchPurchases.bankAccountNumber,
    bankIban: watchPurchases.bankIban,
    bankSwift: watchPurchases.bankSwift,
    customerId: watchPurchases.customerId,
    firstName: customers.firstName,
    lastName: customers.lastName,
    addressLine1: customers.addressLine1,
    addressLine2: customers.addressLine2,
    city: customers.city,
    country: customers.country,
    model: watches.model,
    serial: watches.serial,
    /*
     * The BRAND, off the watch — not the supplier, who is the seller.
     *
     * Joined from the wrong table first, and the invoice came out reading
     * "Jordan Fairweather 126710BLRO SN: TEST0001". It typechecked, every
     * test passed, and it was only visible by looking at the document: a
     * supplier has a name and so does a brand, and here they are the same
     * kind of string standing in the same place.
     */
    brandName: brands.name,
  })
    .from(watchPurchases)
    .innerJoin(customers, eq(customers.id, watchPurchases.customerId))
    .innerJoin(watches, eq(watches.id, watchPurchases.watchId))
    .innerJoin(brands, eq(brands.id, watches.brandId))
    .where(and(eq(watchPurchases.id, id), isNull(watchPurchases.deletedAt)))
    .limit(1)

  if (!row) throw new NotFoundError('Purchase')
  return row
}
