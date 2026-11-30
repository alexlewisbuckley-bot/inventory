import { and, asc, count, desc, eq, gte, inArray, isNull, like, lte, or, sql, type SQL } from 'drizzle-orm'
import { db } from '../db/client'
import { liveSale } from '../db/predicates'
import { brands, customers, locations, sales, salesPeople, suppliers, users, watches } from '../db/schema'
import { filtersToSql, type ColumnMap } from './filter-sql'
import { SALE_FIELDS, type FilterClause } from '@/lib/filters'
import { isPlaceholderInvoiceNo, normaliseInvoiceNo } from '@/lib/xero-match'
import type {
  CurrencyCode, DeliveryStatus, PaymentStatus, SaleChannel,
} from '@/lib/enums'

export interface SaleListItem {
  id: string
  invoiceNo: string
  /**
   * How many live sales share this invoice number, this row included.
   *
   * Counted across the book rather than over the page, so an invoice
   * covering ten watches still says ten when a filter has narrowed the
   * view to three.
   *
   * Always 1 where the reference is a placeholder. "TBC" is not an
   * invoice number, it is the absence of one, and several sales carry it
   * at once — counting them together said "2 watches" over two unrelated
   * single sales.
   */
  invoiceLines: number
  saleDate: Date
  /**
   * The amount and currency as actually agreed, alongside the base figures.
   *
   * Carried so a correction opens on what was typed rather than on a
   * conversion of it: a sale struck at 55,000 dirhams should reappear as
   * 55,000 dirhams, not as the dollar figure it was converted to and back.
   * `saleAmount` is null on sales booked before the column existed, where the
   * base figure is all there is.
   */
  saleAmount: number | null
  saleCurrency: CurrencyCode
  paymentStatus: PaymentStatus
  /** Xero's dates, which the always-on quality flags are measured against. */
  dueOn: Date | null
  paidOn: Date | null
  /** Which Xero import last accounted for this sale, if any. */
  xeroSeenImportId: string | null
  deliveryStatus: DeliveryStatus
  customerCompany: string | null
  notes: string | null
  /**
   * What the watch cost, as agreed. The base figure is `costGbp`; these two
   * are what was actually typed, so a correction opens on the same number
   * rather than on a conversion of it.
   */
  purchaseAmount: number | null
  purchaseCurrency: CurrencyCode
  /**
   * Who sold it, as against `recordedByName`, who typed it in. Null on every
   * sale booked before the list existed, and the reports say so rather than
   * guessing.
   */
  soldById: string | null
  soldByName: string | null
  amountUsd: number
  amountGbp: number
  profitUsd: number
  profitGbp: number
  marginBps: number
  channel: SaleChannel
  customerName: string | null
  /**
   * The account behind the name, where there is one.
   *
   * Declared and selected so the ledger's customer column can be a link.
   * It was neither: the name arrived as text with nothing to open, which
   * is why a customer in the ledger was a dead end.
   */
  customerId: string | null
  stockNo: number
  watchId: string
  model: string
  brandName: string
  supplierName: string
  costGbp: number
  costUsd: number | null
  /** Difference between realised price and the estimate set before sale, GBP. */
  vsEstimateGbp: number | null
  recordedByName: string
}

export interface SaleQuery {
  q?: string
  /** V2 filter clauses, already validated by src/lib/filters.ts. */
  f?: FilterClause[]
  channel?: SaleChannel[]
  from?: Date
  to?: Date
  sort?: 'saleDate' | 'amount' | 'profit' | 'margin' | 'stockNo'
  dir?: 'asc' | 'desc'
  page?: number
  perPage?: number
}

function filters(query: SaleQuery): SQL | undefined {
  const clauses: (SQL | undefined)[] = [liveSale()]
  if (query.q) {
    const term = `%${query.q.toLowerCase()}%`
    clauses.push(or(
      like(sql`lower(${sales.invoiceNo})`, term),
      like(sql`lower(${sales.customerName})`, term),
    // The account's name as well as the one typed on the day, or searching
    // for the person finds only the sales somebody happened to file under
    // their name rather than their company's.
    like(sql`lower(coalesce(${customers.firstName}, '') || ' ' || coalesce(${customers.lastName}, ''))`, term),
    like(sql`lower(coalesce(${customers.company}, ''))`, term),
      like(sql`lower(${salesPeople.name})`, term),
      like(sql`lower(${watches.model})`, term),
      like(sql`cast(${watches.stockNo} as text)`, term),
    ))
  }
  if (query.channel?.length) clauses.push(inArray(sales.channel, query.channel))
  if (query.from) clauses.push(gte(sales.saleDate, query.from))
  if (query.to) clauses.push(lte(sales.saleDate, query.to))

  const grammar = filtersToSql(query.f ?? [], SALE_COLUMNS, SALE_FIELDS)
  if (grammar) clauses.push(grammar)

  const present = clauses.filter(Boolean) as SQL[]
  return present.length > 0 ? and(...present) : undefined
}

/** Which column each filterable sale field means. */
const SALE_COLUMNS: ColumnMap = {
  channel: { column: sales.channel, kind: 'enum' },
  paymentStatus: { column: sales.paymentStatus, kind: 'enum' },
  deliveryStatus: { column: sales.deliveryStatus, kind: 'enum' },
  saleAmountGbp: { column: sales.saleAmountGbp, kind: 'money' },
  profitGbp: { column: sales.profitGbp, kind: 'money' },
  saleDate: { column: sales.saleDate, kind: 'date' },
  soldById: { column: sales.soldById, kind: 'enum' },
}

function order(query: SaleQuery): SQL {
  const direction = query.dir === 'asc' ? asc : desc
  switch (query.sort) {
    case 'amount': return direction(sales.saleAmountGbp)
    case 'profit': return direction(sales.profitGbp)
    case 'margin': return direction(sales.marginBps)
    case 'stockNo': return direction(watches.stockNo)
    case 'saleDate':
    default: return direction(sales.saleDate)
  }
}

/**
 * How many live sales carry each of these references.
 *
 * A second query rather than a correlated subquery on the page, because
 * which references count as references is a rule with judgement in it —
 * "TBC" and "N/A" name no invoice — and that rule lives in one place, in
 * TypeScript. Writing it in SQL as well would be two copies of it, free to
 * drift apart silently. SQL is left doing only the mechanical half:
 * matching the text the way normaliseInvoiceNo does, so that "INV-1" and
 * "inv-1 " are the one invoice they plainly are.
 *
 * Placeholders are never asked about, so they are absent from the map and
 * every caller reads them as a single line.
 */
async function invoiceLineCounts(references: string[]): Promise<Map<string, number>> {
  const keys = [...new Set(
    references.filter((ref) => !isPlaceholderInvoiceNo(ref)).map(normaliseInvoiceNo),
  )]
  if (keys.length === 0) return new Map()

  const rows = await db.select({
    key: NORMALISED_INVOICE_NO,
    lines: count(),
  })
    .from(sales)
    .where(and(liveSale(), inArray(NORMALISED_INVOICE_NO, keys)))
    .groupBy(NORMALISED_INVOICE_NO)

  return new Map(rows.map((row) => [row.key, Number(row.lines)]))
}

/**
 * normaliseInvoiceNo, in SQL.
 *
 * Kept beside the query that needs it and pinned against its TypeScript
 * twin by test, since the two have to agree for the counts to land on the
 * right rows.
 */
const NORMALISED_INVOICE_NO = sql<string>`upper(regexp_replace(btrim(${sales.invoiceNo}), '[\s_]+', '', 'g'))`

/**
 * What the ledger calls the buyer.
 *
 * The account's name where the sale is filed against one, and what was
 * typed on the day where it is not.
 *
 * `sales.customerName` is free text saved per sale, so the same person
 * read differently on every row depending on who was at the keyboard and
 * what they felt like typing: Alex found one sale under a man's name and
 * the rest under his company's, with nothing to say they were the same
 * buyer. A name on a sale is a record of what was written on the invoice;
 * it is not an answer to "who bought this", and the ledger was asking it
 * the wrong question.
 *
 * The typed name is not lost — it is still on the sale and still what the
 * correction dialog opens on. It is simply no longer what the column
 * prints when the book knows better.
 */
const BUYER_NAME = sql<string | null>`coalesce(
  nullif(trim(coalesce(${customers.firstName}, '') || ' ' || coalesce(${customers.lastName}, '')), ''),
  nullif(trim(coalesce(${customers.company}, '')), ''),
  ${sales.customerName}
)`

export async function findSales(query: SaleQuery) {
  const page = Math.max(1, query.page ?? 1)
  const perPage = Math.min(200, query.perPage ?? 25)
  const where = filters(query)

  const [rows, totals] = await Promise.all([
    db.select({
      id: sales.id, invoiceNo: sales.invoiceNo, saleDate: sales.saleDate,
      amountUsd: sales.saleAmountUsd, amountGbp: sales.saleAmountGbp,
      profitUsd: sales.profitUsd, profitGbp: sales.profitGbp, marginBps: sales.marginBps,
      channel: sales.channel, customerName: BUYER_NAME,
      customerId: sales.customerId,
      saleAmount: sales.saleAmount, saleCurrency: sales.saleCurrency,
      paymentStatus: sales.paymentStatus, deliveryStatus: sales.deliveryStatus,
      dueOn: sales.dueOn, paidOn: sales.paidOn, xeroSeenImportId: sales.xeroSeenImportId,
      customerCompany: sales.customerCompany, notes: sales.notes,
      purchaseAmount: watches.purchaseAmount, purchaseCurrency: watches.purchaseCurrency,
      soldById: sales.soldById, soldByName: salesPeople.name,
      stockNo: watches.stockNo, watchId: watches.id, model: watches.model,
      costGbp: watches.purchasePriceGbp, costUsd: watches.purchasePriceUsd,
      estSaleGbp: watches.estSaleGbp,
      brandName: brands.name, supplierName: suppliers.name, recordedByName: users.name,
    })
      .from(sales)
      .innerJoin(watches, eq(watches.id, sales.watchId))
      .innerJoin(brands, eq(brands.id, watches.brandId))
      .innerJoin(suppliers, eq(suppliers.id, watches.supplierId))
      .innerJoin(users, eq(users.id, sales.recordedById))
      // Left, not inner: a sale with nobody against it is still a sale, and
      // an inner join would quietly drop every historical row from the
      // ledger.
      .leftJoin(salesPeople, eq(salesPeople.id, sales.soldById))
      /*
       * Left, not inner, and for the same reason the salesperson is: a
       * sale with nobody filed against it is still a sale, and an inner
       * join would drop every unlinked row out of the ledger.
       */
      .leftJoin(customers, eq(customers.id, sales.customerId))
      .where(where)
      .orderBy(order(query))
      .limit(perPage)
      .offset((page - 1) * perPage),
    db.select({ value: count() })
      .from(sales)
      .innerJoin(watches, eq(watches.id, sales.watchId))
      // The same joins as the page query above: the search clause can name a
      // salesperson, and a count whose FROM list is narrower than the WHERE
      // it is given is a query that does not run at all.
      .leftJoin(salesPeople, eq(salesPeople.id, sales.soldById))
      /*
       * Left, not inner, and for the same reason the salesperson is: a
       * sale with nobody filed against it is still a sale, and an inner
       * join would drop every unlinked row out of the ledger.
       */
      .leftJoin(customers, eq(customers.id, sales.customerId))
      .where(where),
  ])

  const total = Number(totals[0]?.value ?? 0)
  const lines = await invoiceLineCounts(rows.map((row) => row.invoiceNo))
  return {
    items: rows.map((row): SaleListItem => ({
      ...row,
      invoiceLines: lines.get(normaliseInvoiceNo(row.invoiceNo)) ?? 1,
      channel: row.channel as SaleChannel,
      saleCurrency: row.saleCurrency as CurrencyCode,
      paymentStatus: row.paymentStatus as PaymentStatus,
      deliveryStatus: row.deliveryStatus as DeliveryStatus,
      purchaseCurrency: row.purchaseCurrency as CurrencyCode,
      vsEstimateGbp: row.estSaleGbp !== null ? row.amountGbp - row.estSaleGbp : null,
    })),
    total, page, perPage,
    pages: Math.max(1, Math.ceil(total / perPage)),
  }
}

export interface SalesSummary {
  count: number
  /** GBP minor units — the display layer converts to the viewer's currency. */
  revenueGbp: number
  profitGbp: number
  avgMarginBps: number
  bestMarginBps: number | null
  worstMarginBps: number | null
}

export async function summariseSales(query: SaleQuery): Promise<SalesSummary> {
  const rows = await db
    .select({
      count: count(),
      revenue: sql<number>`coalesce(sum(${sales.saleAmountGbp}), 0)`,
      profit: sql<number>`coalesce(sum(${sales.profitGbp}), 0)`,
      // Weighted by cost rather than a mean of percentages, which would
      // over-weight small watches.
      cost: sql<number>`coalesce(sum(${watches.purchasePriceGbp}), 0)`,
      best: sql<number | null>`max(${sales.marginBps})`,
      worst: sql<number | null>`min(${sales.marginBps})`,
    })
    .from(sales)
    .innerJoin(watches, eq(watches.id, sales.watchId))
    .leftJoin(salesPeople, eq(salesPeople.id, sales.soldById))
    .leftJoin(customers, eq(customers.id, sales.customerId))
    .where(filters(query))

  const row = rows[0]
  const cost = Number(row?.cost ?? 0)
  const profit = Number(row?.profit ?? 0)
  return {
    count: Number(row?.count ?? 0),
    revenueGbp: Number(row?.revenue ?? 0),
    profitGbp: profit,
    avgMarginBps: cost > 0 ? Math.round((profit / cost) * 10_000) : 0,
    bestMarginBps: row?.best !== null && row?.best !== undefined ? Number(row.best) : null,
    worstMarginBps: row?.worst !== null && row?.worst !== undefined ? Number(row.worst) : null,
  }
}

/** Monthly revenue and profit series for the reports chart. */
export async function salesByMonth(months = 12) {
  const since = new Date()
  since.setMonth(since.getMonth() - months)
  return db
    .select({
      month: sql<string>`to_char(${sales.saleDate}, 'YYYY-MM')`,
      count: count(),
      revenue: sql<number>`coalesce(sum(${sales.saleAmountGbp}), 0)`,
      profit: sql<number>`coalesce(sum(${sales.profitGbp}), 0)`,
    })
    .from(sales)
    .where(and(liveSale(), gte(sales.saleDate, since)))
    .groupBy(sql`to_char(${sales.saleDate}, 'YYYY-MM')`)
    .orderBy(asc(sql`to_char(${sales.saleDate}, 'YYYY-MM')`))
}

/** Purchase volume and realised margin grouped by supplier. */
export async function supplierPerformance() {
  return db
    .select({
      supplierId: suppliers.id,
      supplierName: suppliers.name,
      watchCount: count(watches.id),
      totalCostGbp: sql<number>`coalesce(sum(${watches.purchasePriceGbp}), 0)`,
      soldCount: sql<number>`coalesce(sum(case when ${watches.status} = 'SOLD' then 1 else 0 end), 0)`,
      realisedProfitGbp: sql<number>`coalesce(sum(coalesce(${sales.profitGbp}, 0)), 0)`,
    })
    .from(suppliers)
    .leftJoin(watches, and(eq(watches.supplierId, suppliers.id), isNull(watches.deletedAt)))
    .leftJoin(sales, and(eq(sales.watchId, watches.id), liveSale()))
    .where(isNull(suppliers.deletedAt))
    .groupBy(suppliers.id)
    // A performance report is about suppliers you have actually bought from.
    // Listing every name on file put nine rows of zeroes above the two that
    // matter.
    .having(sql`count(${watches.id}) > 0`)
    .orderBy(desc(sql`coalesce(sum(${watches.purchasePriceGbp}), 0)`))
}

/**
 * What each person sold, for the month-end conversation.
 *
 * Counts live sales only — a voided invoice is not a sale anybody should be
 * credited with — and includes the sales nobody is recorded against as a row
 * of their own, because a report that quietly drops them makes the totals
 * disagree with the ledger and nobody can see why.
 */
export async function salesByPerson(from?: Date, to?: Date, onlyPersonId?: string) {
  const window: (SQL | undefined)[] = [liveSale()]
  if (from) window.push(gte(sales.saleDate, from))
  if (to) window.push(lte(sales.saleDate, to))
  // Scoped at the query, not filtered after it. A salesperson's own figures
  // are the only rows that leave the database for them, so there is nothing
  // in the payload for a filter to fail to remove.
  if (onlyPersonId) window.push(eq(sales.soldById, onlyPersonId))

  return db
    .select({
      personId: sales.soldById,
      // Coalesced here rather than in the component, so the sort below puts
      // the unattributed row where its figures belong rather than at the end.
      personName: sql<string>`coalesce(${salesPeople.name}, 'Not recorded')`,
      soldCount: count(sales.id),
      revenueGbp: sql<number>`coalesce(sum(${sales.saleAmountGbp}), 0)`,
      profitGbp: sql<number>`coalesce(sum(${sales.profitGbp}), 0)`,
      // Weighted by cost rather than a mean of percentages, which would
      // over-weight the cheap watches — the same way the ledger's own
      // summary does it, so the two agree.
      costGbp: sql<number>`coalesce(sum(${watches.purchasePriceGbp}), 0)`,
      /**
       * The day each person last closed something.
       *
       * On a leaderboard this is the difference between "second place" and
       * "second place, and nothing since August" — the one column that says
       * whether a rank is current or a residue of a good quarter.
       */
      lastSaleAt: sql<Date | null>`max(${sales.saleDate})`,
    })
    .from(sales)
    .innerJoin(watches, eq(watches.id, sales.watchId))
    .leftJoin(salesPeople, eq(salesPeople.id, sales.soldById))
    .where(and(...window.filter(Boolean) as SQL[]))
    .groupBy(sales.soldById, salesPeople.name)
    .orderBy(desc(sql`coalesce(sum(${sales.profitGbp}), 0)`))
}

/**
 * What each salesperson earned in one month.
 *
 * The rule, in one place so it cannot be half-implemented somewhere else: a
 * retainer every month, and a share of the profit on their own sales above
 * it. Monthly and fresh — a quiet month earns no commission and owes nothing
 * forward — and cleared by the profit on the sales with their name on rather
 * than by the business doing well.
 *
 * Paid and unpaid are counted separately and both are returned. Which one a
 * commission is owed on is a decision about money that belongs to whoever
 * signs the cheque, not to this function: showing only the paid figure would
 * hide what is coming, and showing only the total would pay somebody for an
 * invoice the customer has not settled.
 *
 * Everybody active is returned, including the people who sold nothing. A
 * commission run that lists only the earners is a commission run that
 * silently drops the person on a retainer and no sales — who is precisely
 * the one somebody needs to see.
 */
export async function commissionForMonth(from: Date, to: Date) {
  const earned = db
    .select({
      personId: sales.soldById,
      paidProfit: sql<number>`coalesce(sum(${sales.profitGbp}) filter (where ${sales.paymentStatus} = 'PAID'), 0)`.as('paid_profit'),
      paidCount: sql<number>`count(*) filter (where ${sales.paymentStatus} = 'PAID')`.as('paid_count'),
      pendingProfit: sql<number>`coalesce(sum(${sales.profitGbp}) filter (where ${sales.paymentStatus} <> 'PAID'), 0)`.as('pending_profit'),
      pendingCount: sql<number>`count(*) filter (where ${sales.paymentStatus} <> 'PAID')`.as('pending_count'),
    })
    .from(sales)
    .where(and(liveSale(), gte(sales.saleDate, from), lte(sales.saleDate, to)))
    .groupBy(sales.soldById)
    .as('earned')

  return db
    .select({
      personId: salesPeople.id,
      name: salesPeople.name,
      retainer: salesPeople.retainer,
      commissionBps: salesPeople.commissionBps,
      paidProfit: sql<number>`coalesce(${earned.paidProfit}, 0)`,
      paidCount: sql<number>`coalesce(${earned.paidCount}, 0)`,
      pendingProfit: sql<number>`coalesce(${earned.pendingProfit}, 0)`,
      pendingCount: sql<number>`coalesce(${earned.pendingCount}, 0)`,
    })
    .from(salesPeople)
    .leftJoin(earned, eq(earned.personId, salesPeople.id))
    .where(and(eq(salesPeople.isActive, true), isNull(salesPeople.deletedAt)))
    .orderBy(asc(salesPeople.sortOrder), asc(salesPeople.name))
}

/**
 * The month's sales with nobody's name on them.
 *
 * Commission is worked out per salesperson, so a sale with no salesperson
 * attached earns none — and the month's wage bill comes out lower than it
 * really is while the profit comes out higher. Nothing on the report said
 * so, which makes it the kind of error that reads as good news.
 *
 * Counted separately rather than folded into the commission figure, because
 * guessing who sold it would be worse: the fix is to put a name on the sale,
 * and the report's job is to say that one is missing.
 */
export async function unattributedForMonth(from: Date, to: Date) {
  const rows = await db
    .select({
      count: sql<number>`count(*)`,
      profit: sql<number>`coalesce(sum(${sales.profitGbp}), 0)`,
    })
    .from(sales)
    .where(and(
      liveSale(), isNull(sales.soldById),
      gte(sales.saleDate, from), lte(sales.saleDate, to),
    ))

  return {
    count: Number(rows[0]?.count ?? 0),
    profit: Number(rows[0]?.profit ?? 0),
  }
}

/**
 * One month's trading, for the top of the profit and loss.
 *
 * Accrual: a sale counts in the month it was invoiced, whether or not the
 * customer has paid, which is how a P&L reads and how the accounts will
 * read. What has actually come in is returned alongside rather than instead,
 * because the gap between the two is the thing a dealer wants to see — a
 * strong month on paper with nothing banked is a different month.
 *
 * Cost of stock is derived from revenue less profit rather than summed from
 * the watch, so the three lines of the statement are guaranteed to add up.
 * Joining the watch and summing its cost separately would let a corrected
 * sale leave gross profit disagreeing with its own arithmetic.
 */
export async function tradingForMonth(from: Date, to: Date) {
  const rows = await db
    .select({
      invoiced: sql<number>`coalesce(sum(${sales.saleAmountGbp}), 0)`,
      profit: sql<number>`coalesce(sum(${sales.profitGbp}), 0)`,
      count: sql<number>`count(*)`,
      received: sql<number>`coalesce(sum(${sales.saleAmountGbp}) filter (where ${sales.paymentStatus} = 'PAID'), 0)`,
      unpaid: sql<number>`coalesce(sum(${sales.saleAmountGbp}) filter (where ${sales.paymentStatus} <> 'PAID'), 0)`,
    })
    .from(sales)
    .where(and(liveSale(), gte(sales.saleDate, from), lte(sales.saleDate, to)))

  const row = rows[0]
  const invoiced = Number(row?.invoiced ?? 0)
  const grossProfit = Number(row?.profit ?? 0)
  return {
    invoiced,
    grossProfit,
    costOfStock: invoiced - grossProfit,
    count: Number(row?.count ?? 0),
    received: Number(row?.received ?? 0),
    unpaid: Number(row?.unpaid ?? 0),
  }
}

/**
 * The commission one month's figures come to.
 *
 * The retainer is an advance against commission, not a slice taken off the
 * profit first. A quarter of everything the person's own sales made is what
 * they earn; the retainer has already been paid out of it, so only the part
 * above the retainer is money they see on top.
 *
 * On AED 7,500 of profit against a AED 4,085 retainer: the quarter is
 * AED 1,875, which is 46% of the way to the retainer, so nothing further is
 * due. Taking the retainer off the profit first and then a quarter of the
 * remainder would have paid AED 854 — a real payment, for a month that had
 * not covered the advance.
 *
 * Pure arithmetic, kept out of the component so the one calculation
 * anybody is paid against can be tested without a browser. Rounded half-up
 * at the last step only: rounding the profit first and the share second
 * loses a fils per person per month, which is nothing until somebody
 * reconciles it against the bank and cannot find it.
 */
/**
 * What one person earned in commission, month by month.
 *
 * Commission is a monthly rule — a share of the profit, less a retainer
 * already drawn, and a quiet month earns nothing rather than owing it
 * forward. So a figure covering more than one month cannot be taken of the
 * lump sum: 25% of a quarter's profit, less one retainer, pays somebody for
 * two months they never cleared.
 *
 * Grouped in SQL by the month of the sale and reduced month by month in
 * `commissionOverMonths`, so "this month", "last 3 months" and "this year"
 * are all the same arithmetic applied the right number of times.
 *
 * Paid and pending stay apart for the same reason the commission run keeps
 * them apart: one is money earned, the other is money earned if the
 * customer settles, and they should never be read as the same number.
 */
export async function commissionMonthsFor(personId: string, from?: Date, to?: Date) {
  const window = [liveSale(), eq(sales.soldById, personId)]
  if (from) window.push(gte(sales.saleDate, from))
  if (to) window.push(lte(sales.saleDate, to))

  const rows = await db
    .select({
      month: sql<string>`to_char(${sales.saleDate}, 'YYYY-MM')`.as('month'),
      paidProfit: sql<number>`coalesce(sum(${sales.profitGbp}) filter (where ${sales.paymentStatus} = 'PAID'), 0)`,
      pendingProfit: sql<number>`coalesce(sum(${sales.profitGbp}) filter (where ${sales.paymentStatus} <> 'PAID'), 0)`,
    })
    .from(sales)
    .where(and(...window))
    .groupBy(sql`1`)
    .orderBy(sql`1`)

  return rows.map((row) => ({
    month: row.month,
    paidProfit: Number(row.paidProfit),
    pendingProfit: Number(row.pendingProfit),
  }))
}

/**
 * The months added up, with the rule applied once per month.
 *
 * `clearedMonths` is how many of them got past the retainer, which is the
 * thing a salesperson on a retainer actually wants to know and the thing a
 * single total hides.
 */
export function commissionOverMonths(
  months: ReadonlyArray<{ month: string; paidProfit: number; pendingProfit: number }>,
  retainerBase: number,
  bps: number,
): {
  paidCommission: number
  projectedCommission: number
  /** The share before the retainer is taken off — what is covering it. */
  projectedEarned: number
  clearedMonths: number
  months: number
} {
  let paidCommission = 0
  let projectedCommission = 0
  let projectedEarned = 0
  let clearedMonths = 0
  for (const month of months) {
    paidCommission += commissionOn(month.paidProfit, retainerBase, bps).commission
    const all = commissionOn(month.paidProfit + month.pendingProfit, retainerBase, bps)
    projectedCommission += all.commission
    projectedEarned += all.earned
    if (all.commission > 0) clearedMonths += 1
  }
  return { paidCommission, projectedCommission, projectedEarned, clearedMonths, months: months.length }
}

export function commissionOn(
  profitBase: number, retainerBase: number, bps: number,
): { earned: number; commission: number } {
  // A month that lost money earns nothing. It does not earn a negative that
  // would quietly claw back the retainer.
  const earned = Math.round((Math.max(0, profitBase) * bps) / 10_000)
  return { earned, commission: Math.max(0, earned - retainerBase) }
}

export { locations }
