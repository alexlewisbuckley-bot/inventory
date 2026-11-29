import { moneyPrefix } from './currency'
import {
  BASE_CURRENCY,
  CONDITIONS, CONDITION_LABELS, CUSTOMER_STATUSES, CUSTOMER_STATUS_LABELS,
  CUSTOMER_TIERS, CUSTOMER_TIER_LABELS, CUSTOMER_TYPES, CUSTOMER_TYPE_LABELS,
  DELIVERY_STATUSES, DELIVERY_STATUS_LABELS, LEAD_SOURCES, LEAD_SOURCE_LABELS,
  PAYMENT_STATUSES, PAYMENT_STATUS_LABELS, PRODUCT_TYPES, PRODUCT_TYPE_LABELS,
  REGISTER_CHECK_STATUSES, REGISTER_CHECK_STATUS_LABELS,
  MISSING_FACTS, MISSING_FACT_LABELS,
  SALE_CHANNELS, SALE_CHANNEL_LABELS,
  WATCH_STATUSES, WATCH_STATUS_LABELS, WEARS, WEARS_LABELS,
} from './enums'

/**
 * One filter grammar for every list.
 *
 * V1 gave each list its own bespoke query parameters — `status` repeated,
 * `unpricedOnly=true`, `minPrice`, `locationId` — which meant every new filter
 * was a new parameter, a new parser and a new thing for the URL to get wrong.
 * Worse, it made a filter *expressible only if somebody had built a control
 * for it*: there was no way to ask for "cost over £10,000 and not in the
 * vault" because nothing on the toolbar offered that combination.
 *
 * A field/operator/value model fixes both. The list of fields is data, the
 * operators come from the field's type, and the URL carries clauses rather
 * than named parameters. Adding a filterable column becomes one entry in a
 * table instead of a change in four files.
 *
 * ## The wire format
 *
 * Clauses ride in repeated `f` parameters, `field:operator:value|value`:
 *
 *   ?f=status:is:IN_STOCK|RESERVED&f=purchasePriceGbp:gt:1000000
 *
 * Readable, hand-editable, and short enough to paste into a message — which
 * matters, because a filtered list that cannot be sent to a colleague is a
 * filtered list that gets described down a phone instead.
 *
 * ## Hostile input
 *
 * Everything arriving from a URL is assumed to be wrong. Unknown fields,
 * operators a field does not support, enum values that are not in the enum,
 * numbers that are not numbers, and absurd clause counts are all dropped
 * silently rather than thrown — a shared link with one stale filter in it
 * should still open the list, not an error page.
 */

export type FilterOperator =
  | 'is' | 'isNot'
  | 'contains' | 'notContains'
  | 'gt' | 'lt'
  // Inclusive, and the pair a slider writes. A range control's handles ARE
  // the range: stopping one on 36mm and being shown "under 36mm" takes every
  // 36mm watch out of the answer, which is the one size the person was
  // pointing at. The strict pair stays — "cost is over ten thousand" is a
  // sentence somebody means — and every link already written in it still
  // reads.
  | 'gte' | 'lte'
  | 'before' | 'after'
  | 'isEmpty' | 'isNotEmpty'

export type FieldType = 'enum' | 'text' | 'number' | 'money' | 'date' | 'boolean' | 'reference'

export interface FieldSpec {
  key: string
  label: string
  type: FieldType
  /** Enum options, or reference options supplied at runtime (locations, brands). */
  options?: ReadonlyArray<{ value: string; label: string }>
  /** Reference fields load their options from the server; this names the set. */
  optionSource?: string
  /** Overrides the default operators for the type. */
  operators?: readonly FilterOperator[]
  /**
   * Which band of the `+ Filter` menu this belongs to.
   *
   * Eighteen fields in one unbroken column is a list to be read rather than a
   * menu to be used: nothing tells the eye where "how much did it cost" sits
   * relative to "whose is it", so every use is a scan from the top. The bands
   * are drawn as rules between groups, not as headings — a heading in a menu
   * this short costs more height than it saves.
   */
  group?: string
  /**
   * What the number is measured in, for a chip that has to read as a sentence.
   *
   * "Case size is up to 31" is a number floating free of what it counts, next
   * to a slider whose own labels say 31mm. Only numbers need this: money
   * carries its currency and a date carries its format.
   */
  unit?: string
}

export interface FilterClause {
  field: string
  operator: FilterOperator
  /** Empty for `isEmpty` / `isNotEmpty`. Multiple values mean "any of". */
  values: string[]
}

/**
 * Which operators a type offers.
 *
 * Deliberately short lists. A filter builder that offers eleven operators on a
 * text field is a filter builder people close again — nobody has ever wanted
 * "does not start with" on a supplier name, and offering it costs everybody
 * else a longer menu.
 */
const OPERATORS_FOR: Record<FieldType, readonly FilterOperator[]> = {
  enum: ['is', 'isNot'],
  reference: ['is', 'isNot'],
  text: ['contains', 'notContains', 'isEmpty', 'isNotEmpty'],
  number: ['lte', 'gte', 'gt', 'lt', 'is', 'isEmpty', 'isNotEmpty'],
  // "Is empty" on a price is the unpriced-stock query, which is the single
  // most-used filter in the product. Leaving it off a money field would have
  // meant keeping `unpricedOnly=true` as a special case forever.
  money: ['lte', 'gte', 'gt', 'lt', 'isEmpty', 'isNotEmpty'],
  date: ['after', 'before', 'isEmpty', 'isNotEmpty'],
  boolean: ['is'],
}

export const OPERATOR_LABELS: Record<FilterOperator, string> = {
  is: 'is',
  isNot: 'is not',
  contains: 'contains',
  notContains: 'does not contain',
  gt: 'is over',
  lt: 'is under',
  gte: 'is from',
  lte: 'is up to',
  after: 'is after',
  before: 'is before',
  isEmpty: 'is empty',
  isNotEmpty: 'is not empty',
}

/** Operators that take no value at all. */
const VALUELESS: ReadonlySet<FilterOperator> = new Set(['isEmpty', 'isNotEmpty'])

export function operatorsFor(field: FieldSpec): readonly FilterOperator[] {
  return field.operators ?? OPERATORS_FOR[field.type]
}

// ---------------------------------------------------------------------------
// Field specifications, per object
// ---------------------------------------------------------------------------

const enumOptions = <T extends string>(values: readonly T[], labels: Record<T, string>) =>
  values.map((value) => ({ value, label: labels[value] }))

export const WATCH_FIELDS: readonly FieldSpec[] = [
  // Grouped in the order somebody thinks: where the watch stands, what it is,
  // what it is worth, what is still owed on the record. The `+ Filter` menu
  // rules between the groups and reads them back in the same order.
  //
  // Two fields were taken out rather than tidied: `model` and `serial`, text
  // filters over two of the five columns the search box already matches — the
  // others being the model name, the brand and the stock number — so reaching
  // them cost three taps to do less than typing. One line each if either is
  // ever wanted back.
  //
  // `productType` nearly went with them, on the grounds that the handbags are
  // not live on the website. They are a seventh of the stock, which is the
  // difference between a filter with one answer and the only cut that
  // separates two businesses sharing a list. Counted before cutting.
  { key: 'status', label: 'Status', type: 'enum', options: enumOptions(WATCH_STATUSES, WATCH_STATUS_LABELS), group: 'where' },
  { key: 'locationId', label: 'Location', type: 'reference', optionSource: 'locations', group: 'where' },
  { key: 'ownerId', label: 'Owner', type: 'reference', optionSource: 'owners', group: 'where' },
  { key: 'supplierId', label: 'Supplier', type: 'reference', optionSource: 'suppliers', group: 'where' },
  { key: 'productType', label: 'Type', type: 'enum', options: enumOptions(PRODUCT_TYPES, PRODUCT_TYPE_LABELS), group: 'what' },
  { key: 'brandId', label: 'Brand', type: 'reference', optionSource: 'brands', group: 'what' },
  { key: 'condition', label: 'Condition', type: 'enum', options: enumOptions(CONDITIONS, CONDITION_LABELS), group: 'what' },
  // Two questions about a watch rather than two columns of it — see
  // DerivedBinding in filter-sql. Both are restricted to is / is not: the
  // operators the type would otherwise offer, "is empty" above all, have no
  // meaning for a question that is answered for every row.
  {
    key: 'wears',
    label: 'Worn by',
    type: 'enum',
    options: enumOptions(WEARS, WEARS_LABELS),
    operators: ['is', 'isNot'],
    group: 'what',
  },
  // The three a customer actually asks in: what model, how much, what size.
  // `family` is a question about the model name rather than a column of its
  // own — the model column holds the reference, which is what a dealer files
  // by, while a customer asks for a Daytona. Its options come from stock, so
  // they are supplied at runtime rather than listed here.
  // A reference, not an enum, and the distinction is load-bearing: an enum's
  // values are validated against a closed list, and a family name is not one
  // — it is whatever is in the case this morning. Declared as an enum it
  // passed every check and then had all its values stripped on the way to
  // the query, so the filter silently returned the whole book.
  { key: 'family', label: 'Model', type: 'reference', optionSource: 'families', group: 'what' },
  // Dial and metal, asked the way a customer asks them: "a green one", "white
  // gold". References rather than enums for the same reason as family — the
  // answers are whatever is in the case this morning, and an enum would have
  // its values stripped on the way to the query and quietly return the book.
  //
  // Both are coarsened before they are offered. The records hold a sentence —
  // "Pink, diamond-set", "Oyster (72419)" — and a filter wants the thing:
  // Pink, Oyster. See HEAD_SQL in the watch repository, which does the
  // cutting, and `withoutDescription` in shopify-metafields, which does the
  // same job for the storefront.
  { key: 'dial', label: 'Dial', type: 'reference', optionSource: 'dials', group: 'what' },
  { key: 'material', label: 'Metal', type: 'reference', optionSource: 'materials', group: 'what' },
  { key: 'year', label: 'Year', type: 'number', group: 'what' },
  // Across the case, excluding the crown. A number, not bands: somebody says
  // "about 36" and means a range around it, which four fixed brackets cannot
  // express however carefully the brackets are chosen.
  { key: 'caseSizeMm', label: 'Case size', type: 'number', group: 'what', unit: 'mm' },
  { key: 'purchasePriceGbp', label: 'Cost', type: 'money', group: 'worth' },
  { key: 'estSaleGbp', label: 'Retail', type: 'money', group: 'worth' },
  { key: 'purchaseDate', label: 'Bought', type: 'date', group: 'worth' },
  {
    key: 'missing',
    label: 'Missing',
    type: 'enum',
    options: enumOptions(MISSING_FACTS, MISSING_FACT_LABELS),
    operators: ['is', 'isNot'],
    group: 'record',
  },
  {
    key: 'registerCheckStatus',
    label: 'Register check',
    type: 'enum',
    options: enumOptions(REGISTER_CHECK_STATUSES, REGISTER_CHECK_STATUS_LABELS),
    group: 'record',
  },
]

export const CONTACT_FIELDS: readonly FieldSpec[] = [
  { key: 'customerType', label: 'Side', type: 'enum', options: enumOptions(CUSTOMER_TYPES, CUSTOMER_TYPE_LABELS) },
  { key: 'tier', label: 'Tier', type: 'enum', options: enumOptions(CUSTOMER_TIERS, CUSTOMER_TIER_LABELS) },
  { key: 'status', label: 'Status', type: 'enum', options: enumOptions(CUSTOMER_STATUSES, CUSTOMER_STATUS_LABELS) },
  { key: 'leadSource', label: 'Came from', type: 'enum', options: enumOptions(LEAD_SOURCES, LEAD_SOURCE_LABELS) },
  { key: 'ownerId', label: 'Looked after by', type: 'reference', optionSource: 'users' },
  { key: 'company', label: 'Company', type: 'text' },
  { key: 'country', label: 'Country', type: 'text' },
  { key: 'lastContactedAt', label: 'Last spoken to', type: 'date' },
]

export const SALE_FIELDS: readonly FieldSpec[] = [
  /*
   * Who sold it.
   *
   * The repository could already filter on this column — it is in the
   * filterable map — and nothing could ask for it, because the field was
   * not on this list. So the one question the sales-by-person report
   * invites you to ask of the ledger was the one question the ledger could
   * not answer, and the report linked to a text search for the person's
   * name instead: every sale ever whose invoice, buyer or model happened to
   * contain "Alex".
   */
  { key: 'soldById', label: 'Sold by', type: 'reference', optionSource: 'salesPeople' },
  { key: 'channel', label: 'Channel', type: 'enum', options: enumOptions(SALE_CHANNELS, SALE_CHANNEL_LABELS) },
  { key: 'paymentStatus', label: 'Payment', type: 'enum', options: enumOptions(PAYMENT_STATUSES, PAYMENT_STATUS_LABELS) },
  { key: 'deliveryStatus', label: 'Delivery', type: 'enum', options: enumOptions(DELIVERY_STATUSES, DELIVERY_STATUS_LABELS) },
  { key: 'saleAmountGbp', label: 'Amount', type: 'money' },
  { key: 'profitGbp', label: 'Profit', type: 'money' },
  { key: 'saleDate', label: 'Sold', type: 'date' },
]

export const FIELD_SETS = {
  watch: WATCH_FIELDS,
  contact: CONTACT_FIELDS,
  sale: SALE_FIELDS,
} as const

export type ObjectKind = keyof typeof FIELD_SETS

// ---------------------------------------------------------------------------
// Encoding and decoding
// ---------------------------------------------------------------------------

/** Beyond this a URL is being used as a database, and something has gone wrong. */
const MAX_CLAUSES = 20
const MAX_VALUES = 40
const MAX_VALUE_LENGTH = 120

const isIsoDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))

/**
 * Is this clause coherent for its field?
 *
 * Split out from parsing so it can be reused when a clause is built in the
 * interface — the same rules decide what the builder may offer and what the
 * URL is allowed to say, which is the only way those two can agree.
 */
export function validateClause(clause: FilterClause, fields: readonly FieldSpec[]): FilterClause | null {
  const field = fields.find((spec) => spec.key === clause.field)
  if (!field) return null
  if (!operatorsFor(field).includes(clause.operator)) return null

  if (VALUELESS.has(clause.operator)) {
    return { field: field.key, operator: clause.operator, values: [] }
  }

  let values = clause.values
    .map((value) => value.trim())
    .filter((value) => value.length > 0 && value.length <= MAX_VALUE_LENGTH)
    .slice(0, MAX_VALUES)

  if (field.type === 'enum') {
    const allowed = new Set(field.options?.map((option) => option.value))
    values = values.filter((value) => allowed.has(value))
  }

  if (field.type === 'number' || field.type === 'money') {
    values = values.filter((value) => /^-?\d+(\.\d+)?$/.test(value))
    // "over 5000 or over 9000" is not a filter anybody means. Comparison
    // operators take exactly one value; extra ones are somebody hand-editing a
    // URL, and the first is the only defensible reading.
    values = values.slice(0, 1)
  }

  if (field.type === 'date') {
    values = values.filter(isIsoDate).slice(0, 1)
  }

  if (field.type === 'boolean') {
    values = values.filter((value) => value === 'true' || value === 'false').slice(0, 1)
  }

  if (values.length === 0) return null
  // Duplicates in an "any of" list change nothing and make the chip lie about
  // how many things are selected.
  return { field: field.key, operator: clause.operator, values: [...new Set(values)] }
}

/** `status:is:IN_STOCK|RESERVED` → a clause, or null if it is nonsense. */
export function parseClause(raw: string, fields: readonly FieldSpec[]): FilterClause | null {
  // Split on the first two colons only: a text value may legitimately contain
  // one, and `model:contains:GMT-Master II: 1675` must not lose its tail.
  const first = raw.indexOf(':')
  if (first < 1) return null
  const second = raw.indexOf(':', first + 1)

  const field = raw.slice(0, first)
  const operator = (second === -1 ? raw.slice(first + 1) : raw.slice(first + 1, second)) as FilterOperator
  const rest = second === -1 ? '' : raw.slice(second + 1)

  return validateClause({ field, operator, values: rest ? rest.split('|') : [] }, fields)
}

export function encodeClause(clause: FilterClause): string {
  if (VALUELESS.has(clause.operator)) return `${clause.field}:${clause.operator}`
  return `${clause.field}:${clause.operator}:${clause.values.join('|')}`
}

/**
 * Every valid clause in a query string, in the order they appear.
 *
 * Silently drops what it cannot understand. A link somebody shared six months
 * ago, carrying a filter on a column that has since been renamed, should open
 * the list with the filters that still make sense rather than an error page —
 * the recipient did nothing wrong and cannot fix it.
 */
export function parseFilters(
  params: URLSearchParams | string,
  fields: readonly FieldSpec[],
): FilterClause[] {
  const search = typeof params === 'string' ? new URLSearchParams(params) : params
  const clauses: FilterClause[] = []
  const seen = new Set<string>()

  for (const raw of search.getAll('f').slice(0, MAX_CLAUSES)) {
    const clause = parseClause(raw, fields)
    if (!clause) continue
    // One clause per field/operator pair. Two `status:is` clauses is somebody
    // clicking twice, and honouring both would AND them into nothing.
    const key = `${clause.field}:${clause.operator}`
    if (seen.has(key)) continue
    seen.add(key)
    clauses.push(clause)
  }

  return clauses
}

/**
 * The V1 parameters, read as the clauses they always meant.
 *
 * The grammar replaced `?status=SOLD&locationId=…` but the links did not all
 * follow, and the two shapes failed in different ways. `ownerId` was simply
 * never read, so "View stock" on an owner showed the whole book. The others
 * were read, and filtered, and appeared nowhere: the toolbar builds its chips
 * from the clauses, so a list narrowed by a V1 parameter looked unfiltered,
 * could not be widened by clicking anything, and lit no view chip.
 *
 * Translating rather than deleting, because the links that carry these shapes
 * are also in bookmarks, in notes and in messages people sent each other, and
 * the kind thing to do with an old link is answer it.
 *
 * Returns the clauses and the keys they came from, so the caller can swap one
 * for the other and send the reader to a URL that describes what they are
 * looking at.
 */
export function legacyClauses(
  params: URLSearchParams,
): { clauses: FilterClause[]; keys: string[] } {
  const clauses: FilterClause[] = []
  const keys: string[] = []

  const reference = (key: string, field: string) => {
    const values = params.getAll(key).filter(Boolean)
    if (!values.length) return
    keys.push(key)
    clauses.push({ field, operator: 'is', values })
  }

  reference('status', 'status')
  reference('locationId', 'locationId')
  reference('ownerId', 'ownerId')
  reference('supplierId', 'supplierId')
  reference('brandId', 'brandId')

  // Not a field of its own: "unpriced" is the absence of a retail price, and
  // saying so in the grammar is what lets somebody then widen it.
  if (params.get('unpricedOnly') === 'true') {
    keys.push('unpricedOnly')
    clauses.push({ field: 'estSaleGbp', operator: 'isEmpty', values: [] })
  }

  const from = params.get('purchasedFrom')
  if (from) {
    keys.push('purchasedFrom')
    clauses.push({ field: 'purchaseDate', operator: 'after', values: [from] })
  }
  const to = params.get('purchasedTo')
  if (to) {
    keys.push('purchasedTo')
    clauses.push({ field: 'purchaseDate', operator: 'before', values: [to] })
  }

  return { clauses, keys }
}

/** Write clauses back into a query string, leaving every other parameter alone. */
export function applyFilters(params: URLSearchParams, clauses: FilterClause[]): URLSearchParams {
  const next = new URLSearchParams(params.toString())
  next.delete('f')
  for (const clause of clauses.slice(0, MAX_CLAUSES)) next.append('f', encodeClause(clause))
  // Any change to the filter set invalidates the page number: page 4 of a
  // narrower result is usually empty, which reads as "no matches".
  next.delete('page')
  return next
}

// ---------------------------------------------------------------------------
// Description
// ---------------------------------------------------------------------------

/**
 * A clause as a person would say it.
 *
 * Used on the chip and in the "no matches" message. The second is the one that
 * matters: an empty list that says "nothing matched" is a dead end, and one
 * that says "nothing is in stock, over £10,000, bought before March" tells the
 * reader which condition to relax.
 */
export function describeClause(
  clause: FilterClause,
  fields: readonly FieldSpec[],
  resolve?: (field: string, value: string) => string | undefined,
): string {
  const field = fields.find((spec) => spec.key === clause.field)
  if (!field) return clause.field

  if (VALUELESS.has(clause.operator)) {
    return `${field.label} ${OPERATOR_LABELS[clause.operator]}`
  }

  const labelled = clause.values.map((value) => {
    const fromOptions = field.options?.find((option) => option.value === value)?.label
    return fromOptions ?? resolve?.(field.key, value) ?? formatValue(field, value)
  })

  const joined = labelled.length === 1
    ? labelled[0]!
    // "any of" rather than a bare comma list: "Status is In stock, Reserved"
    // reads as a conjunction and means the opposite of what it does.
    : `any of ${labelled.slice(0, -1).join(', ')} or ${labelled[labelled.length - 1]}`

  return `${field.label} ${OPERATOR_LABELS[clause.operator]} ${joined}`
}

function formatValue(field: FieldSpec, value: string): string {
  if (field.type === 'money') {
    // The symbol of the currency the figure is STORED in, which is the only
    // one this function can know. It had a pound sign hard-coded, and the
    // stored currency has been dollars since 0018 — so a chip read "Retail is
    // under £7,000" over a number that meant seven thousand dollars, which is
    // the one mistake a price label must never make.
    //
    // Anything rendered where a person has chosen a display currency passes a
    // `resolve` that converts and formats; this is the fallback beneath that.
    const major = Number(value)
    return Number.isFinite(major)
      ? `${moneyPrefix(BASE_CURRENCY)}${major.toLocaleString('en-GB')}`
      : value
  }
  if (field.type === 'number' && field.unit) {
    const number = Number(value)
    return Number.isFinite(number) ? `${number.toLocaleString('en-GB')}${field.unit}` : value
  }
  if (field.type === 'date') {
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime())
      ? value
      : parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  }
  return value
}

/** The whole filter set as one sentence, for an empty state. */
export function describeFilters(
  clauses: FilterClause[],
  fields: readonly FieldSpec[],
  resolve?: (field: string, value: string) => string | undefined,
): string {
  if (clauses.length === 0) return ''
  return clauses.map((clause) => describeClause(clause, fields, resolve)).join(', and ')
}

/**
 * Next's searchParams, as a URLSearchParams the filter parser understands.
 *
 * Next hands over `Record<string, string | string[]>`; the grammar reads
 * repeated keys. Written once here rather than three times, because the shape
 * with the array in it is exactly where a hand-rolled conversion drops the
 * second clause and nobody notices.
 */
export function toSearchParams(
  searchParams: Record<string, string | string[] | undefined>,
): URLSearchParams {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(searchParams)) {
    if (value === undefined) continue
    for (const item of Array.isArray(value) ? value : [value]) params.append(key, item)
  }
  return params
}

/**
 * The stock list means stock you hold, without saying so in the URL.
 *
 * Alex: "There is no need for this status is not sold - let's just have
 * this as default and sold watches can be viewed in sales."
 *
 * Sold stock was excluded by a real clause, put in the URL by a redirect
 * off the bare page. That kept the URL describing the screen, which is
 * worth something — but it also meant the filter bar opened with a chip
 * nobody had added and the Filters button read "1" before anybody had
 * filtered anything, which teaches people to clear a filter before they
 * start. A sold watch is a sale, and Sales is where sales are read.
 *
 * Applied where the URL becomes a query rather than in the repository, so
 * it is one line from the page that owns the rule and the repository goes
 * on answering exactly what it was asked.
 *
 * Say anything at all about status and yours wins — the Sold view, a
 * status filter you add by hand, a link somebody sent you. The default is
 * only for a question that did not mention it.
 */
export function defaultedFilters(clauses: FilterClause[]): FilterClause[] {
  if (clauses.some((clause) => clause.field === 'status')) return clauses
  return [...clauses, { field: 'status', operator: 'isNot', values: ['SOLD'] }]
}
