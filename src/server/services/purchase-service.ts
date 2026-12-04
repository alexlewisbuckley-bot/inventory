import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { db, withTransaction } from '../db/client'
import {
  brands, customers, locations, owners, sales, suppliers,
  watchPurchaseLines, watchPurchases, watches,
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
  needsBankDetails,
  type CurrencyCode, type IdDocumentKind, type PaymentMethod, type SellerKind, type VatScheme,
} from '@/lib/enums'
import { newId } from '@/lib/ids'
import { NotFoundError, ValidationError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import { findInBook, markTrade } from './customer-book'
import { privateSellerFor } from './trade-source'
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

  /*
   * A company, which is a different transaction rather than a different
   * spelling of one.
   *
   * It has a trade licence instead of an Emirates ID, usually sends its
   * own invoice, and may charge VAT that is recoverable — which the
   * margin-scheme wording on a self-billed invoice would contradict.
   */
  sellerKind: SellerKind
  companyName?: string | null
  /**
   * The dealer this was bought from, where they are already on the book.
   *
   * Only meaningful for a company seller. Before this the company's name
   * was matched against the supplier book on the way in, so two spellings
   * of one dealer made two dealers — their stock and their balances split
   * between them, with nothing on screen to say so. An id cannot be
   * spelled two ways.
   */
  supplierId?: string | null
  tradeLicence?: string | null
  taxNumber?: string | null

  /**
   * Whether we write the invoice.
   *
   * False when the company sends its own: issuing a second document for
   * one transaction is how a purchase ends up counted twice.
   */
  selfBilled: boolean
  /** Their number, quoted rather than issued, when the document is theirs. */
  supplierInvoiceNo?: string | null

  /**
   * How this purchase is treated for VAT.
   *
   * A deliberate choice rather than always MARGIN. Alex: "Depends, let me
   * pick." A watch from a private individual carries no reclaimable input
   * VAT; one from a registered company may, and a document saying margin
   * scheme over a recoverable amount is wrong in the direction that costs
   * money.
   */
  vatScheme: VatScheme

  /** The watches, each with what it cost. At least one. */
  watches: PurchaseWatchInput[]

  currency: CurrencyCode
  paymentMethod: PaymentMethod
  bankAccountName?: string | null
  bankName?: string | null
  bankAccountNumber?: string | null
  bankIban?: string | null
  bankSwift?: string | null
  notes?: string | null
}

/** One watch on a purchase, in the words the invoice will print. */
export interface PurchaseWatchInput {
  brand: string
  model: string
  serial?: string | null
  year?: number | null
  /** What this one cost, in minor units of the purchase's currency. */
  amount: number
}

export interface PurchaseResult {
  purchaseId: string
  /** One per watch, in the order they were given. */
  watchIds: string[]
  stockNos: number[]
  invoiceNo: string
  customerId: string
}

/** What the whole purchase came to, which is the sum of its lines. */
export function totalOf(watches: readonly { amount: number }[]): number {
  return watches.reduce((sum, watch) => sum + (watch.amount || 0), 0)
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
  /*
   * The same rule the sale and commission screens use.
   *
   * This used to ask only about an identity document and an email, which
   * meant somebody who had bought a watch from us by phone, and came back
   * to sell one, opened a second account. The book is one book: a person
   * is found by whatever we happen to hold on them, not by which screen
   * they arrived at.
   */
  return findInBook({
    idNumber: input.idNumber,
    email: input.email,
    phone: input.phone,
    company: input.sellerKind === 'COMPANY' ? input.companyName : null,
    firstName: input.firstName,
    lastName: input.lastName,
  })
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
    /*
     * Buying from a business is a trade relationship, so the book says so.
     * Alex: "if marked as trade the customer should show as trade in the
     * customer book too."
     */
    if (input.sellerKind === 'COMPANY') await markTrade(found, actor)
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
    /*
     * A company we bought from is filed under its own name.
     *
     * This wrote the company away entirely — `company: null`, and a
     * customer type of RETAIL whoever we had bought from. So every
     * business the firm bought stock from went into the book as a private
     * individual with whatever name happened to be on the paperwork, and
     * the next purchase from the same company opened another one.
     */
    lastName: input.lastName.trim()
      || (input.sellerKind === 'COMPANY' ? (input.companyName?.trim() ?? '') : ''),
    company: input.sellerKind === 'COMPANY' ? (input.companyName?.trim() || null) : null,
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
    customerType: input.sellerKind === 'COMPANY' ? 'TRADE' : 'RETAIL',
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
/**
 * A dealer on the supplier book, by id.
 *
 * Deleted ones are not offered, because a purchase filed against a
 * supplier somebody has retired is a purchase nobody will find again.
 */
async function supplierById(id: string): Promise<{ id: string; name: string } | null> {
  const [row] = await db.select({ id: suppliers.id, name: suppliers.name })
    .from(suppliers)
    .where(and(eq(suppliers.id, id), isNull(suppliers.deletedAt)))
    .limit(1)
  return row ?? null
}

export function refusalFor(input: PurchaseInput): { message: string; fields: Record<string, string> } | null {
  if (input.watches.length === 0) {
    return {
      message: 'A purchase is of at least one watch.',
      fields: { watches: 'Add the watch you are buying.' },
    }
  }
  /*
   * Every line, not just the total.
   *
   * One watch on a three-watch invoice entered as nothing would pass a
   * check on the total and then carry a cost of zero into every margin
   * it ever appears in — a watch that looks like pure profit forever.
   */
  if (input.watches.some((watch) => !(watch.amount > 0))) {
    return {
      message: 'Every watch on a purchase needs a price.',
      fields: { watches: 'One of them has no price on it.' },
    }
  }
  if (input.watches.some((watch) => !watch.model.trim())) {
    return {
      message: 'The invoice describes each watch, so each needs a reference.',
      fields: { watches: 'One of them has no reference.' },
    }
  }
  if (input.sellerKind === 'COMPANY') {
    if (!input.customerId && !input.supplierId?.trim() && !input.companyName?.trim()) {
      return {
        message: 'A company purchase is made out to the company.',
        fields: { companyName: 'Enter the company’s name.' },
      }
    }
  } else if (!input.customerId && !(input.firstName.trim() && input.lastName.trim())) {
    return {
      message: 'A self-billing invoice is made out to a named person.',
      fields: { lastName: 'Enter the seller’s name.' },
    }
  }

  /*
   * The address is on the document, so it is needed when we write the
   * document — and not otherwise. A company invoicing us has put its own
   * address on its own invoice, and demanding it again is asking for
   * something nobody needs.
   */
  if (input.selfBilled && !input.customerId && !input.addressLine1.trim()) {
    return {
      message: 'The invoice prints the seller’s address, so it needs one.',
      fields: { addressLine1: 'Enter their address.' },
    }
  }

  if (!input.selfBilled && !input.supplierInvoiceNo?.trim()) {
    return {
      message: 'If they invoiced you, the purchase needs their invoice number.',
      fields: { supplierInvoiceNo: 'Enter the number on their invoice.' },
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

  if (input.selfBilled && input.invoiceNo?.trim() && numericPart(input.invoiceNo) === null) {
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
  const total = totalOf(input.watches)
  const { base: amountBase, fxRate } = inBase(total, input.currency, rates)
  const { ownerId, locationId } = await houseStock()

  const customerId = await sellerRecord(input, actor)

  /*
   * What to call them on the document and in the stock book.
   *
   * A company trades under its name; a person has two. The stock book's
   * supplier is whichever of those it is, because "where this watch came
   * from" is answered by the trading name, not by whoever signed.
   */
  const [seller] = await db.select({
    firstName: customers.firstName, lastName: customers.lastName, company: customers.company,
  }).from(customers).where(eq(customers.id, customerId)).limit(1)

  const sellerName = input.sellerKind === 'COMPANY'
    ? (seller?.company?.trim() || input.companyName?.trim() || 'Unnamed company')
    : (`${seller?.firstName ?? ''} ${seller?.lastName ?? ''}`.trim()
      || `${input.firstName} ${input.lastName}`.trim())

  /*
   * An individual gets the supplier row tied to their customer record and
   * marked as what it is; a company gets an ordinary supplier.
   *
   * Before this, both went through `createOrFindSupplier` by name — so
   * every private seller the business bought from appeared in the list of
   * businesses to buy from, indistinguishable from a real dealer, and a
   * second row appeared the moment somebody's name was typed differently.
   */
  /*
   * A dealer chosen from the book is that dealer, full stop.
   *
   * Matching by name is the fallback for one somebody has just typed, and
   * only that: given an id, nothing here gets to decide it meant somebody
   * else. `createOrFindSupplier` stays for the typed case, and for the
   * trade purchases recorded before this screen had a picker.
   */
  const chosen = input.sellerKind === 'COMPANY' && input.supplierId?.trim()
    ? await supplierById(input.supplierId.trim())
    : null
  if (input.sellerKind === 'COMPANY' && input.supplierId?.trim() && !chosen) {
    throw new ValidationError('That dealer is no longer on the supplier book.', {
      companyName: 'Choose a dealer, or type a name to add one.',
    })
  }

  const supplier = input.sellerKind === 'COMPANY'
    ? (chosen ?? await createOrFindSupplier(sellerName, actor))
    : { id: await privateSellerFor(customerId, actor), name: sellerName }

  /*
   * Our sequence is ours only when the document is.
   *
   * A purchase the company invoiced carries their number, quoted, and
   * takes none of ours — otherwise every such purchase would consume a
   * number from a sequence that is supposed to count documents we wrote.
   */
  const invoiceNo = input.selfBilled
    ? (input.invoiceNo?.trim() || await suggestInvoiceNo())
    : (input.supplierInvoiceNo?.trim() ?? '')

  if (input.selfBilled) {
    /*
     * Spelled out rather than left to the unique index alone, because the
     * index raises a constraint violation and this raises a sentence.
     */
    const [clash] = await db.select({ id: watchPurchases.id })
      .from(watchPurchases)
      .where(and(
        eq(watchPurchases.invoiceNo, invoiceNo),
        eq(watchPurchases.selfBilled, true),
        isNull(watchPurchases.deletedAt),
      ))
      .limit(1)
    if (clash) {
      throw new ValidationError(`Invoice ${invoiceNo} has already been issued.`, {
        invoiceNo: 'Use a number that has not been used.',
      })
    }
  }

  const result = await withTransaction(async () => {
    const purchaseId = newId('pur')
    const watchIds: string[] = []
    const stockNos: number[] = []

    /*
     * The purchase first, then the watches that hang off it.
     *
     * Not a stylistic ordering: `watch_purchase_lines.purchase_id` is a
     * foreign key, Postgres checks it on the statement rather than at
     * commit, and inserting a line before its purchase exists fails
     * outright. Writing the lines first typechecked perfectly and died
     * on contact with a database — which is why this was found by
     * calling the service for real and could not have been found by
     * reading it.
     */
    await db.insert(watchPurchases).values({
      id: purchaseId,
      invoiceNo,
      invoiceDate: input.invoiceDate,
      customerId,
      supplierId: supplier.id,
      sellerKind: input.sellerKind,
      companyName: input.companyName?.trim() || null,
      tradeLicence: input.tradeLicence?.trim() || null,
      taxNumber: input.taxNumber?.trim() || null,
      selfBilled: input.selfBilled,
      supplierInvoiceNo: input.supplierInvoiceNo?.trim() || null,
      amount: total,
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
      vatScheme: input.vatScheme,
      notes: input.notes?.trim() || null,
      createdById: actor.id,
    })


    for (const [index, line] of input.watches.entries()) {
      const brand = await createOrFindBrand(line.brand.trim() || 'Unknown', actor)
      const { base: lineBase } = inBase(line.amount, input.currency, rates)
      const watchId = newId('wch')
      const stockNo = await nextStockNo()

      await db.insert(watches).values({
        id: watchId,
        stockNo,
        brandId: brand.id,
        model: line.model.trim(),
        serial: line.serial?.trim() || null,
        year: line.year ?? null,
        supplierId: supplier.id,
        ownerId,
        locationId,
        purchaseDate: input.invoiceDate,
        /*
         * This watch's own price, not a share of the total.
         *
         * Two watches on one invoice are rarely worth the same, and a
         * cost divided evenly is an invented figure that then follows
         * each of them through every margin the business reports.
         */
        purchaseAmount: line.amount,
        purchaseCurrency: input.currency,
        purchaseFxRate: fxRate,
        purchasePriceGbp: lineBase,
        status: 'IN_STOCK',
        // Whatever the purchase is treated as, the watch carries it: the
        // scheme travels with the watch, and the two must never disagree.
        vatScheme: input.vatScheme,
        createdById: actor.id,
        notes: input.selfBilled
          ? `Bought from ${sellerName} on self-billing invoice ${invoiceNo}.`
          : `Bought from ${sellerName} on their invoice ${invoiceNo || '(no number)'}.`,
      })

      watchIds.push(watchId)
      stockNos.push(stockNo)

      await db.insert(watchPurchaseLines).values({
        id: newId('wpl'),
        purchaseId,
        watchId,
        amount: line.amount,
        amountBase: lineBase,
        sortOrder: index,
      })
    }

    await recordAudit({
      entityType: 'Watch', entityId: watchIds[0]!, action: 'CREATE', actorId: actor.id,
      summary: stockNos.length === 1
        ? `Stock ${stockNos[0]} bought from ${sellerName} on invoice ${invoiceNo || '(no number)'}`
        : `${stockNos.length} watches bought from ${sellerName} on invoice ${invoiceNo || '(no number)'}`
          + ` (stock ${stockNos.join(', ')})`,
    })

    logger.info('retail purchase recorded', {
      purchaseId, watches: watchIds.length, invoiceNo, actorId: actor.id,
    })

    return { purchaseId, watchIds, stockNos, invoiceNo, customerId }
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
  await copyToSheet(result, input, sellerName, rates)
  return result
}

/**
 * The rows the sheet gets, assembled where the purchase is known.
 *
 * One row per watch, not per purchase. A spreadsheet is a thing people
 * sort and total, and a three-watch invoice on one line would hide two
 * of the watches from every filter in it — the stock number, the
 * reference and the serial are exactly what somebody searches a sheet
 * for. The invoice number repeats down the rows, which is how a ledger
 * has always shown one document covering several items.
 *
 * What the row does NOT carry is enforced by `sheetRow`, which has no
 * column for it. This only hands over what it is asked for.
 */
async function copyToSheet(
  result: PurchaseResult,
  input: PurchaseInput,
  sellerName: string,
  rates: Awaited<ReturnType<typeof getRateTable>>,
): Promise<void> {
  try {
    const { appendPurchase } = await import('./google-sheets')
    for (const [index, line] of input.watches.entries()) {
      const stockNo = result.stockNos[index]
      if (stockNo === undefined) continue
      await appendPurchase({
        invoiceNo: result.invoiceNo || '(theirs)',
        invoiceDate: input.invoiceDate,
        sellerName,
        sellerPhone: input.phone?.trim() || null,
        sellerEmail: input.email?.trim() || null,
        stockNo,
        brand: line.brand.trim() || null,
        reference: line.model.trim(),
        serial: line.serial?.trim() || null,
        amount: line.amount,
        currency: input.currency,
        amountBase: inBase(line.amount, input.currency, rates).base,
        paymentMethod: input.paymentMethod,
        vatScheme: input.vatScheme,
        recordedBy: null,
      })
    }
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
  /** How many watches it covers, and their stock numbers. */
  watches: number
  stockNos: number[]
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
    amount: watchPurchases.amount,
    currency: watchPurchases.currency,
    amountBase: watchPurchases.amountBase,
    paymentMethod: watchPurchases.paymentMethod,
  })
    .from(watchPurchases)
    .innerJoin(customers, eq(customers.id, watchPurchases.customerId))
    .where(isNull(watchPurchases.deletedAt))
    .orderBy(desc(watchPurchases.invoiceDate))
    .limit(limit)

  /*
   * The stock numbers, in one query rather than one per purchase.
   *
   * A ledger of a hundred purchases would otherwise be a hundred and one
   * round trips, which is the kind of thing that is invisible in
   * development and obvious on a showroom connection.
   */
  const byPurchase = new Map<string, number[]>()
  if (rows.length > 0) {
    const lines = await db.select({
      purchaseId: watchPurchaseLines.purchaseId,
      stockNo: watches.stockNo,
    })
      .from(watchPurchaseLines)
      .innerJoin(watches, eq(watches.id, watchPurchaseLines.watchId))
      .where(inArray(watchPurchaseLines.purchaseId, rows.map((row) => row.id)))
      .orderBy(asc(watchPurchaseLines.sortOrder))
    for (const line of lines) {
      byPurchase.set(line.purchaseId, [...(byPurchase.get(line.purchaseId) ?? []), line.stockNo])
    }
  }

  return rows.map((row) => ({
    id: row.id,
    invoiceNo: row.invoiceNo,
    invoiceDate: row.invoiceDate,
    sellerName: `${row.firstName ?? ''} ${row.lastName ?? ''}`.trim() || 'Unnamed seller',
    watches: byPurchase.get(row.id)?.length ?? 0,
    stockNos: byPurchase.get(row.id) ?? [],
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
  })
    .from(watchPurchases)
    .where(and(eq(watchPurchases.id, id), isNull(watchPurchases.deletedAt)))
    .limit(1)

  if (!row) throw new NotFoundError('Purchase')

  /*
   * Every watch on it, because a purchase is now lines.
   *
   * All of them or none: taking two of three off the book would leave a
   * purchase whose total no longer matches what it covers, which is a
   * figure nobody can reconcile afterwards.
   */
  const lines = await db.select({
    watchId: watchPurchaseLines.watchId,
    stockNo: watches.stockNo,
    status: watches.status,
  })
    .from(watchPurchaseLines)
    .innerJoin(watches, eq(watches.id, watchPurchaseLines.watchId))
    .where(eq(watchPurchaseLines.purchaseId, id))

  const gone = lines.find((line) => line.status === 'SOLD' || line.status === 'SALE_AGREED')
  if (gone) {
    throw new ValidationError(
      `Stock ${gone.stockNo} has already been sold, so this purchase cannot be removed.`,
      { purchase: 'Void the sale first if this needs undoing.' },
    )
  }

  for (const line of lines) {
    const [sold] = await db.select({ id: sales.id })
      .from(sales)
      .where(and(eq(sales.watchId, line.watchId), isNull(sales.deletedAt), isNull(sales.voidedAt)))
      .limit(1)
    if (sold) {
      throw new ValidationError(
        `Stock ${line.stockNo} has a sale against it, so this purchase cannot be removed.`,
        { purchase: 'Void the sale first if this needs undoing.' },
      )
    }
  }

  const now = new Date()
  await withTransaction(async () => {
    await db.update(watchPurchases)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(watchPurchases.id, id))
    for (const line of lines) {
      await db.update(watches)
        .set({ deletedAt: now, updatedAt: now })
        .where(eq(watches.id, line.watchId))
    }

    await recordAudit({
      entityType: 'Watch', entityId: lines[0]?.watchId ?? id, action: 'DELETE', actorId: actor.id,
      summary: `Stock ${lines.map((line) => line.stockNo).join(', ')} removed`
        + ` with purchase invoice ${row.invoiceNo || '(theirs)'}`,
    })
  })

  logger.info('retail purchase deleted', {
    purchaseId: id, watches: lines.length, invoiceNo: row.invoiceNo, actorId: actor.id,
  })
}

/** Everything the invoice document needs, in two reads. */
export async function purchaseForInvoice(id: string) {
  const [row] = await db.select({
    id: watchPurchases.id,
    invoiceNo: watchPurchases.invoiceNo,
    invoiceDate: watchPurchases.invoiceDate,
    amount: watchPurchases.amount,
    currency: watchPurchases.currency,
    paymentMethod: watchPurchases.paymentMethod,
    vatScheme: watchPurchases.vatScheme,
    sellerKind: watchPurchases.sellerKind,
    companyName: watchPurchases.companyName,
    tradeLicence: watchPurchases.tradeLicence,
    taxNumber: watchPurchases.taxNumber,
    selfBilled: watchPurchases.selfBilled,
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
  })
    .from(watchPurchases)
    .innerJoin(customers, eq(customers.id, watchPurchases.customerId))
    .where(and(eq(watchPurchases.id, id), isNull(watchPurchases.deletedAt)))
    .limit(1)

  if (!row) throw new NotFoundError('Purchase')

  /*
   * The lines, in the order they were listed.
   *
   * So a reissued invoice reads the same as the one the seller is
   * holding — a document that reorders itself between printings is one
   * nobody can check against their copy.
   */
  const lines = await db.select({
    stockNo: watches.stockNo,
    model: watches.model,
    serial: watches.serial,
    brandName: brands.name,
    amount: watchPurchaseLines.amount,
  })
    .from(watchPurchaseLines)
    .innerJoin(watches, eq(watches.id, watchPurchaseLines.watchId))
    .innerJoin(brands, eq(brands.id, watches.brandId))
    .where(eq(watchPurchaseLines.purchaseId, id))
    .orderBy(asc(watchPurchaseLines.sortOrder))

  return { ...row, lines }
}
