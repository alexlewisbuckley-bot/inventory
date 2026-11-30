import { z } from 'zod'
import { MAX_DISCOUNT_BPS } from './partner-rate'
import type { FilterClause } from './filters'
import {
  ACTIVITY_DIRECTIONS, ACTIVITY_TYPES, BASE_CURRENCY, BOX_PAPERS, CONDITIONS, CONTACT_CHANNELS,
  CURRENCIES, CUSTOMER_STATUSES, CUSTOMER_TIERS, CUSTOMER_TYPES, DEAL_STAGES, DEFAULT_PRODUCT_TYPE,
  DELIVERY_STATUSES, DENSITIES, ENTITY_TYPES, ID_DOCUMENT_KINDS, LEAD_SOURCES, LOCATION_TYPES,
  OWNER_TYPES, PAYMENT_STATUSES,
  PAYMENT_TERMS, PRIORITIES, PRODUCT_TYPES,
  REQUEST_STATUSES, ROLES, SALE_CHANNELS, TASK_KINDS, TASK_STATUSES, THEMES, WATCH_STATUSES,
} from './enums'

/**
 * Request validation.
 *
 * Every server action and API route parses its input through a schema here.
 * Schemas are the single source of truth for shape *and* for the error copy
 * shown to users, so messages stay consistent across the app.
 */

/**
 * An amount as the form actually posts it.
 *
 * The money inputs group thousands while they are typed — 9500 shows as
 * "9,500", which is the point of the control, since a mis-scanned 13105.51 is
 * one keystroke from a ten-times pricing error. The intake form posts that
 * string verbatim, and `z.coerce.number()` reads "9,500" as NaN: every
 * purchase over £999 entered by hand was rejected as "must be a number" while
 * the field plainly showed one. The quick-sell dialog escaped it only because
 * it parses the value itself before building its FormData.
 *
 * Stripped here rather than in each form, because the server should accept
 * what its own controls produce — and the next form to use MoneyField would
 * otherwise reintroduce this.
 */
const ungrouped = (value: unknown) =>
  (typeof value === 'string' ? value.replace(/[\s,]/g, '') : value)

const money = (label: string) =>
  z.preprocess(
    ungrouped,
    z.coerce.number({ invalid_type_error: `${label} must be a number.` })
      .min(0, `${label} cannot be negative.`)
      .max(100_000_000, `${label} looks too large — please check.`),
  )

/**
 * Optional money.
 *
 * Two rules, both load-bearing:
 *  1. Empty input is collapsed to null in `preprocess`.
 *  2. `z.null()` is the FIRST union branch. `z.coerce.number()` turns both ''
 *     and null into 0, and 0 satisfies `.min(0)`, so if the numeric branch is
 *     tried first it wins and a blank price is silently stored as zero —
 *     making an unpriced watch look priced at nothing and reporting a large
 *     false loss. Never put a coercing schema first in a union that can
 *     receive empty input.
 */
const optionalMoney = (label: string) =>
  z.preprocess(
    (value) => (value === '' || value === null || value === undefined ? null : value),
    z.union([z.null(), money(label)]),
  ).optional()

const trimmed = z.string().trim()
/**
 * A whole number that may be left blank.
 *
 * The null branch is tried first for the same reason `optionalMoney` does it:
 * `z.coerce.number()` turns '' into 0, and a case size of 0mm reads as a fact.
 */
const optionalWhole = (label: string) =>
  z.preprocess(
    (value) => (value === '' || value === null || value === undefined ? null : value),
    z.union([z.null(), z.coerce.number({ invalid_type_error: `${label} must be a number.` }).int().positive().max(100_000)]),
  ).optional().transform((v) => (v === undefined ? null : v))

const optionalText = (max = 500) =>
  z.union([trimmed.max(max), z.literal('')]).optional().transform((v) => (v ? v : null))

export const emailSchema = trimmed.min(1, 'Email address is required.').email('Enter a valid email address.')
  .max(255).toLowerCase()

/** An email that may be left blank, stored as null rather than an empty string. */
const optionalEmail = z.union([
  trimmed.email('Enter a valid email address.').max(255).toLowerCase(),
  z.literal(''),
]).optional().transform((v) => (v ? v : null))

/**
 * A reference that may be left unset.
 *
 * A select posted with nothing chosen sends '', which is not a missing value
 * to a foreign key — it is a row id that does not exist. Normalising it to
 * null here is what keeps an unanswered question out of the database as a
 * failed insert.
 */
const optionalId = z.union([trimmed.max(40), z.literal('')])
  .optional().transform((v) => (v ? v : null))

// --- Auth ------------------------------------------------------------------

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required.').max(200),
  redirectTo: z.string().startsWith('/').optional(),
})
export type LoginInput = z.infer<typeof loginSchema>

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password.'),
  newPassword: z.string().min(10, 'Use at least 10 characters.').max(200),
  confirmPassword: z.string(),
}).refine((d) => d.newPassword === d.confirmPassword, {
  message: 'The two passwords do not match.', path: ['confirmPassword'],
})

// --- Watches ---------------------------------------------------------------

const watchCreateBase = z.object({
  /**
   * Defaulted rather than required, so every existing caller — the importer,
   * the sourcing hand-off, an older bookmarked form post — keeps working and
   * lands a watch, which is what all of them meant.
   */
  productType: z.enum(PRODUCT_TYPES).default(DEFAULT_PRODUCT_TYPE),
  brandId: trimmed.min(1, 'Choose a brand.'),
  model: trimmed.min(1, 'Reference number is required.').max(80),
  modelName: optionalText(80),
  /** "Hulk", "Pepsi" — short by nature, so shorter than the model name. */
  nickname: optionalText(40),
  serial: optionalText(60),
  // Same null-branch-first rule as optionalMoney above.
  year: z.preprocess(
    (value) => (value === '' || value === null || value === undefined ? null : value),
    z.union([
      z.null(),
      z.coerce.number().int().min(1900, 'Year looks too early.').max(new Date().getFullYear() + 1),
    ]),
  ).optional(),
  condition: z.enum(CONDITIONS).default('UNKNOWN'),
  // Full set unless somebody says otherwise: the shop buys full sets, so
  // UNKNOWN on 99% of rows was noise rather than caution. A want keeps
  // UNKNOWN, where it means "no preference" and is a real answer.
  boxPapers: z.enum(BOX_PAPERS).default('FULL_SET'),
  /**
   * Who the watch was bought from, which is not always a business.
   *
   * TRADE wants a supplier; RETAIL wants a person. Defaulted to TRADE so
   * every caller that predates the choice — the importer, the photo
   * intake, the scripts — keeps behaving exactly as it did.
   */
  sourceKind: z.enum(['TRADE', 'RETAIL']).default('TRADE'),
  /** Required for a trade purchase; checked below, not here. */
  supplierId: z.string().trim().optional().or(z.literal('')).transform((v) => v || ''),
  /** A retail seller already in the book, picked rather than typed. */
  sellerCustomerId: z.string().trim().optional().or(z.literal('')).transform((v) => v || ''),
  /*
   * What the business has to be able to say about somebody it bought from.
   *
   * Deliberately the short list. The purchase screen takes an identity
   * document and issues a self-billing invoice, and that is where a deal
   * needing paperwork belongs; this is the counter, where the useful
   * question is whether the person can be found again.
   */
  sellerFirstName: optionalText(80),
  sellerLastName: optionalText(80),
  sellerEmail: z.union([emailSchema, z.literal('')]).optional().transform((v) => (v ? v : null)),
  sellerPhone: optionalText(40),
  sellerAddressLine1: optionalText(160),
  sellerCity: optionalText(80),
  sellerCountry: optionalText(80),
  purchaseDate: z.coerce.date({ invalid_type_error: 'Enter a valid purchase date.' })
    .max(new Date(Date.now() + 86_400_000), 'Purchase date cannot be in the future.'),
  /**
   * Prices are captured in the currency they were agreed in. The service
   * converts to the GBP base through the managed rate table — doing it here
   * would need a database read inside a validator.
   */
  purchaseAmount: money('Purchase price'),
  purchaseCurrency: z.enum(CURRENCIES).default(BASE_CURRENCY),
  estSaleAmount: optionalMoney('Retail price'),
  estSaleCurrency: z.enum(CURRENCIES).default(BASE_CURRENCY),
  /**
   * What another dealer is quoted. Optional: plenty of stock is never offered
   * to the trade, and an empty field says that where a zero would not.
   *
   * Not validated against the other two here. Trade below cost is a loss
   * somebody may be taking deliberately to clear a piece, and trade above
   * retail is a mistake — but both are judgements about a deal, not about
   * whether the form can be submitted, and the second is caught where it
   * belongs, in front of the person typing it.
   */
  tradeAmount: optionalMoney('Trade price'),
  tradeCurrency: z.enum(CURRENCIES).default(BASE_CURRENCY),
  locationId: trimmed.min(1, 'Choose a location.'),
  /**
   * Optional, unlike the location. A watch always sits somewhere, but the
   * entity it belongs to may genuinely not be settled at the moment it is
   * booked in — and a required field here would be answered by picking
   * whichever owner is first in the list.
   */
  ownerId: optionalId,
  /**
   * The specification. Every field optional, because a watch is booked in from
   * an invoice long before anybody has it in hand to measure.
   */
  caseSizeMm: optionalWhole('Case size'),
  caseMaterial: optionalText(60),
  dial: optionalText(60),
  dialStyle: optionalText(60),
  bracelet: optionalText(60),
  movement: optionalText(60),
  waterResistanceM: optionalWhole('Water resistance'),
  /** Read by a customer on a reseller's page; `notes` stays internal. */
  description: optionalText(1200),
  notes: optionalText(2000),
})
export type WatchCreateInput = z.infer<typeof watchCreateSchema>

/**
 * One of the two has to be answered, and which one depends on the choice.
 *
 * Done as a refinement rather than two schemas, so the error lands on the
 * field the person is looking at instead of on the form as a whole.
 */
export const watchCreateSchema = watchCreateBase.superRefine((value, ctx) => {
  if (value.sourceKind === 'TRADE' && !value.supplierId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['supplierId'], message: 'Choose a supplier.' })
  }
  if (
    value.sourceKind === 'RETAIL'
    && !value.sellerCustomerId
    && !value.sellerFirstName?.trim()
    && !value.sellerLastName?.trim()
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom, path: ['sellerLastName'], message: 'Enter their name.',
    })
  }
})

export const watchUpdateSchema = watchCreateBase.partial().extend({
  id: trimmed.min(1),
  /** Optimistic-concurrency token read when the form was opened. */
  version: z.coerce.number().int().positive(),
  status: z.enum(WATCH_STATUSES).optional(),
  /**
   * The number the piece is called by.
   *
   * Absent from the create schema on purpose — it is allocated server-side
   * inside the transaction so two concurrent intakes cannot claim one — but
   * correctable afterwards, because the accounts own the numbering and a
   * figure the business reconciles against cannot be unchangeable here.
   */
  stockNo: z.coerce.number().int().min(1).max(9_999_999).optional(),
})
export type WatchUpdateInput = z.infer<typeof watchUpdateSchema>

export const watchMoveSchema = z.object({
  watchIds: z.array(trimmed.min(1)).min(1, 'Select at least one watch.').max(200),
  toLocationId: trimmed.min(1, 'Choose a destination.'),
  reason: optionalText(300),
})

export const watchPriceSchema = z.object({
  id: trimmed.min(1),
  estSaleAmount: money('Retail price'),
  estSaleCurrency: z.enum(CURRENCIES).default(BASE_CURRENCY),
})

/**
 * One field, changed in place on the list.
 *
 * Deliberately narrow. The full update schema accepts the whole record, and
 * an action that took it would let a single mis-shaped call from a cell
 * rewrite a watch. This names the four fields that can be corrected from a
 * cell and nothing else, so what the action is allowed to touch is visible
 * here rather than inferred from the caller.
 */
/**
 * What a listing is made of.
 *
 * Everything on this list is read by the Shopify mirror and shown to a
 * customer: the title, the structured fields the storefront filters on, and
 * the prose under them. Cost, owner and supplier are deliberately not here —
 * this is the content side of a watch, and an editor built for speed should
 * not be a place where a price can be changed by a stray keystroke.
 */
export const CONTENT_FIELDS = [
  'modelName', 'nickname', 'model', 'year', 'dial', 'dialStyle', 'caseMaterial', 'caseSizeMm',
  'bracelet', 'movement', 'waterResistanceM', 'condition', 'boxPapers',
  'description',
] as const
export type ContentField = (typeof CONTENT_FIELDS)[number]

export const watchAmendSchema = z.discriminatedUnion('field', [
  z.object({
    field: z.literal('purchase'),
    id: trimmed.min(1),
    amount: money('Cost'),
    currency: z.enum(CURRENCIES).default(BASE_CURRENCY),
  }),
  z.object({
    field: z.literal('trade'),
    id: trimmed.min(1),
    amount: money('Trade price'),
    currency: z.enum(CURRENCIES).default(BASE_CURRENCY),
  }),
  z.object({
    field: z.literal('year'),
    id: trimmed.min(1),
    // The same bounds the create form uses: a plausible year, or cleared.
    year: z.coerce.number().int().min(1900, 'Enter a year from 1900 onwards.')
      .max(new Date().getFullYear() + 1, 'That year is in the future.')
      .nullable(),
  }),
  z.object({
    field: z.literal('serial'),
    id: trimmed.min(1),
    serial: optionalText(60),
  }),
  /**
   * The number the piece is called by.
   *
   * It used to be unchangeable anywhere — not the form, not a cell, not even
   * the importer, which refused a number it did not already know. That was
   * right while nothing else owned the numbering. The accounts do, and a
   * figure the business is reconciled against has to be correctable here
   * rather than only by rebuilding the row.
   *
   * Not nullable and not blank: every watch has one, and the sequence is
   * what the stock list is read in.
   */
  z.object({
    field: z.literal('stockNo'),
    id: trimmed.min(1),
    stockNo: z.coerce.number({ invalid_type_error: 'Enter a stock number.' })
      .int('A stock number is a whole number.')
      .min(1, 'A stock number starts at 1.')
      .max(9_999_999, 'That stock number is too long.'),
  }),
  /**
   * The fields a listing is made of, amended one cell at a time.
   *
   * One variant for eleven fields rather than eleven variants, because they
   * are one job: filling in what the shop will show. The alternative is a
   * discriminated union a screen long whose arms differ only in a key, and a
   * twelfth field meaning a change in four files.
   *
   * The value arrives as the string a cell held, and is coerced per key —
   * which is what lets a grid of mixed types have one save path and one
   * error message, instead of each column knowing how to talk to the server.
   */
  z.object({
    field: z.literal('content'),
    id: trimmed.min(1),
    key: z.enum(CONTENT_FIELDS),
    value: z.string().max(400, 'That is longer than the shop will show.'),
  }),
])


export type WatchAmendInput = z.infer<typeof watchAmendSchema>

export const saleCreateSchema = z.object({
  watchId: trimmed.min(1),
  invoiceNo: trimmed.min(1, 'Invoice number is required.').max(40),
  saleDate: z.coerce.date({ invalid_type_error: 'Enter a valid sale date.' })
    .max(new Date(Date.now() + 86_400_000), 'Sale date cannot be in the future.'),
  /** The amount as actually agreed, in the currency it was agreed in. */
  saleAmount: money('Sale amount'),
  saleCurrency: z.enum(CURRENCIES).default(BASE_CURRENCY),
  channel: z.enum(SALE_CHANNELS).default('RETAIL'),
  /**
   * Who bought it. Required in substance if not in schema — the quick-sell path
   * asks for it, because "who has this watch now?" is the first question when
   * one comes back and the ledger could not previously answer it.
   */
  customerName: optionalText(120),
  customerCompany: optionalText(160),
  customerEmail: z.union([emailSchema, z.literal('')]).optional().transform((v) => (v ? v : null)),
  customerPhone: optionalText(40),
  customerCountry: optionalText(80),
  /**
   * The customer record this sale belongs to.
   *
   * Optional, and the free-text fields above stay: a walk-in paying cash may
   * leave nothing behind, and sales recorded before the customer book existed
   * must keep reading correctly. When it is set, the name fields are filled
   * from the record rather than typed twice.
   */
  customerId: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
  /** The pipeline deal this closes, if the sale came from one. */
  dealId: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
  /**
   * A buyer who is not on the book yet.
   *
   * Filling these in creates the customer record and links the sale to it.
   * Capturing a name against a sale and nowhere else is how a ledger and a
   * customer book end up describing the same person and agreeing on nothing.
   */
  buyerFirstName: optionalText(80),
  buyerLastName: optionalText(80),
  buyerCountry: optionalText(60),
  buyerAddressLine1: optionalText(120),
  buyerAddressLine2: optionalText(120),
  buyerCity: optionalText(80),
  buyerPostcode: optionalText(20),
  /**
   * Identification taken at the point of sale, which is the point at which it
   * is actually obtainable: the document is in the room.
   */
  buyerIdKind: z.enum(ID_DOCUMENT_KINDS).optional().or(z.literal('')).transform((v) => v || null),
  buyerIdNumber: optionalText(60),
  buyerIdExpiresOn: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
  buyerIdIssuer: optionalText(60),
  buyerTier: z.enum(CUSTOMER_TIERS).default('STANDARD'),
  buyerType: z.enum(CUSTOMER_TYPES).default('RETAIL'),
  buyerLeadSource: z.enum(LEAD_SOURCES).default('UNKNOWN'),
  paymentStatus: z.enum(PAYMENT_STATUSES).default('PAID'),
  deliveryStatus: z.enum(DELIVERY_STATUSES).default('COLLECTED'),
  depositGbp: z.union([money('Deposit'), z.literal('')]).optional()
    .transform((v) => (typeof v === 'number' ? v : null)),
  notes: optionalText(1000),
  /**
   * Who sold it, as against who is typing this in.
   *
   * Optional, and empty means "not recorded" rather than anybody in
   * particular. A sale booked in a hurry with the field left alone must not
   * quietly credit whoever was at the keyboard.
   */
  soldById: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
})
export type SaleCreateInput = z.infer<typeof saleCreateSchema>

/**
 * Correcting a sale that has already been booked.
 *
 * The invoice number is typed by hand at the point of sale, against a watch
 * leaving the building and a customer standing there, and it goes on a piece
 * of paper. It gets mistyped. Until now the only remedy was to void the sale
 * and record it again, which discards the row the customer's invoice refers
 * to, breaks the activity written on to their timeline, and leaves two
 * entries in the ledger where one thing happened.
 *
 * Narrower than `saleCreateSchema` on purpose. This corrects what was written
 * down about a sale; it does not re-point it at a different watch, invent a
 * buyer, or take identity documents — those are the sale happening, not the
 * paperwork being wrong, and a void is the honest answer to getting them
 * wrong. The customer's own contact details are left out for the same reason:
 * they live on the customer record, which is editable in the customer book,
 * and two editable copies of a phone number is how they come to disagree.
 */
export const saleAmendSchema = z.object({
  id: trimmed.min(1),
  invoiceNo: trimmed.min(1, 'Invoice number is required.').max(40),
  saleDate: z.coerce.date({ invalid_type_error: 'Enter a valid sale date.' })
    .max(new Date(Date.now() + 86_400_000), 'Sale date cannot be in the future.'),
  saleAmount: money('Sale amount'),
  saleCurrency: z.enum(CURRENCIES).default(BASE_CURRENCY),
  channel: z.enum(SALE_CHANNELS),
  paymentStatus: z.enum(PAYMENT_STATUSES),
  deliveryStatus: z.enum(DELIVERY_STATUSES),
  /**
   * The ledger's own name column, which is not always a customer record: a
   * walk-in paying cash leaves a name and nothing else, and sales booked
   * before the customer book existed have only this.
   *
   * Correcting it now also files them: the name goes through the customer
   * book, so a row that read "No customer" stops reading it.
   *
   * Deliberately no `customerId` here. Re-pointing a sale at a different
   * buyer by id is not a typo, it is a different sale, and a void is the
   * honest way to say so — the name is what is being corrected, and the
   * filing is the consequence of correcting it.
   */
  customerName: optionalText(120),
  customerCompany: optionalText(160),
  notes: optionalText(1000),
  /**
   * Who sold it, as against who is typing this in.
   *
   * Optional, and empty means "not recorded" rather than anybody in
   * particular. A sale booked in a hurry with the field left alone must not
   * quietly credit whoever was at the keyboard.
   */
  soldById: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
  /**
   * What the watch cost, which is the stock record's figure rather than the
   * sale's.
   *
   * It is here because it is on the sales row — cost, sale, profit, margin,
   * side by side — and that is where somebody reading a margin they do not
   * believe goes looking for the wrong number. It stays the owner's to
   * change: the service refuses it without `watch:amend`, which Managers do
   * not hold, so a Manager correcting an invoice number cannot restate what
   * the business paid.
   *
   * Optional, because a correction that does not mention the cost must leave
   * it exactly as it was rather than rewriting it with whatever the form
   * happened to hold.
   */
  purchaseAmount: z.union([money('Cost'), z.literal('')]).optional()
    .transform((v) => (typeof v === 'number' ? v : null)),
  purchaseCurrency: z.enum(CURRENCIES).optional(),
})
export type SaleAmendInput = z.infer<typeof saleAmendSchema>

// --- Reference data --------------------------------------------------------

/**
 * A supplier as a counterparty.
 *
 * Only the trading name is required. Everything else is what you need to raise
 * a purchase order, pay an invoice and know who you are actually contracting
 * with — but demanding it up front would break the one-keystroke "add supplier"
 * from the watch form, and the paperwork usually arrives after the watch does.
 */
export const supplierSchema = z.object({
  name: trimmed.min(1, 'Supplier name is required.').max(120),
  legalName: optionalText(160),
  entityType: z.enum(ENTITY_TYPES).default('UNKNOWN'),
  registrationNo: optionalText(60),
  vatNo: optionalText(40),
  website: optionalText(200),

  contactName: optionalText(120),
  contactRole: optionalText(120),
  contactEmail: z.union([emailSchema, z.literal('')]).optional().transform((v) => (v ? v : null)),
  contactPhone: optionalText(40),

  /**
   * The officer of the company, kept apart from the sales contact above.
   *
   * Still optional at this layer, for the same reason as everything else here:
   * a supplier can be created with nothing but a name from the watch form, and
   * refusing that would break the intake it exists to serve. It is required
   * before you can trade with them, which is a different thing and is enforced
   * where that decision is made rather than at the point of typing a name.
   */
  directorName: optionalText(120),
  directorRole: optionalText(120),
  directorDob: z.union([
    z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date picker.'), z.literal(''),
  ]).optional().transform((v) => (v ? v : null)),

  addressLine1: optionalText(160),
  addressLine2: optionalText(160),
  city: optionalText(80),
  postcode: optionalText(20),
  country: optionalText(80),

  paymentTerms: z.enum(PAYMENT_TERMS).default('UNKNOWN'),
  defaultCurrency: z.enum(CURRENCIES).default(BASE_CURRENCY),

  notes: optionalText(1000),
  isActive: z.coerce.boolean().default(true),
  publishToStorefront: z.coerce.boolean().default(true),
})

/**
 * A colour a customer will actually see.
 *
 * Restricted to hex because the value is interpolated into a stylesheet on a
 * public page: anything else is a place to put something that is not a colour.
 */
/**
 * A website somebody typed, turned into one a browser will follow.
 *
 * Stored as plain text, "trendsourcing.com" becomes a *relative* href: the
 * browser resolves it against the page it is on, so the reseller's own logo
 * sent their customers to a path on our domain. People do not type schemes, so
 * this adds one rather than refusing the value, and then checks the result is
 * really http(s) — the same rule the navigation links follow, because these
 * are the same kind of link.
 */
const websiteUrl = z.union([z.string(), z.literal('')])
  .optional()
  .transform((value) => {
    const trimmed = (value ?? '').trim()
    if (!trimmed) return null
    // Something already carrying a scheme is left exactly as typed, so that
    // anything which is not http(s) is refused below rather than disguised by
    // a prefix: "https://javascript:alert(1)" is not a fixed link, it is a
    // broken one that passed a regex.
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return trimmed
    return `https://${trimmed}`
  })
  .refine((value) => {
    if (value === null) return true
    try {
      // Parsed rather than matched. A URL parser knows what a host is; a
      // regular expression that thinks it does is how "not a website" ends up
      // in an href.
      const url = new URL(value)
      return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.includes('.')
    } catch {
      return false
    }
  }, 'Enter a web address, such as example.com or https://example.com')

const hexColour = (label: string) =>
  trimmed.regex(/^#[0-9a-fA-F]{6}$/, `${label} must be a hex colour such as #04173A.`)

/**
 * A link the reseller puts in their own navigation.
 *
 * The href becomes an anchor on a public page, so the scheme is checked rather
 * than assumed: "javascript:" pasted out of somewhere is a script somebody
 * else's customers would run, and that has to be refused where it is written,
 * not escaped wherever it is rendered.
 */
export const navLinkSchema = z.object({
  label: trimmed.min(1).max(40),
  href: trimmed.max(300).refine(
    (value) => /^https?:\/\//i.test(value),
    'A link must start with http:// or https://',
  ),
})
export type NavLink = z.infer<typeof navLinkSchema>

/** Parse the stored JSON back into links, discarding anything malformed. */
export function parseNavLinks(raw: string | null): NavLink[] {
  if (!raw) return []
  try {
    const parsed = z.array(navLinkSchema).max(6).safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : []
  } catch {
    return []
  }
}

/**
 * A corporate partner and the rate they buy at.
 *
 * The rate arrives as a percentage, because that is what gets negotiated and
 * said out loud, and leaves as basis points, which is what every price is
 * then worked out from. Bounded well below anything plausible: the failure
 * being guarded against is somebody typing 80 meaning 8, which would quote
 * the next order at a fifth of its price and look entirely deliberate.
 */
export const partnerSchema = z.object({
  name: trimmed.min(1, 'The company name is required.').max(120),
  displayName: optionalText(120),
  contactName: optionalText(120),
  contactEmail: optionalEmail,
  contactPhone: optionalText(40),
  website: websiteUrl,
  discountPercent: z.coerce.number()
    .min(0, 'A rate cannot be negative.')
    .max(MAX_DISCOUNT_BPS / 100, `A rate above ${MAX_DISCOUNT_BPS / 100}% is almost certainly a typo.`)
    .default(0),
  displayCurrency: z.enum(CURRENCIES).default(BASE_CURRENCY),
  brandColor: hexColour('Brand colour').default('#04173A'),
  accentColor: hexColour('Accent colour').default('#0F766E'),
  notes: optionalText(1000),
  isActive: z.coerce.boolean().default(true),
})

export const resellerSchema = z.object({
  navLinks: z.array(navLinkSchema).max(6).default([]),
  name: trimmed.min(1, 'Reseller name is required.').max(120),
  displayName: optionalText(120),
  headline: optionalText(160),
  intro: optionalText(600),
  contactName: optionalText(120),
  contactEmail: optionalEmail,
  contactPhone: optionalText(40),
  website: websiteUrl,
  brandColor: hexColour('Brand colour').default('#04173A'),
  accentColor: hexColour('Accent colour').default('#0F766E'),
  displayCurrency: z.enum(CURRENCIES).default(BASE_CURRENCY),
  notes: optionalText(1000),
  isActive: z.coerce.boolean().default(true),
})

/**
 * An enquiry from somebody a reseller is selling to.
 *
 * Public: this is the one schema in the application that anybody on the
 * internet can post to, so it is deliberately narrow. Short bounded strings, a
 * real email address, and nothing that is interpreted anywhere — the message
 * reaches a plain-text email and a table, never a template.
 */
export const enquirySchema = z.object({
  name: trimmed.min(1, 'Please give your name.').max(120),
  email: emailSchema,
  phone: optionalText(40),
  message: optionalText(2000),
})

export const ownerSchema = z.object({
  name: trimmed.min(1, 'Owner name is required.').max(120),
  type: z.enum(OWNER_TYPES).default('BUSINESS'),
  legalName: optionalText(160),
  registrationNo: optionalText(40),
  contactName: optionalText(120),
  contactEmail: optionalEmail,
  contactPhone: optionalText(40),
  notes: optionalText(1000),
  isActive: z.coerce.boolean().default(true),
})

export const locationSchema = z.object({
  name: trimmed.min(1, 'Location name is required.').max(120),
  type: z.enum(LOCATION_TYPES).default('STORE'),
  addressLine: optionalText(200),
  city: optionalText(80),
  country: optionalText(80),
  notes: optionalText(1000),
  isActive: z.coerce.boolean().default(true),
  /*
   * The two switches that decide who may be shown what is sitting here.
   *
   * Both were missing from this schema, and the first of them had been on
   * the locations form — with a label, a hint and a default that changes
   * with the location type — since migration 0036. The action never read
   * it and this schema would have stripped it if it had, so unticking
   * "sell this location's stock on the website" saved nothing and the
   * column was only ever writable by that migration. Nobody noticed
   * because transit, the case it was built for, was already set.
   */
  publishToStorefront: z.coerce.boolean().default(true),
  showInTradeCatalogue: z.coerce.boolean().default(true),
  isOnHand: z.coerce.boolean().default(true),
})

// --- Users & settings ------------------------------------------------------

export const userCreateSchema = z.object({
  name: trimmed.min(1, 'Name is required.').max(120),
  email: emailSchema,
  role: z.enum(ROLES),
  jobTitle: optionalText(120),
  phone: optionalText(40),
  password: z.string().min(10, 'Use at least 10 characters.').max(200),
})

export const userUpdateSchema = z.object({
  id: trimmed.min(1),
  name: trimmed.min(1, 'Name is required.').max(120).optional(),
  role: z.enum(ROLES).optional(),
  jobTitle: optionalText(120),
  phone: optionalText(40),
  isActive: z.coerce.boolean().optional(),
})

export const preferencesSchema = z.object({
  theme: z.enum(THEMES).optional(),
  density: z.enum(DENSITIES).optional(),
  displayCurrency: z.enum(CURRENCIES).optional(),
  defaultLocationId: z.union([trimmed.min(1), z.literal('')]).optional().transform((v) => (v ? v : null)),
  emailNotifications: z.coerce.boolean().optional(),
  inAppNotifications: z.coerce.boolean().optional(),
})

export const settingsSchema = z.record(z.string().max(64), z.string().max(500))

// --- List query ------------------------------------------------------------

export const WATCH_SORT_FIELDS = [
  'stockNo', 'model', 'year', 'purchaseDate', 'purchasePriceGbp', 'estSaleUsd', 'tradePriceGbp', 'status', 'location', 'owner', 'margin',
] as const
export type WatchSortField = (typeof WATCH_SORT_FIELDS)[number]

export const watchQuerySchema = z.object({
  /**
   * V2 filter clauses, already parsed and validated by src/lib/filters.ts.
   *
   * Passed through rather than re-parsed: the grammar has one parser, and a
   * second one living in the query schema is a second set of rules to keep in
   * agreement with the first.
   */
  f: z.array(z.custom<FilterClause>()).optional(),

  q: z.string().trim().max(120).optional(),
  status: z.array(z.enum(WATCH_STATUSES)).optional(),
  locationId: z.array(z.string()).optional(),
  ownerId: z.array(z.string()).optional(),
  supplierId: z.array(z.string()).optional(),
  brandId: z.array(z.string()).optional(),
  /** Only watches with no estimated sale price set. */
  unpricedOnly: z.coerce.boolean().optional(),
  purchasedFrom: z.coerce.date().optional(),
  purchasedTo: z.coerce.date().optional(),
  minPriceGbp: z.coerce.number().optional(),
  maxPriceGbp: z.coerce.number().optional(),
  sort: z.enum(WATCH_SORT_FIELDS).default('stockNo'),
  dir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(10).max(200).default(25),
  includeDeleted: z.coerce.boolean().default(false),
})
export type WatchQuery = z.infer<typeof watchQuerySchema>

/** Flatten a ZodError into `{ field: message }` for form rendering. */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {}
  for (const issue of error.issues) {
    const key = issue.path.join('.') || '_form'
    if (!out[key]) out[key] = issue.message
  }
  return out
}

// ---------------------------------------------------------------------------
// CRM
// ---------------------------------------------------------------------------

/**
 * Money arriving from a form already grouped as "12,500.00".
 *
 * The money inputs format as you type, so by the time a value reaches here it
 * carries separators. Stripping them beats asking the user to delete them.
 */
const moneyFromText = z
  .string()
  .trim()
  .optional()
  .transform((value) => {
    if (!value) return null
    const cleaned = value.replace(/[^0-9.]/g, '')
    if (!cleaned) return null
    return Math.round(Number(cleaned) * 100)
  })
  .refine((v) => v === null || (Number.isFinite(v) && v >= 0), 'Enter an amount.')

export const customerSchema = z.object({
  firstName: z.string().trim().min(1, 'A first name is required.').max(80),
  lastName: z.string().trim().min(1, 'A surname is required.').max(80),
  company: optionalText(120),
  email: z.string().trim().email('That does not look like an email address.').optional().or(z.literal('')).transform((v) => v || null),
  phone: optionalText(40),
  altPhone: optionalText(40),
  country: optionalText(60),
  city: optionalText(60),
  addressLine1: optionalText(120),
  addressLine2: optionalText(120),
  postcode: optionalText(20),
  preferredChannel: z.enum(CONTACT_CHANNELS).default('EMAIL'),
  tier: z.enum(CUSTOMER_TIERS).default('STANDARD'),
  customerType: z.enum(CUSTOMER_TYPES).default('RETAIL'),
  status: z.enum(CUSTOMER_STATUSES).default('ACTIVE'),
  // Trade only. A private buyer has none of these and is never asked.
  paymentTerms: z.enum(PAYMENT_TERMS).default('UNKNOWN'),
  creditLimitGbp: moneyFromText,
  vatNo: optionalText(40),
  registrationNo: optionalText(40),
  supplierId: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
  leadSource: z.enum(LEAD_SOURCES).default('UNKNOWN'),
  budgetMinGbp: moneyFromText,
  budgetMaxGbp: moneyFromText,
  birthday: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
  notes: optionalText(4000),
  riskNotes: optionalText(2000),
  /**
   * Identification. Optional on the record and asked for where it matters —
   * a watch leaving the building against a name typed into a box is a note of
   * what somebody said, not a record of who they are.
   */
  idKind: z.enum(ID_DOCUMENT_KINDS).optional().or(z.literal('')).transform((v) => v || null),
  idNumber: optionalText(60),
  idExpiresOn: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
  idIssuer: optionalText(60),
  marketingConsent: z.coerce.boolean().default(false),
  ownerId: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
  brandIds: z.array(z.string()).optional().default([]),
}).refine(
  (v) => v.budgetMinGbp === null || v.budgetMaxGbp === null || v.budgetMaxGbp >= v.budgetMinGbp,
  { message: 'The top of the budget cannot be below the bottom.', path: ['budgetMaxGbp'] },
)
export type CustomerInput = z.infer<typeof customerSchema>

export const CUSTOMER_SORT_FIELDS = ['name', 'value', 'lastContact', 'created'] as const

export const customerQuerySchema = z.object({
  f: z.array(z.custom<FilterClause>()).optional(),
  q: z.string().trim().max(120).optional(),
  tier: z.array(z.enum(CUSTOMER_TIERS)).optional(),
  customerType: z.array(z.enum(CUSTOMER_TYPES)).optional(),
  status: z.array(z.enum(CUSTOMER_STATUSES)).optional(),
  leadSource: z.array(z.enum(LEAD_SOURCES)).optional(),
  ownerId: z.array(z.string()).optional(),
  sort: z.enum(CUSTOMER_SORT_FIELDS).default('name'),
  dir: z.enum(['asc', 'desc']).default('asc'),
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(10).max(200).default(25),
})
export type CustomerQuery = z.infer<typeof customerQuerySchema>

/**
 * A fee earned selling somebody else's watch.
 *
 * `description` is required and the rest is not: the one thing that makes
 * the row mean anything a year later is what the watch was. The amount is
 * taken in the currency it was agreed in — most of this trade is quoted in
 * dollars — and converted once on the way in.
 */
export const brokerageSchema = z.object({
  description: z.string().trim().min(1, 'Say what was sold — "Rolex Daytona 116500LN".').max(200),
  /*
   * `nullish`, not `optional`.
   *
   * `formData.get('x')` returns null for a field the form does not render,
   * and `optional()` accepts undefined but not null — so two fields that
   * were not even on the screen failed validation and the whole submission
   * was rejected. Form data is nullable by construction; the schema has to
   * say so.
   */
  soldFor: z.string().trim().max(140).nullish().transform((v) => v || null),
  soldTo: z.string().trim().max(140).nullish().transform((v) => v || null),
  customerId: z.string().trim().nullish().transform((v) => v || null),
  /** A watch of ours, where the fee was earned on one. */
  watchId: z.string().trim().nullish().transform((v) => v || null),
  brokeredOn: z.coerce.date(),
  reference: z.string().trim().max(60).nullish().transform((v) => v || null),
  feeAmount: z.coerce.number().int().positive('Enter the commission you were paid.'),
  feeCurrency: z.enum(CURRENCIES).default(BASE_CURRENCY),
  paymentStatus: z.enum(PAYMENT_STATUSES).default('PAID'),
  soldById: z.string().trim().nullish().transform((v) => v || null),
  notes: z.string().trim().max(2000).nullish().transform((v) => v || null),
})
export type BrokerageFormInput = z.infer<typeof brokerageSchema>

/**
 * Correcting the paperwork on a commission already recorded.
 *
 * The invoice usually arrives after the fee is agreed, so the reference has
 * to be addable later; without this the only way onto the record was to void
 * the commission and type it again.
 *
 * Every field is optional and nothing is defaulted, which is the whole point:
 * a form sending only the invoice number must not quietly reset the payment
 * status to PAID because the schema has a default. `nullish` for the same
 * reason the record schema gives — form data is null for a field that was
 * not rendered — and an empty string clears the field, which is how somebody
 * removes a reference typed in error.
 *
 * The fee is absent deliberately. It is what the reports add up, and its base
 * value is derived from the amount, the currency and the rate on the day;
 * restating income should cost a void and a re-entry rather than a keystroke.
 */
export const brokerageAmendSchema = z.object({
  reference: z.string().trim().max(60).nullish().transform((v) => v || null),
  soldFor: z.string().trim().max(140).nullish().transform((v) => v || null),
  soldTo: z.string().trim().max(140).nullish().transform((v) => v || null),
  paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
  brokeredOn: z.coerce.date().optional(),
  /*
   * Who earned it.
   *
   * The one field here that moves money. The others correct paperwork; this
   * decides whose commission run the fee lands in and whose retainer it
   * counts against, which is why it is checked against the people list in
   * the service and recorded from-and-to in the audit rather than as the
   * bare word "changed".
   *
   * Nullable on purpose: "not recorded" is a real state a commission can be
   * put back to, and the ledger already prints it.
   */
  soldById: z.string().trim().nullish().transform((v) => v || null),
  notes: z.string().trim().max(2000).nullish().transform((v) => v || null),
}).partial()
export type BrokerageAmendInput = z.infer<typeof brokerageAmendSchema>

/** Re-recording a direct sale as a fee: the sale, and what we were paid. */
export const saleToCommissionSchema = z.object({
  saleId: z.string().trim().min(1),
  feeAmount: z.coerce.number().int().positive('Enter the commission you were paid.'),
  feeCurrency: z.enum(CURRENCIES).default(BASE_CURRENCY),
})

/**
 * A commission that was really a sale of our own watch.
 *
 * The cost is optional and separate from the price: it belongs to the stock
 * record, not the invoice, and is only written where somebody actually types
 * it. A conversion that silently set a cost of nothing would hand the whole
 * invoice to the profit line, which is the error being corrected.
 */
export const commissionToSaleSchema = z.object({
  brokerageId: z.string().trim().min(1),
  watchId: z.string().trim().min(1, 'Choose which of our watches this was.'),
  invoiceNo: z.string().trim().min(1, 'Give the invoice number.').max(60),
  saleAmount: z.coerce.number().positive('Enter what it sold for.'),
  saleCurrency: z.enum(CURRENCIES).default(BASE_CURRENCY),
  channel: z.enum(SALE_CHANNELS).default('RETAIL'),
  purchaseAmount: z.coerce.number().nonnegative().nullable().optional(),
  purchaseCurrency: z.enum(CURRENCIES).nullable().optional(),
})

export const dealSchema = z.object({
  title: z.string().trim().min(1, 'Give the deal a name you would recognise in a list.').max(140),
  customerId: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
  watchId: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
  stage: z.enum(DEAL_STAGES).default('ENQUIRY'),
  valueGbp: moneyFromText,
  depositGbp: moneyFromText,
  probability: z.coerce.number().int().min(0).max(100).optional(),
  expectedClose: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
  ownerId: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
  source: z.enum(LEAD_SOURCES).default('UNKNOWN'),
  notes: optionalText(4000),
})
export type DealInput = z.infer<typeof dealSchema>

export const dealQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  stage: z.array(z.enum(DEAL_STAGES)).optional(),
  ownerId: z.array(z.string()).optional(),
  openOnly: z.coerce.boolean().default(false),
})
export type DealQuery = z.infer<typeof dealQuerySchema>

export const activitySchema = z.object({
  type: z.enum(ACTIVITY_TYPES).default('NOTE'),
  direction: z.enum(ACTIVITY_DIRECTIONS).default('OUTBOUND'),
  subject: optionalText(160),
  body: optionalText(8000),
  occurredAt: z.string().trim().optional().or(z.literal('')).transform((v) => (v ? new Date(v) : new Date())),
  durationMin: z.coerce.number().int().min(0).max(1440).optional(),
  customerId: z.string().optional().or(z.literal('')).transform((v) => v || null),
  supplierId: z.string().optional().or(z.literal('')).transform((v) => v || null),
  watchId: z.string().optional().or(z.literal('')).transform((v) => v || null),
  dealId: z.string().optional().or(z.literal('')).transform((v) => v || null),
  requestId: z.string().optional().or(z.literal('')).transform((v) => v || null),
})
export type ActivityInput = z.infer<typeof activitySchema>

export const taskSchema = z.object({
  title: z.string().trim().min(1, 'What needs doing?').max(160),
  notes: optionalText(4000),
  kind: z.enum(TASK_KINDS).default('FOLLOW_UP'),
  priority: z.enum(PRIORITIES).default('NORMAL'),
  dueAt: z.string().trim().optional().or(z.literal('')).transform((v) => (v ? new Date(v) : null)),
  assigneeId: z.string().optional().or(z.literal('')).transform((v) => v || null),
  customerId: z.string().optional().or(z.literal('')).transform((v) => v || null),
  supplierId: z.string().optional().or(z.literal('')).transform((v) => v || null),
  watchId: z.string().optional().or(z.literal('')).transform((v) => v || null),
  dealId: z.string().optional().or(z.literal('')).transform((v) => v || null),
  requestId: z.string().optional().or(z.literal('')).transform((v) => v || null),
})
export type TaskInput = z.infer<typeof taskSchema>

export const taskQuerySchema = z.object({
  status: z.array(z.enum(TASK_STATUSES)).optional(),
  assigneeId: z.array(z.string()).optional(),
  dueBefore: z.coerce.date().optional(),
  dueAfter: z.coerce.date().optional(),
  customerId: z.string().optional(),
  dealId: z.string().optional(),
})
export type TaskQuery = z.infer<typeof taskQuerySchema>

export const watchRequestSchema = z.object({
  customerId: z.string().trim().min(1, 'Which customer is asking?'),
  brandId: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
  model: optionalText(80),
  referenceNo: optionalText(60),
  dial: optionalText(60),
  bracelet: optionalText(60),
  condition: z.enum(CONDITIONS).default('UNKNOWN'),
  boxPapers: z.enum(BOX_PAPERS).default('UNKNOWN'),
  budgetGbp: moneyFromText,
  targetDate: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
  priority: z.enum(PRIORITIES).default('NORMAL'),
  status: z.enum(REQUEST_STATUSES).default('OPEN'),
  notes: optionalText(2000),
  ownerId: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
})
export type WatchRequestInput = z.infer<typeof watchRequestSchema>

export const offerSchema = z.object({
  dealId: z.string().optional().or(z.literal('')).transform((v) => v || null),
  customerId: z.string().optional().or(z.literal('')).transform((v) => v || null),
  watchId: z.string().optional().or(z.literal('')).transform((v) => v || null),
  amount: z.string().trim().min(1, 'How much was offered?'),
  currency: z.enum(CURRENCIES).default('GBP'),
  validUntil: z.string().trim().optional().or(z.literal('')).transform((v) => v || null),
  notes: optionalText(2000),
})
export type OfferInput = z.infer<typeof offerSchema>
