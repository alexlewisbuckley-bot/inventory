/**
 * Central enum registry.
 *
 * Every value stored in a `text` column that behaves like an enum is declared
 * here exactly once. Drizzle consumes the tuples for column typing, Zod
 * consumes them for request validation, and the UI consumes the label maps —
 * so a new status can never be added in one layer and forgotten in another.
 */

export const ROLES = ['OWNER', 'MANAGER', 'STAFF', 'SALES', 'OPERATIONS', 'VIEWER', 'TRADER'] as const
export type Role = (typeof ROLES)[number]

export const WATCH_STATUSES = [
  'IN_STOCK',
  'RESERVED',
  'SALE_AGREED',
  'SOLD',
  'RETURNED',
  'WRITTEN_OFF',
] as const
export type WatchStatus = (typeof WATCH_STATUSES)[number]

/**
 * The statuses that count as stock you hold.
 *
 * Here rather than beside the stock list's views, where it used to live,
 * because the server needs it too and a component module is not somewhere a
 * repository should be importing from. Everything that counts, values or
 * queues up "what we have" reads this one list, so a count and the list it
 * links to cannot disagree — which they did: the unpriced queue counted held
 * stock and then opened a list with every sold watch in it as well.
 */
export const HELD_STATUSES = ['IN_STOCK', 'RESERVED', 'SALE_AGREED'] as const

/**
 * Who a watch is for, read off the case.
 *
 * The store holds no gender field and asking for one to be ticked on every
 * piece is busy work for a question the tape measure already answers. The
 * thresholds are the storefront's own — osw-data.js has sorted the shop this
 * way since it was built — so the two systems give the same answer about the
 * same watch, which is the whole point of there being one book.
 *
 * The bands OVERLAP on purpose. A 36mm watch is worn by anyone and belongs in
 * both lists; forcing it into one would mean a customer asking for a lady's
 * watch never being shown the midsize Datejust that is exactly what they
 * want. A piece with no case size recorded appears in neither rather than
 * being guessed into one.
 */
export const WEARS = ['WOMENS', 'MENS'] as const
export type Wears = (typeof WEARS)[number]

export const WEARS_LABELS: Record<Wears, string> = {
  WOMENS: "Women's",
  MENS: "Men's",
}

/** Up to and including this, a watch is a woman's. */
export const WOMENS_MAX_MM = 37
/** From this up, a watch is a man's. The gap between the two is the overlap. */
export const MENS_MIN_MM = 35

/**
 * The facts a record cannot do its job without.
 *
 * Not the same list as the facts that sell a watch. A missing dial colour is
 * a thinner listing; these three each stop something:
 *
 *   OWNER   whose it is. The accounts are built on this, and the column is
 *           nullable because stock predating the owner register genuinely
 *           has nobody recorded against it — an honest blank that nothing
 *           ever came back for.
 *   SERIAL  which one it is. No serial means no register check, no
 *           insurance entry and nothing to prove the piece is the piece.
 *   VAT     how it can be sold. Margin-scheme stock cannot be resold as
 *           standard rated, the scheme travels with the watch, and UNKNOWN
 *           is a question asked at the worst possible moment — invoicing.
 */
export const MISSING_FACTS = ['OWNER', 'SERIAL', 'VAT'] as const
export type MissingFact = (typeof MISSING_FACTS)[number]

export const MISSING_FACT_LABELS: Record<MissingFact, string> = {
  OWNER: 'No owner',
  SERIAL: 'No serial',
  VAT: 'No VAT scheme',
}

export const LOCATION_TYPES = ['STORE', 'VAULT', 'TRANSIT', 'CONSIGNMENT'] as const
export type LocationType = (typeof LOCATION_TYPES)[number]

/**
 * Who owns a watch, as against where it is sitting.
 *
 * A company and a person are not the same kind of owner: one has a registration
 * number and files accounts, the other is a private individual whose stock is
 * held rather than traded. The distinction is worth recording on the record
 * itself, because "whose is this" is the question a stocktake, an insurance
 * schedule and a set of accounts each need answered differently.
 */
/** Whether an enquiry reached the reseller's inbox. */
export const ENQUIRY_DELIVERY = ['PENDING', 'SENT', 'FAILED'] as const
export type EnquiryDelivery = (typeof ENQUIRY_DELIVERY)[number]

export const OWNER_TYPES = ['BUSINESS', 'INDIVIDUAL'] as const
export type OwnerType = (typeof OWNER_TYPES)[number]

export const CONDITIONS = ['UNKNOWN', 'UNWORN', 'EXCELLENT', 'GOOD', 'FAIR'] as const
export type Condition = (typeof CONDITIONS)[number]

/**
 * What kind of thing a stock record is.
 *
 * The business is a watch business — near enough every record is a watch, and
 * the whole product is written in those terms. But a handbag or a piece of
 * jewellery occasionally comes in as part of a deal, and before this those
 * were entered as watches and then only distinguishable by whatever somebody
 * happened to type in the notes. WATCH is the default everywhere so the common
 * case costs nobody a decision; the rest exist so the rare case is recorded as
 * what it is rather than mislabelled as stock it is not.
 */
export const PRODUCT_TYPES = ['WATCH', 'JEWELLERY', 'HANDBAG', 'ACCESSORY', 'OTHER'] as const
export type ProductType = (typeof PRODUCT_TYPES)[number]

/** The default a new stock record takes, and what every historic row is. */
export const DEFAULT_PRODUCT_TYPE: ProductType = 'WATCH'

export const BOX_PAPERS = ['UNKNOWN', 'FULL_SET', 'WATCH_ONLY', 'BOX_ONLY', 'PAPERS_ONLY'] as const
export type BoxPapers = (typeof BOX_PAPERS)[number]

/**
 * How VAT was treated on a purchase.
 *
 * The distinction that matters most in this trade is the second-hand margin
 * scheme: VAT is due on the profit rather than the sale price, and none of it
 * is reclaimable on the way in. A watch bought under the margin scheme and
 * later sold as standard-rated is a real and expensive accounting error, so
 * the scheme travels with the watch rather than living only on the invoice.
 */
export const VAT_SCHEMES = [
  'UNKNOWN', 'MARGIN', 'STANDARD', 'ZERO_RATED', 'REVERSE_CHARGE',
] as const
export type VatScheme = (typeof VAT_SCHEMES)[number]

export const VAT_SCHEME_LABELS: Record<VatScheme, string> = {
  UNKNOWN: 'Not stated',
  MARGIN: 'Margin scheme',
  STANDARD: 'Standard rated',
  ZERO_RATED: 'Zero rated',
  REVERSE_CHARGE: 'Reverse charge',
}

/**
 * How a private seller was paid for their watch.
 *
 * Three, because three is what the business actually does. USDT is a
 * method here and nothing more: Alex was asked whether the wallet address
 * should be captured and said to mark the method only, so this does not
 * pretend to know where the money went — the wallet app does.
 */
export const PAYMENT_METHODS = ['CASH', 'BANK_TRANSFER', 'USDT'] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  CASH: 'Cash',
  BANK_TRANSFER: 'Bank transfer',
  USDT: 'USDT',
}

/**
 * Who the watch is being bought from.
 *
 * Alex: "consider if we're buying from a company not an individual."
 * They are different transactions, not different spellings of one: a
 * person has an Emirates ID and nothing to invoice us on, while a
 * company has a trade licence, usually sends its own invoice, and may
 * charge VAT that is recoverable.
 */
export const SELLER_KINDS = ['INDIVIDUAL', 'COMPANY'] as const
export type SellerKind = (typeof SELLER_KINDS)[number]

export const SELLER_KIND_LABELS: Record<SellerKind, string> = {
  INDIVIDUAL: 'A person',
  COMPANY: 'A company',
}

/** The one method that needs somewhere to send the money. */
export function needsBankDetails(method: PaymentMethod): boolean {
  return method === 'BANK_TRANSFER'
}

/** How an invoice was read. Recorded so a bad batch can be traced to its reader. */
export const EXTRACTION_METHODS = ['RULES', 'AI', 'AI_RULES'] as const
export type ExtractionMethod = (typeof EXTRACTION_METHODS)[number]

export const EXTRACTION_METHOD_LABELS: Record<ExtractionMethod, string> = {
  RULES: 'Pattern matching',
  AI: 'Claude',
  AI_RULES: 'Claude, checked against the text',
}

/**
 * How a sale came about.
 *
 * COMMISSION covers a deal we were paid a fee to broker. It sits here
 * rather than only on the brokerage record so that the two shapes answer
 * the Channel column the same way: a fee on somebody else's watch and a
 * watch of ours sold on a commission arrangement both read "Commission"
 * there, and both can be filtered for.
 */
/**
 * Where a buy-back is up to.
 *
 * OPEN while it runs; REDEEMED when the customer pays the principal back
 * and takes their watches; DEFAULTED when they do not and the watches
 * become ours.
 */
export const BUYBACK_STATUSES = ['OPEN', 'REDEEMED', 'DEFAULTED'] as const
export type BuybackStatus = (typeof BUYBACK_STATUSES)[number]

export const BUYBACK_STATUS_LABELS: Record<BuybackStatus, string> = {
  OPEN: 'Open',
  REDEEMED: 'Redeemed',
  DEFAULTED: 'Defaulted',
}

/** Interest accrues monthly; an extension fee is charged when one is agreed. */
export const BUYBACK_CHARGE_KINDS = ['INTEREST', 'EXTENSION'] as const
export type BuybackChargeKind = (typeof BUYBACK_CHARGE_KINDS)[number]

export const BUYBACK_CHARGE_LABELS: Record<BuybackChargeKind, string> = {
  INTEREST: 'Monthly interest',
  EXTENSION: 'Extension fee',
}

export const SALE_CHANNELS = ['RETAIL', 'TRADE', 'ONLINE', 'AUCTION', 'CONSIGNMENT', 'COMMISSION', 'BUYBACK'] as const
export type SaleChannel = (typeof SALE_CHANNELS)[number]

/**
 * What kind of counterparty a supplier is.
 *
 * Determines what paperwork applies: a limited company has a registration
 * number, a sole trader does not, and a private seller has neither.
 */
export const ENTITY_TYPES = [
  'UNKNOWN', 'LIMITED_COMPANY', 'SOLE_TRADER', 'PARTNERSHIP', 'PRIVATE_SELLER', 'AUCTION_HOUSE',
] as const
export type EntityType = (typeof ENTITY_TYPES)[number]

export const ENTITY_TYPE_LABELS: Record<EntityType, string> = {
  UNKNOWN: 'Not recorded',
  LIMITED_COMPANY: 'Limited company',
  SOLE_TRADER: 'Sole trader',
  PARTNERSHIP: 'Partnership',
  PRIVATE_SELLER: 'Private seller',
  AUCTION_HOUSE: 'Auction house',
}

/** When the supplier expects to be paid. */
export const PAYMENT_TERMS = [
  'UNKNOWN', 'PREPAID', 'ON_COLLECTION', 'NET_7', 'NET_14', 'NET_30', 'NET_60', 'CONSIGNMENT',
] as const
export type PaymentTerms = (typeof PAYMENT_TERMS)[number]

export const PAYMENT_TERMS_LABELS: Record<PaymentTerms, string> = {
  UNKNOWN: 'Not agreed',
  PREPAID: 'Paid in advance',
  ON_COLLECTION: 'On collection',
  NET_7: '7 days',
  NET_14: '14 days',
  NET_30: '30 days',
  NET_60: '60 days',
  CONSIGNMENT: 'On consignment — paid when sold',
}

export const AUDIT_ACTIONS = [
  'CREATE', 'UPDATE', 'DELETE', 'RESTORE', 'LOGIN', 'LOGOUT',
  'EXPORT', 'IMPORT', 'MOVE', 'SELL', 'PASSWORD_CHANGE',
] as const
export type AuditAction = (typeof AUDIT_ACTIONS)[number]

export const NOTIFICATION_TYPES = [
  'STOCK_ADDED', 'SALE_RECORDED', 'WATCH_MOVED', 'PRICE_MISSING', 'AGEING_STOCK',
  'TRADE_ENQUIRY', 'PARTNER_ORDER', 'SYSTEM',
] as const
export type NotificationType = (typeof NOTIFICATION_TYPES)[number]

export const NOTIFICATION_TYPE_LABELS: Record<NotificationType, string> = {
  STOCK_ADDED: 'Stock added',
  SALE_RECORDED: 'Sale recorded',
  WATCH_MOVED: 'Watch moved',
  PRICE_MISSING: 'Price missing',
  AGEING_STOCK: 'Ageing stock',
  TRADE_ENQUIRY: 'Trade enquiry',
  PARTNER_ORDER: 'Partner order',
  SYSTEM: 'System',
}

/**
 * What a photograph is for, which is also who may see it.
 *
 * WATCH is the one that leaves the building: it is what the storefront
 * fetches, what a reseller's shop window shows, and what gets pushed to
 * Shopify. TRADE is the same watch shot for the trade — shown in the
 * catalogue a dealer signs in to and in the record here, and nowhere else.
 * CARD and DOCUMENT never leave at all.
 *
 * The distinction is enforced where the bytes are served rather than where
 * they are uploaded, because a door that cannot open a kind is a stronger
 * guarantee than a rule about which kind to ask for.
 */
export const IMAGE_KINDS = ['WATCH', 'TRADE', 'CARD', 'DOCUMENT'] as const
export type ImageKind = (typeof IMAGE_KINDS)[number]

/**
 * Where a photograph came from, which is not the same as what is in it.
 *
 * Alex, with a storefront page showing a phone snap of a watch in its box
 * beside its warranty card: "please make sure these images scanned dont
 * make themselves shown on website at any costs."
 *
 * The public gates all asked `kind = 'WATCH'`, and a scanning photograph
 * genuinely does contain a watch — so it was classified correctly and
 * published anyway. No better classifier fixes that, because "what is in
 * this picture" is the wrong question. This is the right one.
 */
export const IMAGE_ORIGINS = ['UPLOAD', 'SCAN', 'UNKNOWN'] as const
export type ImageOrigin = (typeof IMAGE_ORIGINS)[number]

export const IMAGE_ORIGIN_LABELS: Record<ImageOrigin, string> = {
  UPLOAD: 'Chosen for this watch',
  SCAN: 'Came in to be read',
  UNKNOWN: 'Not confirmed for the website',
}

/**
 * The one origin the public may be served.
 *
 * A constant rather than a condition written out at each of the seven
 * places that gate a public surface: the next surface somebody adds
 * inherits the rule instead of having to remember it.
 */
export const PUBLISHABLE_ORIGIN: ImageOrigin = 'UPLOAD'

export const IMAGE_KIND_LABELS: Record<ImageKind, string> = {
  WATCH: 'Watch',
  TRADE: 'Trade',
  CARD: 'Warranty card',
  DOCUMENT: 'Document',
}

export const THEMES = ['LIGHT', 'DARK', 'SYSTEM'] as const
export type Theme = (typeof THEMES)[number]

export const DENSITIES = ['COMFORTABLE', 'COMPACT'] as const
export type Density = (typeof DENSITIES)[number]

export const CURRENCIES = ['GBP', 'USD', 'AED', 'HKD'] as const
export type CurrencyCode = (typeof CURRENCIES)[number]

/**
 * The currency every amount is stored in. Everything else is converted.
 *
 * A storage unit, not a preference: it is what the integers in the database
 * mean. Dirhams, since migration 0038 converted every stored amount at the
 * peg of 1 AED = 0.272294 USD and turned the rate table from "units per USD"
 * into "units per AED". Before that it was dollars (0018) and before that
 * sterling.
 *
 * Changing this constant on its own re-denominates nothing. It would only
 * stop the conversion happening, which is how every price on every screen
 * quietly becomes wrong by the exchange rate — so it moves with a migration
 * or not at all.
 *
 * The columns and fields behind it are still named `*_gbp` / `*Gbp` and
 * `*_usd` / `*Usd`, and hold neither. That is known debt, recorded in 0018
 * and now one base worse: renaming them is right and needs a single sweep
 * across some 560 identifiers.
 */
export const BASE_CURRENCY: CurrencyCode = 'AED'

/**
 * The currency the business reads its own numbers in.
 *
 * Deliberately separate from the one above, and only incidentally the same
 * today. This is the default for anybody who has not chosen otherwise,
 * applied at render time over the stored figures; each person can still
 * switch it from the header, and switching rewrites nothing.
 */
export const DEFAULT_DISPLAY_CURRENCY: CurrencyCode = 'AED'

export const CURRENCY_LABELS: Record<CurrencyCode, string> = {
  GBP: 'British pound',
  USD: 'US dollar',
  AED: 'UAE dirham',
  HKD: 'Hong Kong dollar',
}

export const CURRENCY_SYMBOLS: Record<CurrencyCode, string> = {
  GBP: '£',
  USD: '$',
  AED: 'AED',
  HKD: 'HK$',
}

// --- Presentation metadata -------------------------------------------------

export const ROLE_LABELS: Record<Role, string> = {
  OWNER: 'Owner',
  MANAGER: 'Manager',
  STAFF: 'Staff',
  SALES: 'Sales',
  OPERATIONS: 'Operations',
  VIEWER: 'Viewer',
  TRADER: 'Trade partner',
}

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  OWNER: 'Full control including user management, settings and permanent deletion.',
  MANAGER: 'Manage stock, sales, suppliers and locations. Can export and import.',
  STAFF: 'Add and edit stock, move watches between locations and record sales.',
  SALES: 'The customer book, the pipeline and selling — without cost prices or margins.',
  OPERATIONS: 'Stock, movements and locations — without customers or any money at all.',
  VIEWER: 'Read-only access to stock and reports.',
  TRADER: 'A dealer you sell to. Sees the catalogue with trade and retail prices, and nothing else — no cost, no supplier, no serial, and no way to change anything.',
}

/*
 * The words the business uses, not the words the schema was written in.
 *
 * A watch on its way out goes on hold, then a deposit is taken, then it is
 * sold — three steps of commitment, each one harder to walk away from. The
 * stored values stay as they were, because renaming a thing is not a reason
 * to rewrite every row that mentions it.
 */
export const WATCH_STATUS_LABELS: Record<WatchStatus, string> = {
  IN_STOCK: 'In stock',
  RESERVED: 'Hold',
  SALE_AGREED: 'Deposit taken',
  SOLD: 'Sold',
  RETURNED: 'Returned',
  WRITTEN_OFF: 'Written off',
}

/** Maps a status onto the Chip component's visual tone. */
export const WATCH_STATUS_TONE: Record<WatchStatus, 'accent' | 'gold' | 'navy' | 'neutral' | 'danger'> = {
  IN_STOCK: 'accent',
  RESERVED: 'navy',
  SALE_AGREED: 'gold',
  SOLD: 'navy',
  RETURNED: 'neutral',
  WRITTEN_OFF: 'danger',
}

/** Statuses that still represent owned, sellable inventory. */
export const ACTIVE_STATUSES: readonly WatchStatus[] = ['IN_STOCK', 'RESERVED', 'SALE_AGREED']

export const OWNER_TYPE_LABELS: Record<OwnerType, string> = {
  BUSINESS: 'Business',
  INDIVIDUAL: 'Individual',
}

export const LOCATION_TYPE_LABELS: Record<LocationType, string> = {
  STORE: 'Store',
  VAULT: 'Vault / safe',
  TRANSIT: 'In transit',
  CONSIGNMENT: 'On consignment',
}

/**
 * The type caption for a location, or nothing when it only repeats the name.
 *
 * The transit location is called "In transit" and is of type "In transit", so
 * printing both put the same two words on consecutive lines wherever a
 * location was listed.
 */
export function locationTypeCaption(name: string, type: LocationType): string | null {
  const label = LOCATION_TYPE_LABELS[type]
  return label.toLowerCase() === name.trim().toLowerCase() ? null : label
}

export const CONDITION_LABELS: Record<Condition, string> = {
  UNKNOWN: 'Not recorded',
  UNWORN: 'Unworn',
  EXCELLENT: 'Excellent',
  GOOD: 'Good',
  FAIR: 'Fair',
}

export const PRODUCT_TYPE_LABELS: Record<ProductType, string> = {
  WATCH: 'Watch',
  JEWELLERY: 'Jewellery',
  HANDBAG: 'Handbag',
  ACCESSORY: 'Accessory',
  OTHER: 'Other',
}

/**
 * The noun for one of these, for copy that has to name the thing.
 *
 * "Add watch to stock" is wrong on a handbag, and "Add item to stock" is worse
 * on the ninety-nine per cent that are watches. Both read correctly if the
 * button simply says what is being added.
 */
export const PRODUCT_TYPE_NOUNS: Record<ProductType, string> = {
  WATCH: 'watch',
  JEWELLERY: 'piece',
  HANDBAG: 'handbag',
  ACCESSORY: 'accessory',
  OTHER: 'item',
}

/**
 * The identifier field, named for the thing it identifies.
 *
 * Every watch has a manufacturer's reference and the trade quotes it exactly;
 * a handbag has a model name instead. One field, asked for in the words that
 * fit what is being recorded.
 */
export function referenceLabel(type: ProductType): string {
  return type === 'WATCH' ? 'Reference number' : 'Model or reference'
}

/**
 * What came with it, named for the thing it came with.
 *
 * A watch has box and papers; a handbag has a dust bag and an authenticity
 * card. The field records the same fact either way, so it stays one field and
 * changes its label rather than splitting into two that mean the same.
 */
export function accessoriesLabel(type: ProductType): string {
  return type === 'WATCH' ? 'Box & papers' : 'Box & documents'
}

export const BOX_PAPERS_LABELS: Record<BoxPapers, string> = {
  UNKNOWN: 'Not recorded',
  FULL_SET: 'Full set',
  WATCH_ONLY: 'Watch only',
  BOX_ONLY: 'Box only',
  PAPERS_ONLY: 'Papers only',
}

export const SALE_CHANNEL_LABELS: Record<SaleChannel, string> = {
  RETAIL: 'Retail',
  TRADE: 'Trade',
  ONLINE: 'Online',
  AUCTION: 'Auction',
  CONSIGNMENT: 'Consignment',
  COMMISSION: 'Commission',
  BUYBACK: 'Buy-back',
}

export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  CREATE: 'Created',
  UPDATE: 'Updated',
  DELETE: 'Deleted',
  RESTORE: 'Restored',
  LOGIN: 'Signed in',
  LOGOUT: 'Signed out',
  EXPORT: 'Exported',
  IMPORT: 'Imported',
  MOVE: 'Moved',
  SELL: 'Sold',
  PASSWORD_CHANGE: 'Changed password',
}

// ---------------------------------------------------------------------------
// CRM
// ---------------------------------------------------------------------------

/**
 * How a customer prefers to be reached.
 *
 * Recorded because getting it wrong is expensive in a business built on
 * relationships: emailing somebody who only ever answers WhatsApp produces a
 * customer who looks unresponsive and is not.
 */
export const CONTACT_CHANNELS = ['EMAIL', 'PHONE', 'WHATSAPP', 'SMS', 'IN_PERSON'] as const
export type ContactChannel = (typeof CONTACT_CHANNELS)[number]

export const CONTACT_CHANNEL_LABELS: Record<ContactChannel, string> = {
  EMAIL: 'Email',
  PHONE: 'Phone',
  WHATSAPP: 'WhatsApp',
  SMS: 'SMS',
  IN_PERSON: 'In person',
}

/**
 * How much of the business a customer represents.
 *
 * Deliberately three levels. A finer scale invites arguments about the
 * boundary and produces no different behaviour.
 */
/**
 * The two lines of business.
 *
 * Not the same thing as a sale's channel: the channel describes one
 * transaction, this describes what kind of counterparty somebody is. It
 * decides the price you quote, the paperwork you need and how you speak to
 * them, and it does not change from one sale to the next.
 */
export const CUSTOMER_TYPES = ['RETAIL', 'TRADE'] as const
export type CustomerType = (typeof CUSTOMER_TYPES)[number]

export const CUSTOMER_TYPE_LABELS: Record<CustomerType, string> = {
  RETAIL: 'Retail',
  TRADE: 'Trade',
}

export const CUSTOMER_TYPE_DESCRIPTIONS: Record<CustomerType, string> = {
  RETAIL: 'A private buyer. Direct-to-consumer.',
  TRADE: 'Another dealer or business. Business-to-business.',
}

export const CUSTOMER_TIERS = ['STANDARD', 'PRIORITY', 'VIP'] as const
export type CustomerTier = (typeof CUSTOMER_TIERS)[number]

export const CUSTOMER_TIER_LABELS: Record<CustomerTier, string> = {
  STANDARD: 'Standard',
  PRIORITY: 'Priority',
  VIP: 'VIP',
}

export const CUSTOMER_STATUSES = ['ACTIVE', 'DORMANT', 'BLOCKED'] as const
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number]

export const CUSTOMER_STATUS_LABELS: Record<CustomerStatus, string> = {
  ACTIVE: 'Active',
  DORMANT: 'Dormant',
  BLOCKED: 'Blocked',
}

export const LEAD_SOURCES = [
  'UNKNOWN', 'REFERRAL', 'WALK_IN', 'INSTAGRAM', 'WEBSITE', 'MARKETPLACE',
  'REPEAT', 'TRADE', 'EVENT',
] as const
export type LeadSource = (typeof LEAD_SOURCES)[number]

export const LEAD_SOURCE_LABELS: Record<LeadSource, string> = {
  UNKNOWN: 'Not recorded',
  REFERRAL: 'Referral',
  WALK_IN: 'Walk-in',
  INSTAGRAM: 'Instagram',
  WEBSITE: 'Website',
  MARKETPLACE: 'Marketplace',
  REPEAT: 'Repeat customer',
  TRADE: 'Trade contact',
  EVENT: 'Event or fair',
}

/**
 * The pipeline.
 *
 * Ordered, and the order is the board. Two of these are terminal: WON hands
 * over to the sales ledger, LOST keeps the reason. Nothing sits in a stage
 * called "archived" — a deal that is finished is one of the two.
 */
export const DEAL_STAGES = [
  'ENQUIRY', 'QUALIFIED', 'SOURCING', 'OFFER_SENT', 'NEGOTIATION',
  'DEPOSIT_TAKEN', 'PAYMENT_PENDING', 'WON', 'LOST',
] as const
export type DealStage = (typeof DEAL_STAGES)[number]

export const DEAL_STAGE_LABELS: Record<DealStage, string> = {
  ENQUIRY: 'New enquiry',
  QUALIFIED: 'Qualified',
  SOURCING: 'Sourcing',
  OFFER_SENT: 'Offer sent',
  NEGOTIATION: 'Negotiation',
  DEPOSIT_TAKEN: 'Deposit taken',
  PAYMENT_PENDING: 'Payment pending',
  WON: 'Won',
  LOST: 'Lost',
}

/** The stages a deal can still move through under its own steam. */
export const OPEN_DEAL_STAGES = DEAL_STAGES.filter(
  (stage) => stage !== 'WON' && stage !== 'LOST',
) as readonly DealStage[]

/**
 * Default likelihood per stage.
 *
 * A forecast nobody maintains is worse than no forecast, so the probability is
 * pre-filled from the stage and can be overridden per deal.
 */
export const DEAL_STAGE_PROBABILITY: Record<DealStage, number> = {
  ENQUIRY: 10,
  QUALIFIED: 25,
  SOURCING: 35,
  OFFER_SENT: 50,
  NEGOTIATION: 65,
  DEPOSIT_TAKEN: 85,
  PAYMENT_PENDING: 95,
  WON: 100,
  LOST: 0,
}

export const OFFER_STATUSES = ['SENT', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN'] as const
export type OfferStatus = (typeof OFFER_STATUSES)[number]

export const OFFER_STATUS_LABELS: Record<OfferStatus, string> = {
  SENT: 'Sent',
  ACCEPTED: 'Accepted',
  DECLINED: 'Declined',
  EXPIRED: 'Expired',
  WITHDRAWN: 'Withdrawn',
}

export const REQUEST_STATUSES = ['OPEN', 'SOURCING', 'MATCHED', 'FULFILLED', 'CANCELLED'] as const
export type RequestStatus = (typeof REQUEST_STATUSES)[number]

export const REQUEST_STATUS_LABELS: Record<RequestStatus, string> = {
  OPEN: 'Open',
  SOURCING: 'Sourcing',
  MATCHED: 'Match found',
  FULFILLED: 'Fulfilled',
  CANCELLED: 'Cancelled',
}

export const REQUEST_ENQUIRY_STATUSES = ['SENT', 'QUOTED', 'DECLINED', 'NO_REPLY'] as const
export type RequestEnquiryStatus = (typeof REQUEST_ENQUIRY_STATUSES)[number]

export const REQUEST_ENQUIRY_STATUS_LABELS: Record<RequestEnquiryStatus, string> = {
  SENT: 'Asked',
  QUOTED: 'Quoted',
  DECLINED: 'Declined',
  NO_REPLY: 'No reply',
}

export const PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const
export type Priority = (typeof PRIORITIES)[number]

export const PRIORITY_LABELS: Record<Priority, string> = {
  LOW: 'Low',
  NORMAL: 'Normal',
  HIGH: 'High',
  URGENT: 'Urgent',
}

/** Every kind of contact worth remembering, in one list. */
export const ACTIVITY_TYPES = [
  'NOTE', 'CALL', 'EMAIL', 'WHATSAPP', 'SMS', 'MEETING', 'VIDEO',
  'OFFER', 'STAGE_CHANGE', 'PURCHASE', 'SALE', 'VALUATION', 'SYSTEM',
] as const
export type ActivityType = (typeof ACTIVITY_TYPES)[number]

export const ACTIVITY_TYPE_LABELS: Record<ActivityType, string> = {
  NOTE: 'Note',
  CALL: 'Call',
  EMAIL: 'Email',
  WHATSAPP: 'WhatsApp',
  SMS: 'SMS',
  MEETING: 'Meeting',
  VIDEO: 'Video call',
  OFFER: 'Offer',
  STAGE_CHANGE: 'Stage change',
  PURCHASE: 'Purchase',
  SALE: 'Sale',
  VALUATION: 'Valuation',
  SYSTEM: 'System',
}

/** The types a person can log by hand; the rest are written by the system. */
export const LOGGABLE_ACTIVITY_TYPES = [
  'NOTE', 'CALL', 'EMAIL', 'WHATSAPP', 'SMS', 'MEETING', 'VIDEO', 'VALUATION',
] as const

export const ACTIVITY_DIRECTIONS = ['INBOUND', 'OUTBOUND', 'INTERNAL'] as const
export type ActivityDirection = (typeof ACTIVITY_DIRECTIONS)[number]

/**
 * Who started it. Written from the reader's point of view rather than the
 * record's, because "outbound" is jargon and "we contacted them" is not.
 */
export const ACTIVITY_DIRECTION_LABELS: Record<ActivityDirection, string> = {
  INBOUND: 'They contacted us',
  OUTBOUND: 'We contacted them',
  INTERNAL: 'Internal note',
}

export const TASK_KINDS = ['FOLLOW_UP', 'CALL', 'EMAIL', 'MEETING', 'ADMIN', 'SOURCING', 'DELIVERY'] as const
export type TaskKind = (typeof TASK_KINDS)[number]

export const TASK_KIND_LABELS: Record<TaskKind, string> = {
  FOLLOW_UP: 'Follow up',
  CALL: 'Call',
  EMAIL: 'Email',
  MEETING: 'Meeting',
  ADMIN: 'Admin',
  SOURCING: 'Sourcing',
  DELIVERY: 'Delivery',
}

export const TASK_STATUSES = ['OPEN', 'DONE', 'CANCELLED'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  OPEN: 'Open',
  DONE: 'Done',
  CANCELLED: 'Cancelled',
}

export const PAYMENT_STATUSES = ['PAID', 'DEPOSIT', 'PENDING', 'OVERDUE', 'REFUNDED'] as const
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number]

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  PAID: 'Paid in full',
  DEPOSIT: 'Deposit taken',
  PENDING: 'Awaiting payment',
  OVERDUE: 'Overdue',
  REFUNDED: 'Refunded',
}

export const DELIVERY_STATUSES = ['COLLECTED', 'SHIPPED', 'AWAITING', 'DELIVERED'] as const
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number]

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  COLLECTED: 'Collected',
  SHIPPED: 'Shipped',
  AWAITING: 'Awaiting despatch',
  DELIVERED: 'Delivered',
}

/** Which entity a tag or timeline row is attached to. */
export const CRM_ENTITIES = ['Customer', 'Supplier', 'Watch', 'Deal', 'Request'] as const
export type CrmEntity = (typeof CRM_ENTITIES)[number]

/** Which list a saved view belongs to. */
export const SAVED_VIEW_OBJECTS = ['watch', 'contact', 'sale'] as const
export type SavedViewObject = (typeof SAVED_VIEW_OBJECTS)[number]

export const SAVED_VIEW_OBJECT_LABELS: Record<SavedViewObject, string> = {
  watch: 'Stock',
  contact: 'Contacts',
  sale: 'Sales',
}

/**
 * The two checks every piece of stock has to pass.
 *
 * They are separate because they answer separate questions and go stale at
 * separate rates. The VAT check asks whether the supplier is who they say they
 * are, belongs to the supplier, and expires — a registration can be cancelled
 * at any time, so an answer from last year is not an answer. The register
 * check asks whether this specific watch is reported stolen, belongs to the
 * watch, and is a fact about one serial number.
 */

/** What HMRC said about a supplier's VAT number, and when they last said it. */
export const VAT_CHECK_STATUSES = [
  /** Never asked. */
  'UNCHECKED',
  /** HMRC confirmed the registration. */
  'REGISTERED',
  /** HMRC holds no such registration. */
  'NOT_FOUND',
  /** The number fails its own check digits — a misread or a typo. */
  'MALFORMED',
  /** HMRC was asked and could not answer. Says nothing about the supplier. */
  'UNAVAILABLE',
] as const
export type VatCheckStatus = (typeof VAT_CHECK_STATUSES)[number]

export const VAT_CHECK_STATUS_LABELS: Record<VatCheckStatus, string> = {
  UNCHECKED: 'Not checked',
  REGISTERED: 'Registered',
  NOT_FOUND: 'Not registered',
  MALFORMED: 'Invalid number',
  UNAVAILABLE: 'Could not check',
}

/**
 * Whether a watch appears on The Watch Register.
 *
 * The register is the trade's database of stolen and lost pieces. Buying one
 * back into stock is the expensive mistake this exists to prevent: title does
 * not pass on stolen goods, so the watch is returned to its owner and the
 * money is gone.
 */
export const REGISTER_CHECK_STATUSES = [
  /** Never searched. */
  'UNCHECKED',
  /** Searched, nothing found. */
  'CLEAR',
  /** Found on the register: reported lost or stolen. Do not sell. */
  'RECORDED',
  /** Nothing to search on — no serial number recorded. */
  'NO_SERIAL',
] as const
export type RegisterCheckStatus = (typeof REGISTER_CHECK_STATUSES)[number]

export const REGISTER_CHECK_STATUS_LABELS: Record<RegisterCheckStatus, string> = {
  UNCHECKED: 'Not checked',
  CLEAR: 'Clear',
  RECORDED: 'On the register',
  NO_SERIAL: 'No serial to check',
}

/**
 * Knowing who you are actually dealing with.
 *
 * A watch dealer is a high value dealer for money-laundering purposes, and the
 * obligation is not to hold a company name — it is to have identified a real
 * person behind it and to have looked at their identity document. The company
 * is a wrapper; the director is who signs.
 *
 * The identification expires. Not because the person changes, but because the
 * evidence goes stale: directors resign, documents lapse, and a passport
 * photocopied two years ago proves only what was true two years ago.
 */
export const ID_DOCUMENT_KINDS = [
  /*
   * First, and the default, because it is what nearly everybody hands over.
   *
   * Alex: "most customers will be UAE residents and Emirates ID will be the
   * main information." It filed as a residence permit before — true, and
   * useless: a list that makes the commonest answer the fourth one down is
   * a list that gets mis-picked, and identification filed under the wrong
   * kind is harder to find later rather than easier.
   */
  'EMIRATES_ID',
  'PASSPORT', 'DRIVING_LICENCE', 'NATIONAL_ID', 'RESIDENCE_PERMIT', 'OTHER',
] as const
export type IdDocumentKind = (typeof ID_DOCUMENT_KINDS)[number]

export const ID_DOCUMENT_KIND_LABELS: Record<IdDocumentKind, string> = {
  EMIRATES_ID: 'Emirates ID',
  PASSPORT: 'Passport',
  DRIVING_LICENCE: 'Driving licence',
  NATIONAL_ID: 'National identity card',
  RESIDENCE_PERMIT: 'Residence permit',
  OTHER: 'Other document',
}

/** Whether the director's identity has been checked, and how it went. */
export const ID_CHECK_STATUSES = [
  /** Nobody has looked. */
  'UNCHECKED',
  /** A document was seen and accepted. Expires — see ID_VALIDITY_MONTHS. */
  'VERIFIED',
  /** A document was seen and did not stand up. */
  'REJECTED',
] as const
export type IdCheckStatus = (typeof ID_CHECK_STATUSES)[number]

export const ID_CHECK_STATUS_LABELS: Record<IdCheckStatus, string> = {
  UNCHECKED: 'Not checked',
  VERIFIED: 'Verified',
  REJECTED: 'Rejected',
}

/**
 * Counting the stock you are supposed to have.
 *
 * A stock check is a session with a beginning and an end, not a running
 * tally, because the only count anybody can act on is one taken against a
 * fixed list at a fixed moment. Its lines are a snapshot of what was expected
 * when it opened: a watch sold halfway through the afternoon must not quietly
 * leave the list it is being counted against, or the numbers will never
 * reconcile and nobody will trust the exercise again.
 */
export const STOCK_CHECK_STATUSES = ['OPEN', 'COMPLETED', 'ABANDONED'] as const
export type StockCheckStatus = (typeof STOCK_CHECK_STATUSES)[number]

export const STOCK_CHECK_STATUS_LABELS: Record<StockCheckStatus, string> = {
  OPEN: 'In progress',
  COMPLETED: 'Completed',
  ABANDONED: 'Abandoned',
}

export const STOCK_CHECK_STATUS_TONE: Record<StockCheckStatus, 'accent' | 'good' | 'neutral'> = {
  OPEN: 'accent',
  COMPLETED: 'good',
  ABANDONED: 'neutral',
}

/** What happened when somebody went looking for one particular watch. */
export const STOCK_CHECK_LINE_STATUSES = [
  /** Not looked for yet. */
  'PENDING',
  /** Seen, where it was supposed to be. */
  'FOUND',
  /** Looked for and not found. */
  'MISSING',
  /** Seen, but somewhere else. */
  'FOUND_ELSEWHERE',
] as const
export type StockCheckLineStatus = (typeof STOCK_CHECK_LINE_STATUSES)[number]

export const STOCK_CHECK_LINE_STATUS_LABELS: Record<StockCheckLineStatus, string> = {
  PENDING: 'Not counted',
  FOUND: 'Found',
  MISSING: 'Missing',
  FOUND_ELSEWHERE: 'Found elsewhere',
}

export const STOCK_CHECK_LINE_TONE: Record<StockCheckLineStatus, 'neutral' | 'good' | 'critical' | 'warning'> = {
  PENDING: 'neutral',
  FOUND: 'good',
  MISSING: 'critical',
  FOUND_ELSEWHERE: 'warning',
}

/* ------------------------------------------------------------------ *
 * Trade enquiries.
 *
 * A dealer looking at the trade list, saying so, and the conversation that
 * follows. Deliberately not a deal: a deal is a thing we have decided to
 * pursue, and anybody with a login being able to put one on the board makes
 * the board worthless. An enquiry becomes a deal when somebody approves it.
 * ------------------------------------------------------------------ */

export const TRADE_ENQUIRY_KINDS = ['INTEREST', 'OFFER'] as const
export type TradeEnquiryKind = (typeof TRADE_ENQUIRY_KINDS)[number]

export const TRADE_ENQUIRY_KIND_LABELS: Record<TradeEnquiryKind, string> = {
  INTEREST: 'Asking about it',
  OFFER: 'Offering to buy',
}

/**
 * Where a partner's order stands.
 *
 * No EXPIRED. Alex: "If they reserve the watches they should go on hold and
 * we have a way to retract them if payment isn't made manually." A hold that
 * aged out on its own would put a watch back on offer in the middle of a
 * conversation nobody here knew was still running — and the piece would be
 * sold twice before anybody noticed it had come back.
 */
/**
 * The two kinds of reward campaign a partner can run.
 *
 * Not points. A points scheme is a currency we would have to issue, price,
 * expire and account for, and none of that is a thing a watch dealer should be
 * in the middle of. Both of these resolve to the same act — one person, one
 * watch, one hold — which is why they share everything underneath.
 */
export const CAMPAIGN_KINDS = ['SHORTLIST', 'BUDGET'] as const
export type CampaignKind = (typeof CAMPAIGN_KINDS)[number]

export const CAMPAIGN_KIND_LABELS: Record<CampaignKind, string> = {
  SHORTLIST: 'A shortlist you choose',
  BUDGET: 'An amount each person can spend',
}

/**
 * How a year's incentive is shaped.
 *
 * Alex asked for both, "selected by the brokerage" — so it is the company
 * running the programme that decides, not us. A ladder is the richer one and
 * the one people talk about ("if x Million AED earnt unlocks x incentive");
 * a single target is what a small team actually runs, where everybody knows
 * the number and there is one thing at the end of it.
 */
export const PROGRAMME_KINDS = ['LADDER', 'SINGLE'] as const
export type ProgrammeKind = (typeof PROGRAMME_KINDS)[number]

export const PROGRAMME_KIND_LABELS: Record<ProgrammeKind, string> = {
  LADDER: 'Rungs that unlock more as they go',
  SINGLE: 'One target each, one prize',
}

export const PROGRAMME_KIND_HINTS: Record<ProgrammeKind, string> = {
  LADDER: 'Set the rungs once and every agent climbs the same ladder. '
    + 'Each rung says what it unlocks, so somebody short of the next one can see what it is worth.',
  SINGLE: 'Each agent gets their own figure and one prize against it. '
    + 'Simpler to run, and nothing is unlocked until the figure is met.',
}

/** A programme runs through the same three states a campaign does. */
export const PROGRAMME_STATUSES = ['DRAFT', 'OPEN', 'CLOSED'] as const
export type ProgrammeStatus = (typeof PROGRAMME_STATUSES)[number]

export const PROGRAMME_STATUS_LABELS: Record<ProgrammeStatus, string> = {
  DRAFT: 'Not started',
  OPEN: 'Running',
  CLOSED: 'Finished',
}

export const CAMPAIGN_STATUSES = ['DRAFT', 'OPEN', 'CLOSED'] as const
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number]

export const CAMPAIGN_STATUS_LABELS: Record<CampaignStatus, string> = {
  DRAFT: 'Not sent yet',
  OPEN: 'Open',
  CLOSED: 'Closed',
}

/** What a leaderboard prize is. */
export const PRIZE_KINDS = ['WATCH', 'CASH', 'VOUCHER'] as const
export type PrizeKind = (typeof PRIZE_KINDS)[number]

export const PRIZE_KIND_LABELS: Record<PrizeKind, string> = {
  WATCH: 'Watch',
  CASH: 'Cash',
  VOUCHER: 'Voucher towards a watch',
}

/** How a leaderboard prize is won: by finishing position, or by a target. */
export const PRIZE_RULES = ['RANK', 'TARGET'] as const
export type PrizeRule = (typeof PRIZE_RULES)[number]

export const PARTNER_ORDER_STATUSES = ['PLACED', 'RELEASED', 'COMPLETED'] as const
export type PartnerOrderStatus = (typeof PARTNER_ORDER_STATUSES)[number]

export const PARTNER_ORDER_STATUS_LABELS: Record<PartnerOrderStatus, string> = {
  // "On hold" rather than "placed": the word on the stock screen is Hold, and
  // the thing somebody needs to know about this row is that a watch is off the
  // market because of it.
  PLACED: 'On hold',
  RELEASED: 'Released',
  COMPLETED: 'Sold',
}

export const TRADE_ENQUIRY_STATUSES = ['OPEN', 'APPROVED', 'DECLINED', 'WITHDRAWN'] as const
export type TradeEnquiryStatus = (typeof TRADE_ENQUIRY_STATUSES)[number]

export const TRADE_ENQUIRY_STATUS_LABELS: Record<TradeEnquiryStatus, string> = {
  OPEN: 'Open',
  APPROVED: 'Approved',
  DECLINED: 'Declined',
  WITHDRAWN: 'Withdrawn',
}

export const TRADE_ENQUIRY_STATUS_TONE: Record<TradeEnquiryStatus, 'accent' | 'gold' | 'neutral' | 'danger'> = {
  OPEN: 'gold',
  APPROVED: 'accent',
  DECLINED: 'danger',
  WITHDRAWN: 'neutral',
}

/**
 * What a running cost is for.
 *
 * A fixed list rather than free text, so the P&L can subtotal without
 * anybody having to agree on what counts as "admin" — two spellings of
 * "Rent" would otherwise become two lines of the statement.
 *
 * `SALARIES` is for everybody who is not on the sales floor. The
 * salespeople's retainers are held against each person on Sales people and
 * read from there, so they are not typed here and cannot be counted twice.
 */
export const OVERHEAD_CATEGORIES = [
  'RENT', 'SALARIES', 'MARKETING', 'SOFTWARE', 'INSURANCE',
  'UTILITIES', 'PROFESSIONAL', 'TRAVEL', 'FINANCE', 'OTHER',
] as const
export type OverheadCategory = (typeof OVERHEAD_CATEGORIES)[number]

export const OVERHEAD_CATEGORY_LABELS: Record<OverheadCategory, string> = {
  RENT: 'Rent & premises',
  SALARIES: 'Salaries (non-sales)',
  MARKETING: 'Marketing',
  SOFTWARE: 'Software & subscriptions',
  INSURANCE: 'Insurance',
  UTILITIES: 'Utilities',
  PROFESSIONAL: 'Professional fees',
  TRAVEL: 'Travel',
  FINANCE: 'Bank & finance charges',
  OTHER: 'Other',
}

/**
 * How often a running cost falls due.
 *
 * The amount is stored as it appears on the invoice — a quarter's rent is a
 * quarter's rent — and the report divides it down to a month. Storing a
 * third of the figure instead would lose the number anybody could check
 * against the bill.
 */
export const OVERHEAD_CADENCES = ['MONTHLY', 'QUARTERLY', 'ANNUAL', 'ONE_OFF'] as const
export type OverheadCadence = (typeof OVERHEAD_CADENCES)[number]

export const OVERHEAD_CADENCE_LABELS: Record<OverheadCadence, string> = {
  MONTHLY: 'Every month',
  QUARTERLY: 'Every quarter',
  ANNUAL: 'Every year',
  ONE_OFF: 'One-off',
}

/** How many times a year this falls due. A one-off falls due once, ever. */
export const OVERHEAD_PER_YEAR: Record<OverheadCadence, number> = {
  MONTHLY: 12, QUARTERLY: 4, ANNUAL: 1, ONE_OFF: 0,
}

/* ================= USDT wallets ================= */

/**
 * The chains a USDT payment can arrive on.
 *
 * Alex settles on both. TRON carries most of it — a transfer costs a dollar
 * or two and clears in a minute, which is why the trade in Dubai runs on it —
 * and Ethereum carries the larger, slower institutional payments.
 *
 * The token is the same dollar either side and has six decimals on both,
 * which is the only arithmetic fact the rest of the system needs.
 */
export const WALLET_CHAINS = ['TRON', 'ETHEREUM'] as const
export type WalletChain = (typeof WALLET_CHAINS)[number]

export const WALLET_CHAIN_LABELS: Record<WalletChain, string> = {
  TRON: 'TRON (TRC-20)',
  ETHEREUM: 'Ethereum (ERC-20)',
}

/** The USDT contract on each chain. Not configurable: these are the token. */
export const USDT_CONTRACTS: Record<WalletChain, string> = {
  TRON: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
  ETHEREUM: '0xdac17f958d2ee523a2206206994597c13d831ec7',
}

/** USDT is six decimals on both chains. */
export const USDT_DECIMALS = 6

/** Money in, money out. Ours is the wallet; the direction is relative to it. */
export const TRANSFER_DIRECTIONS = ['IN', 'OUT'] as const
export type TransferDirection = (typeof TRANSFER_DIRECTIONS)[number]

/** Who proposed a link, kept after approval because it is a different fact. */
export const LINK_BASES = ['RULE', 'AI', 'HUMAN'] as const
export type LinkBasis = (typeof LINK_BASES)[number]
