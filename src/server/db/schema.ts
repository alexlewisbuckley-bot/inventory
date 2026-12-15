import { sql } from 'drizzle-orm'
import {
  boolean, customType, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import type { XeroSnapshot } from '@/lib/xero-snapshot'
import {
  ACTIVITY_DIRECTIONS, ACTIVITY_TYPES, AUDIT_ACTIONS, BOX_PAPERS, CONDITIONS, CONTACT_CHANNELS,
  CURRENCIES, CUSTOMER_STATUSES, CUSTOMER_TIERS, CUSTOMER_TYPES, DEAL_STAGES, DELIVERY_STATUSES, DENSITIES,
  CAMPAIGN_KINDS, CAMPAIGN_STATUSES, PROGRAMME_KINDS, PROGRAMME_STATUSES,
  ENTITY_TYPES, ID_CHECK_STATUSES, ID_DOCUMENT_KINDS, PARTNER_ORDER_STATUSES,
  TRADE_ENQUIRY_KINDS, TRADE_ENQUIRY_STATUSES,
  ENQUIRY_DELIVERY, IMAGE_KINDS, IMAGE_ORIGINS, LEAD_SOURCES, LOCATION_TYPES, NOTIFICATION_TYPES,
  OFFER_STATUSES, OWNER_TYPES, type OverheadCadence, type OverheadCategory,
  EXTRACTION_METHODS, PAYMENT_STATUSES, PAYMENT_TERMS, PRIORITIES, PRODUCT_TYPES,
  REQUEST_ENQUIRY_STATUSES, REQUEST_STATUSES,
  BUYBACK_CHARGE_KINDS, BUYBACK_STATUSES,
  REGISTER_CHECK_STATUSES, ROLES, SALE_CHANNELS, SAVED_VIEW_OBJECTS,
  STOCK_CHECK_LINE_STATUSES, STOCK_CHECK_STATUSES, TASK_KINDS, TASK_STATUSES, THEMES,
  PAYMENT_METHODS, SELLER_KINDS, VAT_CHECK_STATUSES, VAT_SCHEMES, WATCH_STATUSES,
  PRIZE_KINDS, PRIZE_RULES,
  WALLET_CHAINS, TRANSFER_DIRECTIONS, LINK_BASES,
} from '@/lib/enums'

/**
 * Schema conventions
 *  - Primary keys are application-generated sortable string ids (see `newId`).
 *  - Money is INTEGER minor units (pence / cents). Never floats. The int4 range
 *    tops out around £21m per row, comfortably above any single watch.
 *  - Enum-like columns are `text` with a TypeScript union, declared once in
 *    src/lib/enums.ts, rather than native pg enums — adding a value is then a
 *    code change with no migration and no lock.
 *  - Destroyable entities carry `deletedAt`; repositories filter it out.
 */

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
const deletedAt = () => timestamp('deleted_at', { withTimezone: true })

/** Postgres BYTEA mapped to a Node Buffer. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
})

// ---------------------------------------------------------------------------
// Identity & access
// ---------------------------------------------------------------------------

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role', { enum: ROLES }).notNull().default('STAFF'),
    jobTitle: text('job_title'),
    phone: text('phone'),
    initials: text('initials').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    /** Bumped on password change so every previously issued session dies. */
    tokenVersion: integer('token_version').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    emailIdx: uniqueIndex('users_email_idx').on(t.email),
    roleIdx: index('users_role_idx').on(t.role),
    activeIdx: index('users_active_idx').on(t.isActive),
  }),
)

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** SHA-256 of the token; the raw value only ever exists in the cookie. */
    tokenHash: text('token_hash').notNull(),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    tokenIdx: uniqueIndex('sessions_token_idx').on(t.tokenHash),
    userIdx: index('sessions_user_idx').on(t.userId),
    expiryIdx: index('sessions_expiry_idx').on(t.expiresAt),
  }),
)

/**
 * A list somebody set up and wants back tomorrow.
 *
 * The query string is the whole payload — it already carries filters, sort,
 * search and column choices, and it is already the representation that can be
 * pasted into a message. Storing a structured copy alongside it would be
 * storing the same thing twice and inviting the two to disagree.
 */
export const savedViews = pgTable(
  'saved_views',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    object: text('object', { enum: SAVED_VIEW_OBJECTS }).notNull(),
    name: text('name').notNull(),
    query: text('query').notNull(),
    shared: boolean('shared').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    lookupIdx: index('saved_views_lookup_idx').on(t.object, t.userId).where(sql`deleted_at IS NULL`),
  }),
)

export const userPreferences = pgTable('user_preferences', {
  userId: text('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  // Light, not the phone's own setting: see 0078. Dark is a choice here,
  // not something an operating system makes on somebody's behalf.
  theme: text('theme', { enum: THEMES }).notNull().default('LIGHT'),
  density: text('density', { enum: DENSITIES }).notNull().default('COMFORTABLE'),
  /**
   * What this person reads figures in, not what they are stored in — see
   * BASE_CURRENCY. Converted at render time, so changing it rewrites nothing.
   */
  displayCurrency: text('display_currency', { enum: CURRENCIES }).notNull().default('AED'),
  defaultLocationId: text('default_location_id').references(() => locations.id, { onDelete: 'set null' }),
  emailNotifications: boolean('email_notifications').notNull().default(true),
  inAppNotifications: boolean('in_app_notifications').notNull().default(true),
  updatedAt: updatedAt(),
})

// ---------------------------------------------------------------------------
// Reference data
// ---------------------------------------------------------------------------

export const locations = pgTable(
  'locations',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    type: text('type', { enum: LOCATION_TYPES }).notNull().default('STORE'),
    addressLine: text('address_line'),
    city: text('city'),
    country: text('country'),
    notes: text('notes'),
    isActive: boolean('is_active').notNull().default(true),
    /**
     * Whether the website may sell what is sitting here.
     *
     * Stock in transit is the case that prompted it: the storefront promises
     * every live piece is available to view today, and a watch in a
     * courier's bag is not. Off here, its product stays in the shop's admin
     * as a draft and publishes itself the moment the watch lands somewhere
     * that does sell — nothing to remember, nothing to tidy up afterwards.
     *
     * True by default, because that is what every location did before this
     * column existed.
     */
    publishToStorefront: boolean('publish_to_storefront').notNull().default(true),
    /**
     * Whether a trade partner may be shown stock sitting here.
     *
     * A second switch rather than a reuse of the one above, because they are
     * two different questions. Hong Kong is the proof: that stock is real
     * stock the website may well sell, and what it is not is stock we want
     * on a list handed round the trade. One switch would have taken it off
     * the website as the price of taking it off the dealer list.
     *
     * Transit is where the two agree, and for the same reason: a watch in a
     * courier's bag cannot be offered to anybody today.
     *
     * True by default, as the storefront switch is, so a place nobody has an
     * opinion about stays on the list.
     */
    showInTradeCatalogue: boolean('show_in_trade_catalogue').notNull().default(true),
    /**
     * Whether stock standing here is stock you can put your hands on.
     *
     * The stock list opens on everything that is, which is everything except
     * the two kinds that are not: in a courier's bag, or in another country.
     *
     * A switch rather than a guess. Transit can be read off the type above,
     * but overseas cannot — Hong Kong is a store like any other, and whether
     * its stock counts as to hand is a decision about how this business
     * works, not a fact to infer from a country column that is blank on most
     * rows.
     *
     * True by default, so a place nobody has an opinion about is counted. The
     * migration turns it off for transit, because nobody should have to say
     * that a watch in a van is not to hand.
     */
    isOnHand: boolean('is_on_hand').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    slugIdx: uniqueIndex('locations_slug_idx').on(t.slug),
    activeIdx: index('locations_active_idx').on(t.isActive),
  }),
)

/**
 * A reseller, and the shop window they are given.
 *
 * They sell our stock to their own customers, so they need a live view of what
 * is available and what it is priced at — and nothing else about the business.
 * The branding is theirs so the page reads as their shop rather than ours.
 *
 * `publicToken` is the credential for that page. It is long, random and stored
 * apart from the id so it can be rotated without breaking anything that refers
 * to the reseller; rotating it revokes every link already handed out.
 */
/**
 * A corporate partner: a company that buys at an agreed rate and runs reward
 * campaigns for its staff.
 *
 * Its own table rather than a flag on resellers. A reseller is a shop selling
 * on our behalf to the public and carries a shop window, a trade room, a
 * custom domain and a passphrase; a partner is a buyer and carries a rate and
 * terms. The overlap is a name, a logo and somebody to ring.
 */
export const partners = pgTable(
  'partners',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    /** What they call themselves, where it differs from our filing name. */
    displayName: text('display_name'),

    contactName: text('contact_name'),
    contactEmail: text('contact_email'),
    contactPhone: text('contact_phone'),
    website: text('website'),

    /**
     * The rate, in basis points off the asking price. 8% is 800.
     *
     * Never a stored price: the figure a partner is quoted is worked out from
     * the watch's current asking price at the moment it is read, so repricing
     * stock moves every partner's price with it.
     */
    discountBps: integer('discount_bps').notNull().default(0),

    /** What their people are quoted in. Our books stay in the base. */
    displayCurrency: text('display_currency', { enum: CURRENCIES }).notNull().default('AED'),

    brandColor: text('brand_color').notNull().default('#04173A'),
    accentColor: text('accent_color').notNull().default('#0F766E'),

    /**
     * Their mark, beside their colours.
     *
     * Bytes rather than a URL to their site: a logo hotlinked from somebody
     * else's server is a broken image on our page the day they redesign, on a
     * page their own staff are looking at.
     */
    logoMime: text('logo_mime'),
    logoData: bytea('logo_data'),
    logoByteSize: integer('logo_byte_size'),
    /** Where the branding came from, so a stale portal is noticeable. */
    brandSourceUrl: text('brand_source_url'),
    brandTakenAt: timestamp('brand_taken_at', { withTimezone: true }),

    notes: text('notes'),

    /**
     * The portal door: a long token in the link and a shared passphrase over
     * it. Null until somebody opens one, so a token existing is itself the
     * record that this company was given access — rather than every partner
     * quietly having a door nobody decided to give them.
     */
    portalToken: text('portal_token'),
    /** Scrypt-hashed exactly as a staff password is, and never read back. */
    portalPasswordHash: text('portal_password_hash'),
    /** Changing the passphrase turns out every browser already holding one. */
    portalPasswordSetAt: timestamp('portal_password_set_at', { withTimezone: true }),

    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
    createdById: text('created_by_id').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => ({
    slugIdx: uniqueIndex('partners_slug_idx').on(t.slug),
    activeIdx: index('partners_active_idx').on(t.isActive, t.sortOrder),
  }),
)

/**
 * What a partner asked to buy.
 *
 * An order holds a watch and records what was agreed for it. Not a sale: no
 * money moves in the portal, and the piece is ours until somebody here raises
 * an invoice the ordinary way.
 */
export const partnerOrders = pgTable(
  'partner_orders',
  {
    id: text('id').primaryKey(),
    partnerId: text('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
    watchId: text('watch_id').notNull().references(() => watches.id, { onDelete: 'cascade' }),

    /*
     * The three numbers as they stood when the order was placed.
     *
     * Not the stored partner price the rate deliberately avoids: that would be
     * a price kept alongside a live one, which goes stale and then quotes a
     * figure we no longer offer. This is history — what the asking price was,
     * what the rate was, and therefore what was agreed — at a moment that has
     * already happened, and repricing the watch afterwards must not move it.
     */
    askingAtOrder: integer('asking_at_order').notNull(),
    discountBpsAtOrder: integer('discount_bps_at_order').notNull(),
    priceAtOrder: integer('price_at_order').notNull(),

    /** A name and an email somebody typed, to ring the right person back. */
    placedByName: text('placed_by_name'),
    placedByEmail: text('placed_by_email'),
    note: text('note'),

    /** PLACED while held, RELEASED when let go, COMPLETED once invoiced. */
    status: text('status', { enum: PARTNER_ORDER_STATUSES }).notNull().default('PLACED'),

    /*
     * Which campaign this came from, where it came from one at all.
     *
     * Nullable: a partner buying for itself is still the ordinary case. On the
     * held-stock list this is the difference between "somebody at the company
     * wants this" and "this is Priya's ten-year award", which is not a
     * difference to make our side guess at on the phone.
     */
    campaignId: text('campaign_id'),
    recipientId: text('recipient_id'),
    /*
     * What the company's award covered, where one was spent against this.
     *
     * A budget campaign lets somebody put the award toward a dearer watch and
     * pay the difference, so an order can be part-paid by the employer and
     * part-paid by the person. Without this our side sees a hold at the full
     * price and no way to know who owes what, and the invoice goes to the
     * wrong party for the wrong amount.
     */
    budgetApplied: integer('budget_applied'),

    placedAt: timestamp('placed_at', { withTimezone: true }).notNull().defaultNow(),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    releasedById: text('released_by_id').references(() => users.id, { onDelete: 'set null' }),
    releaseReason: text('release_reason'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({
    /*
     * One live hold per watch, in the database rather than in a check.
     *
     * Two partners reserving the same piece seconds apart is a race no amount
     * of reading-then-writing in the application wins on its own, and the
     * losing half of it is a watch promised to two companies.
     */
    liveWatchIdx: uniqueIndex('partner_orders_live_watch_idx')
      .on(t.watchId).where(sql`status = 'PLACED'`),
    partnerIdx: index('partner_orders_partner_idx').on(t.partnerId, t.placedAt),
  }),
)


/**
 * A reward campaign a partner runs for its own people.
 *
 * A company decides to reward some of its staff with a watch, sets it up in
 * its portal, and sends each person a link. The person picks one, and we get a
 * hold and a phone call to make — the same machinery a partner's own order
 * uses, with a name attached to who chose it and why.
 */
export const partnerCampaigns = pgTable(
  'partner_campaigns',
  {
    id: text('id').primaryKey(),
    partnerId: text('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** What each recipient reads at the top of their page, in the company's words. */
    intro: text('intro'),
    kind: text('kind', { enum: CAMPAIGN_KINDS }).notNull().default('SHORTLIST'),
    /*
     * For a BUDGET campaign: what each recipient may spend, measured against
     * the partner's own price rather than the asking price. Their rate is the
     * arrangement, so measuring against the asking price would quietly hand
     * back the discount the company negotiated.
     */
    budgetBase: integer('budget_base'),
    status: text('status', { enum: CAMPAIGN_STATUSES }).notNull().default('DRAFT'),
    openedAt: timestamp('opened_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    partnerIdx: index('partner_campaigns_partner_idx').on(t.partnerId, t.createdAt),
  }),
)

/**
 * The watches a shortlist campaign offers.
 *
 * A row here is a nomination, not a reservation: the piece stays on sale to
 * everybody until somebody actually claims it. A campaign that held its whole
 * shortlist would take twenty watches off the market for a month to give away
 * three.
 */
export const partnerCampaignItems = pgTable(
  'partner_campaign_items',
  {
    id: text('id').primaryKey(),
    campaignId: text('campaign_id').notNull()
      .references(() => partnerCampaigns.id, { onDelete: 'cascade' }),
    watchId: text('watch_id').notNull().references(() => watches.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => ({
    uniqueIdx: uniqueIndex('partner_campaign_items_unique_idx').on(t.campaignId, t.watchId),
  }),
)

/** The people being rewarded, and the link each one is sent. */
export const partnerCampaignRecipients = pgTable(
  'partner_campaign_recipients',
  {
    id: text('id').primaryKey(),
    campaignId: text('campaign_id').notNull()
      .references(() => partnerCampaigns.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    email: text('email'),
    /*
     * One long random token per person, and no passphrase over it.
     *
     * The one place in this system where a door has a single lock. The
     * alternative is asking somebody's warehouse manager to remember a phrase
     * to collect a gift they did not ask for. The token is per person, so a
     * forwarded link is traceable to whoever forwarded it, and what it opens
     * is one campaign's watches and nothing else.
     */
    token: text('token').notNull(),
    claimedOrderId: text('claimed_order_id'),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    /** Their own words at the moment of choosing, for whoever rings them. */
    claimNote: text('claim_note'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    tokenIdx: uniqueIndex('partner_campaign_recipients_token_idx').on(t.token),
    campaignIdx: index('partner_campaign_recipients_campaign_idx').on(t.campaignId, t.createdAt),
  }),
)

/* ------------------------------------------------------------------ *
 * The incentive programme.
 *
 * Alex: "I would like it to be a place the company can add their agents to
 * the portal and assign a goal against them or a target that is tracked and
 * obtained against the prize of their choice / wishlist."
 *
 * A campaign and a programme look alike and are not. A campaign is one
 * moment — here are some watches, pick one, done. A programme is a year: a
 * figure to reach, a thing waiting at the end of it, and a number that moves
 * every month in between. The difference is the progress log, and everything
 * else follows from it.
 * ------------------------------------------------------------------ */

/**
 * A person at the partner company who is working toward something.
 *
 * Their own row rather than a campaign recipient, because an agent outlasts
 * any one campaign: they are on the 2026 ladder, then the 2027 one, and the
 * link they were sent in January still has to work in November.
/**
 * A leaderboard challenge a partner runs for its own people.
 *
 * Agents compete over a fixed run of weeks against a set of prizes; figures
 * are entered weekly. See migration 0070 for why this is not a campaign row.
 */
export const partnerLeaderboards = pgTable(
  'partner_leaderboards',
  {
    id: text('id').primaryKey(),
    partnerId: text('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    intro: text('intro'),
    metricLabel: text('metric_label').notNull().default('Commission earned'),
    startsOn: date('starts_on').notNull(),
    endsOn: date('ends_on').notNull(),
    shareToken: text('share_token').notNull(),
    isPublished: boolean('is_published').notNull().default(false),
    /** Set once its prizes are settled; figures and sharing wait for it. */
    launchedAt: timestamp('launched_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({
    shareIdx: uniqueIndex('partner_leaderboards_share_idx').on(t.shareToken),
    partnerIdx: index('partner_leaderboards_partner_idx').on(t.partnerId, t.startsOn),
  }),
)

/**
 * A partner's own team: its agents, kept once with their photos and drawn
 * on by every leaderboard. See migration 0072.
 */
export const partnerAgents = pgTable(
  'partner_agents',
  {
    id: text('id').primaryKey(),
    partnerId: text('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    subtitle: text('subtitle'),
    photoMime: text('photo_mime'),
    photoData: bytea('photo_data'),
    photoByteSize: integer('photo_byte_size'),
    sortOrder: integer('sort_order').notNull().default(0),
    email: text('email'),
    /*
     * One long random token, no passphrase over it, exactly as a campaign
     * recipient's. The same reasoning holds and holds longer: this is a
     * salesperson checking their own progress from a phone between
     * appointments, and a passphrase is how that becomes a thing they stop
     * doing.
     *
     * Nullable, because this table was a leaderboard's cast list before it
     * was a door: everybody already on it was typed in to appear on a board
     * and has never been sent anywhere. They are given one the first time
     * somebody puts them on a programme.
     */
    token: text('token'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    tokenIdx: uniqueIndex('partner_agents_token_idx').on(t.token).where(sql`token IS NOT NULL`),
    partnerIdx: index('partner_agents_partner_idx').on(t.partnerId, t.sortOrder),
  }),
)

/** A year's incentive at one company: the shape, the window and the words. */
export const partnerProgrammes = pgTable(
  'partner_programmes',
  {
    id: text('id').primaryKey(),
    partnerId: text('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Which of the two shapes this company chose to run. */
    kind: text('kind', { enum: PROGRAMME_KINDS }).notNull().default('LADDER'),
    /** What the agents read at the top of their page, in the company's words. */
    intro: text('intro'),
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    status: text('status', { enum: PROGRAMME_STATUSES }).notNull().default('DRAFT'),
    openedAt: timestamp('opened_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    partnerIdx: index('partner_programmes_partner_idx').on(t.partnerId, t.createdAt),
  }),
)

/**
 * One rung of the ladder: reach this much, and you may choose up to that.
 *
 * A SINGLE programme has exactly one of these and it is the whole scheme.
 * Keeping one table for both means the agent's page reads the same shape
 * either way, and a company that starts on one target and wants rungs next
 * year is adding rows rather than being migrated.
 *
 * Both figures are base minor units, because everything else in this system
 * that adds up is.
 */
export const partnerProgrammeTiers = pgTable(
  'partner_programme_tiers',
  {
    id: text('id').primaryKey(),
    programmeId: text('programme_id').notNull()
      .references(() => partnerProgrammes.id, { onDelete: 'cascade' }),
    /** What the company calls it — "Gold", "Two million", "The big one". */
    label: text('label').notNull(),
    /** What has to be earned to reach it. */
    thresholdBase: integer('threshold_base').notNull(),
    /** The most a watch chosen against this rung may be worth. */
    rewardCapBase: integer('reward_cap_base').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({
    programmeIdx: index('partner_programme_tiers_programme_idx').on(t.programmeId, t.thresholdBase),
  }),
)

/**
 * One agent on one programme: their figure, and what they are playing for.
 *
 * The target is here and not on the programme because a SINGLE programme
 * gives everybody a different number — the whole point of it is that Priya's
 * six million and Tom's three are both fair. On a LADDER it is null and the
 * rungs do the talking.
 */
export const partnerAgentGoals = pgTable(
  'partner_agent_goals',
  {
    id: text('id').primaryKey(),
    programmeId: text('programme_id').notNull()
      .references(() => partnerProgrammes.id, { onDelete: 'cascade' }),
    agentId: text('agent_id').notNull()
      .references(() => partnerAgents.id, { onDelete: 'cascade' }),
    /** Their own figure on a SINGLE programme; null on a ladder. */
    targetBase: integer('target_base'),
    /**
     * The watch they are working toward.
     *
     * A nomination and not a reservation, by the same rule the campaign
     * shortlist follows: a piece somebody is aiming at in March must stay on
     * sale, or a year of agents would take the case off the market.
     */
    pickedWatchId: text('picked_watch_id').references(() => watches.id, { onDelete: 'set null' }),
    /** What they want, in their words, for when we do not have it. */
    pickedNote: text('picked_note'),
    pickedAt: timestamp('picked_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    uniqueIdx: uniqueIndex('partner_agent_goals_unique_idx').on(t.programmeId, t.agentId),
    agentIdx: index('partner_agent_goals_agent_idx').on(t.agentId),
  }),
)

/**
 * Where an agent had got to, as at a date.
 *
 * A log and not a column, because Alex chose the company keeping it current:
 * "The partner company updates it ... Each update is dated and logged." A
 * single number that somebody overwrites every month answers "where are they
 * now" and nothing else — not whether it has moved since August, not who
 * said so, and not whether a figure that fell was a correction or a bad
 * quarter. The current figure is the newest row.
 */
/**
 * The start-of-year survey: what an agent says they will do.
 *
 * Alex asked for "a survey feature for agents to set their targets at the
 * start of the year and have a plan against obtaining it". The figure here is
 * theirs, not the company's — the company's target stays on the goal, and
 * this one only replaces it if somebody at the company accepts it. Otherwise
 * the person being measured would be setting the measure.
 */
export const partnerAgentPlans = pgTable(
  'partner_agent_plans',
  {
    id: text('id').primaryKey(),
    goalId: text('goal_id').notNull()
      .references(() => partnerAgentGoals.id, { onDelete: 'cascade' }),
    /** What they are aiming at, in base minor units. */
    proposedTargetBase: integer('proposed_target_base'),
    /** How many deals they think it takes, which is what makes the figure checkable. */
    dealsTarget: integer('deals_target'),
    /** How they intend to get there, in their own words. */
    approach: text('approach'),
    /** And what they need from the company to do it. */
    support: text('support'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    /** Set when the company takes their figure as the target. */
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({
    goalIdx: uniqueIndex('partner_agent_plans_goal_idx').on(t.goalId),
  }),
)

export const partnerAgentProgress = pgTable(
  'partner_agent_progress',
  {
    id: text('id').primaryKey(),
    goalId: text('goal_id').notNull()
      .references(() => partnerAgentGoals.id, { onDelete: 'cascade' }),
    /** The date the figure is true as at, which is not the date it was typed. */
    asOf: date('as_of').notNull(),
    amountBase: integer('amount_base').notNull(),
    note: text('note'),
    /** Who said so: the portal is the partner's own admin, signed in. */
    recordedVia: text('recorded_via').notNull().default('PORTAL'),
    recordedByName: text('recorded_by_name'),
    createdAt: createdAt(),
  },
  (t) => ({
    goalIdx: index('partner_agent_progress_goal_idx').on(t.goalId, t.asOf),
  }),
)

export const partnerLeaderboardAgents = pgTable(
  'partner_leaderboard_agents',
  {
    id: text('id').primaryKey(),
    leaderboardId: text('leaderboard_id').notNull()
      .references(() => partnerLeaderboards.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    subtitle: text('subtitle'),
    photoMime: text('photo_mime'),
    photoData: bytea('photo_data'),
    photoByteSize: integer('photo_byte_size'),
    /** The team member this was taken from, where it was. */
    partnerAgentId: text('partner_agent_id').references(() => partnerAgents.id, { onDelete: 'set null' }),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => ({
    boardIdx: index('partner_leaderboard_agents_board_idx').on(t.leaderboardId, t.sortOrder),
  }),
)

export const partnerLeaderboardPrizes = pgTable(
  'partner_leaderboard_prizes',
  {
    id: text('id').primaryKey(),
    leaderboardId: text('leaderboard_id').notNull()
      .references(() => partnerLeaderboards.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind', { enum: PRIZE_KINDS }).notNull().default('WATCH'),
    valueBase: integer('value_base'),
    rule: text('rule', { enum: PRIZE_RULES }).notNull().default('RANK'),
    rank: integer('rank'),
    targetBase: integer('target_base'),
    watchId: text('watch_id').references(() => watches.id, { onDelete: 'set null' }),
    /** The partner order holding the watch, for a prize chosen from stock. */
    orderId: text('order_id').references(() => partnerOrders.id, { onDelete: 'set null' }),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => ({
    boardIdx: index('partner_leaderboard_prizes_board_idx').on(t.leaderboardId, t.sortOrder),
  }),
)

export const partnerLeaderboardEntries = pgTable(
  'partner_leaderboard_entries',
  {
    id: text('id').primaryKey(),
    leaderboardId: text('leaderboard_id').notNull()
      .references(() => partnerLeaderboards.id, { onDelete: 'cascade' }),
    agentId: text('agent_id').notNull()
      .references(() => partnerLeaderboardAgents.id, { onDelete: 'cascade' }),
    weekStart: date('week_start').notNull(),
    commissionBase: integer('commission_base').notNull().default(0),
    deals: integer('deals').notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => ({
    weekIdx: uniqueIndex('partner_leaderboard_entries_week_idx').on(t.agentId, t.weekStart),
    boardIdx: index('partner_leaderboard_entries_board_idx').on(t.leaderboardId, t.weekStart),
  }),
)

export const resellers = pgTable(
  'resellers',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    /** What their customers see, where it differs from the name we file them under. */
    displayName: text('display_name'),
    headline: text('headline'),
    intro: text('intro'),

    contactName: text('contact_name'),
    contactEmail: text('contact_email'),
    contactPhone: text('contact_phone'),
    website: text('website'),

    brandColor: text('brand_color').notNull().default('#04173A'),
    accentColor: text('accent_color').notNull().default('#0F766E'),
    logoMime: text('logo_mime'),
    logoData: bytea('logo_data'),
    logoByteSize: integer('logo_byte_size'),

    /** Their own site's top-level links, as a JSON array of {label, href}. */
    navLinks: text('nav_links'),
    publicToken: text('public_token').notNull(),

    /**
     * The trade room: the same stock, photographed as it really is, no prices.
     *
     * Null until somebody opens one, so that a token existing is itself the
     * record that this reseller was given trade access — rather than every
     * reseller quietly having a door that nobody decided to give them.
     */
    tradeToken: text('trade_token'),
    /** A shared passphrase, scrypt-hashed exactly as a staff password is. */
    tradePasswordHash: text('trade_password_hash'),
    /** Changing the passphrase turns out every browser already holding one. */
    tradePasswordSetAt: timestamp('trade_password_set_at', { withTimezone: true }),

    /**
     * A hostname of the reseller's own, pointed at this deployment.
     *
     * Where it is set, the host is what the shop is found by and the token
     * never appears in front of a customer. It also makes the shop public —
     * a hostname cannot be a secret — which is the whole of the trade.
     */
    customDomain: text('custom_domain'),
    /** When a request on that hostname first arrived: proof the DNS is right. */
    customDomainSeenAt: timestamp('custom_domain_seen_at', { withTimezone: true }),

    isActive: boolean('is_active').notNull().default(true),
    /** Our retail price, converted into what their customers are quoted in. */
    displayCurrency: text('display_currency', { enum: CURRENCIES }).notNull().default('AED'),

    notes: text('notes'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
    createdById: text('created_by_id').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => ({
    slugIdx: uniqueIndex('resellers_slug_idx').on(t.slug),
    tokenIdx: uniqueIndex('resellers_token_idx').on(t.publicToken),
    activeIdx: index('resellers_active_idx').on(t.isActive),
  }),
)

/**
 * Who owns a watch, as distinct from where it sits.
 *
 * Stock on the same shelf can belong to different entities — the trading
 * company, a sister company, or a private individual whose piece is being held
 * or sold on their behalf. Location answers "where is it"; this answers "whose
 * is it", and the two move independently: a watch can be moved between vaults
 * without changing hands, and can change hands without moving at all.
 */
export const owners = pgTable(
  'owners',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    type: text('type', { enum: OWNER_TYPES }).notNull().default('BUSINESS'),
    /** The registered entity where it differs from the name in use. */
    legalName: text('legal_name'),
    registrationNo: text('registration_no'),
    contactName: text('contact_name'),
    contactEmail: text('contact_email'),
    contactPhone: text('contact_phone'),
    notes: text('notes'),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    slugIdx: uniqueIndex('owners_slug_idx').on(t.slug),
    activeIdx: index('owners_active_idx').on(t.isActive),
  }),
)

/**
 * Somebody asking a reseller about a piece.
 *
 * Recorded before it is sent. Email needs a provider, a key and a network, and
 * none of those being present is a reason to lose a customer's enquiry — so
 * the row is written first and the send attempted after, with its outcome kept
 * here so an undelivered enquiry is visible rather than silent.
 */
export const resellerEnquiries = pgTable(
  'reseller_enquiries',
  {
    id: text('id').primaryKey(),
    resellerId: text('reseller_id').notNull()
      .references(() => resellers.id, { onDelete: 'cascade' }),
    watchId: text('watch_id').references(() => watches.id, { onDelete: 'set null' }),
    /** What the piece was called at the time, so this still reads if it goes. */
    subject: text('subject').notNull(),

    name: text('name').notNull(),
    email: text('email').notNull(),
    phone: text('phone'),
    message: text('message'),

    delivery: text('delivery', { enum: ENQUIRY_DELIVERY }).notNull().default('PENDING'),
    deliveryNote: text('delivery_note'),
    handledAt: timestamp('handled_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => ({
    resellerIdx: index('reseller_enquiries_reseller_idx').on(t.resellerId, t.createdAt),
    deliveryIdx: index('reseller_enquiries_delivery_idx').on(t.delivery),
  }),
)

/**
 * A supplier as a counterparty, not a label.
 *
 * Everything beyond the trading name is nullable so a supplier can still be
 * created in one keystroke from the watch form — the detail is filled in when
 * the paperwork arrives, not demanded before the first purchase can be booked.
 */
export const suppliers = pgTable(
  'suppliers',
  {
    id: text('id').primaryKey(),
    /** The name the team uses day to day. */
    name: text('name').notNull(),
    /** The entity on the invoice, where it differs from the trading name. */
    legalName: text('legal_name'),
    entityType: text('entity_type', { enum: ENTITY_TYPES }).notNull().default('UNKNOWN'),
    registrationNo: text('registration_no'),
    vatNo: text('vat_no'),
    website: text('website'),

    /** The named individual dealt with. */
    contactName: text('contact_name'),
    contactRole: text('contact_role'),
    contactPhone: text('contact_phone'),
    contactEmail: text('contact_email'),

    /** Retained from the original shape; the contact fields supersede these. */
    email: text('email'),
    phone: text('phone'),

    addressLine1: text('address_line1'),
    addressLine2: text('address_line2'),
    city: text('city'),
    postcode: text('postcode'),
    country: text('country'),

    paymentTerms: text('payment_terms', { enum: PAYMENT_TERMS }).notNull().default('UNKNOWN'),
    defaultCurrency: text('default_currency', { enum: CURRENCIES }).notNull().default('GBP'),

    /**
     * What HMRC last said about `vatNo`, and when.
     *
     * Expires: see VAT_RECHECK_DAYS. A registration can be cancelled on any
     * day, and HMRC does not tell you when one of your suppliers deregisters,
     * so an old answer only ever proved something about the day it was given.
     */
    vatCheckStatus: text('vat_check_status', { enum: VAT_CHECK_STATUSES }).notNull().default('UNCHECKED'),
    vatCheckedAt: timestamp('vat_checked_at', { withTimezone: true }),
    /** The registered name and address, which is how you spot a number that is real but somebody else's. */
    vatCheckName: text('vat_check_name'),
    vatCheckAddress: text('vat_check_address'),
    /** HMRC's consultation number: dated proof the check was made. */
    vatCheckReference: text('vat_check_reference'),
    vatCheckMessage: text('vat_check_message'),

    /**
     * The named officer of the company, as distinct from `contactName` — the
     * salesperson you deal with day to day. Usually different people, and
     * conflating them is how a due diligence file ends up naming a
     * salesperson who signs nothing.
     */
    directorName: text('director_name'),
    directorRole: text('director_role'),
    /** What makes a name match an identity document rather than resemble one. */
    directorDob: date('director_dob'),

    /** Whether that person has been identified, and when. Expires — see ID_VALIDITY_MONTHS. */
    idCheckStatus: text('id_check_status', { enum: ID_CHECK_STATUSES }).notNull().default('UNCHECKED'),
    idCheckedAt: timestamp('id_checked_at', { withTimezone: true }),
    idCheckedById: text('id_checked_by_id').references(() => users.id),
    idCheckNotes: text('id_check_notes'),
    /**
     * The expiry of the document this check was made against.
     *
     * A fact about the check rather than a cache of the latest upload, which
     * is why it can be read without a join: an in-date check made against a
     * passport that has since lapsed is not identification, and that has to be
     * visible on a list of four hundred watches without four hundred lookups.
     */
    idDocumentExpiresOn: date('id_document_expires_on'),

    notes: text('notes'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    nameIdx: uniqueIndex('suppliers_name_idx').on(t.name),
    vatCheckedIdx: index('suppliers_vat_checked_idx').on(t.vatCheckedAt),
    idCheckedIdx: index('suppliers_id_checked_idx').on(t.idCheckedAt),
    activeIdx: index('suppliers_active_idx').on(t.isActive),
    countryIdx: index('suppliers_country_idx').on(t.country),
  }),
)

/**
 * Identity documents held against a supplier.
 *
 * The most sensitive thing in the database — these are passport scans — so
 * reading one is gated on supplier:manage rather than supplier:read and every
 * read is written to the audit trail. Stored in the row for the same reason
 * invoices are: evidence you cannot produce on request is evidence you do not
 * have, and a database backup should be a complete one.
 */
export const supplierDocuments = pgTable(
  'supplier_documents',
  {
    id: text('id').primaryKey(),
    /**
     * Whose document it is: a supplier's director, or a customer. Exactly one,
     * enforced by a check constraint.
     *
     * One table because the one thing that must not happen to a passport scan
     * is two code paths handling it, one of which gets the security fix. The
     * table's name is now narrower than its contents; renaming it is cosmetic
     * and left for a quieter day.
     */
    supplierId: text('supplier_id').references(() => suppliers.id),
    customerId: text('customer_id').references((): AnyPgColumn => customers.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ID_DOCUMENT_KINDS }).notNull().default('PASSPORT'),
    /** The name printed on the document — the thing that has to match the director. */
    holderName: text('holder_name'),
    /** The document's own expiry: an in-date check against a lapsed passport is not a check. */
    expiresOn: date('expires_on'),

    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    byteSize: integer('byte_size').notNull(),
    data: bytea('data').notNull(),

    uploadedById: text('uploaded_by_id').notNull().references(() => users.id),
    createdAt: createdAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    supplierIdx: index('supplier_documents_supplier_idx').on(t.supplierId),
    customerIdx: index('supplier_documents_customer_idx').on(t.customerId),
  }),
)

export const brands = pgTable(
  'brands',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    createdAt: createdAt(),
  },
  (t) => ({ slugIdx: uniqueIndex('brands_slug_idx').on(t.slug) }),
)

// ---------------------------------------------------------------------------
// Core inventory
// ---------------------------------------------------------------------------

export const watches = pgTable(
  'watches',
  {
    id: text('id').primaryKey(),
    /** Human-facing stock number carried over from the legacy spreadsheet. */
    stockNo: integer('stock_no').notNull(),

    /**
     * Watch unless somebody says otherwise — see PRODUCT_TYPES. Defaulted in
     * the database as well as in the schema so an insert written without it
     * (the importer, a backfill) cannot land a row with no type at all.
     */
    productType: text('product_type', { enum: PRODUCT_TYPES }).notNull().default('WATCH'),

    brandId: text('brand_id').notNull().references(() => brands.id),
    model: text('model').notNull(),
    modelName: text('model_name'),
    /**
     * What the piece is asked for by: "Hulk", "Pepsi", "Root Beer".
     *
     * Not the model and not a dial colour. It used to be smuggled into the
     * model name — "Submariner Date Green Hulk 40" — and into the shop's own
     * model list, which still holds three entries that are one family with a
     * nickname in quotation marks after it. Its own field is what lets a
     * title be composed from parts rather than typed as a sentence.
     */
    nickname: text('nickname'),
    serial: text('serial'),
    condition: text('condition', { enum: CONDITIONS }).notNull().default('UNKNOWN'),
    boxPapers: text('box_papers', { enum: BOX_PAPERS }).notNull().default('FULL_SET'),
    year: integer('year'),

    supplierId: text('supplier_id').notNull().references(() => suppliers.id),
    purchaseDate: timestamp('purchase_date', { withTimezone: true }).notNull(),
    /** Contractual purchase price, GBP minor units. */
    purchasePriceGbp: integer('purchase_price_gbp').notNull(),
    /** Derived USD minor units at the rate captured on the purchase date. */
    purchasePriceUsd: integer('purchase_price_usd'),
    /** GBP→USD rate at purchase, stored as an integer ×10000. */
    purchaseFxRate: integer('purchase_fx_rate'),

    /** Legacy USD estimate, retained so historic exports still reconcile. */
    estSaleUsd: integer('est_sale_usd'),
    /** Target sale price in GBP minor units — the figure reports aggregate. */
    estSaleGbp: integer('est_sale_gbp'),
    /** The amount and currency actually quoted, preserved as entered. */
    estSaleAmount: integer('est_sale_amount'),
    estSaleCurrency: text('est_sale_currency', { enum: CURRENCIES }).notNull().default('USD'),
    /** The purchase amount and currency as agreed with the supplier. */
    purchaseAmount: integer('purchase_amount'),
    purchaseCurrency: text('purchase_currency', { enum: CURRENCIES }).notNull().default('GBP'),

    /**
     * What another dealer is quoted, in base minor units.
     *
     * Between cost and retail, and nullable: not every watch is offered to the
     * trade, and a zero would read as "free" rather than "not quoted".
     */
    tradePriceGbp: integer('trade_price_gbp'),
    /** The trade amount and currency as quoted, preserved as entered. */
    tradeAmount: integer('trade_amount'),
    tradeCurrency: text('trade_currency', { enum: CURRENCIES }).notNull().default('USD'),

    locationId: text('location_id').notNull().references(() => locations.id),
    /**
     * Nullable on purpose. Stock that predates the owner register has an owner
     * in real life, but nobody has told the system which — and inventing one
     * on a record the accounts are built from is worse than an honest blank.
     */
    ownerId: text('owner_id').references(() => owners.id),
    status: text('status', { enum: WATCH_STATUSES }).notNull().default('IN_STOCK'),

    /** The supplier invoice this watch was booked in from, when it came from one. */
    invoiceId: text('invoice_id').references((): AnyPgColumn => purchaseInvoices.id),
    /** Travels with the watch: margin-scheme stock cannot be resold as standard rated. */
    vatScheme: text('vat_scheme', { enum: VAT_SCHEMES }).notNull().default('UNKNOWN'),
    vatAmountGbp: integer('vat_amount_gbp'),

    /**
     * Whether this serial has been searched against The Watch Register.
     *
     * Per watch and made once, unlike the supplier's VAT check: it is a search
     * of a database of theft reports, not a status that lapses.
     */
    registerCheckStatus: text('register_check_status', { enum: REGISTER_CHECK_STATUSES }).notNull().default('UNCHECKED'),
    registerCheckedAt: timestamp('register_checked_at', { withTimezone: true }),
    /** Who ran it. A check with nobody's name against it is not a check. */
    registerCheckedById: text('register_checked_by_id').references(() => users.id),
    /** The register's own search or certificate reference, where one was issued. */
    registerCheckRef: text('register_check_ref'),
    registerCheckNotes: text('register_check_notes'),

    /**
     * What the watch is, as against what it cost.
     *
     * All optional: stock is booked in at speed and the detail follows. A
     * guessed case size on a reseller's page is worse than a blank one.
     */
    caseSizeMm: integer('case_size_mm'),
    caseMaterial: text('case_material'),
    dial: text('dial'),
    /**
     * What is on the dial, as against what shade it is.
     *
     * "Baton", "Diamond", "Roman", "Arabic". Colour alone flattens a shelf:
     * a blue baton and a blue diamond are two different watches at two
     * different prices, and a filter that calls them both Blue cannot tell a
     * buyer which one they are looking at. Kept apart from the colour rather
     * than folded into it, because a shopper browsing by colour and one
     * browsing by markers are asking different questions.
     */
    dialStyle: text('dial_style'),
    bracelet: text('bracelet'),
    movement: text('movement'),
    waterResistanceM: integer('water_resistance_m'),
    /** Customer-facing prose. `notes` stays internal. */
    description: text('description'),
    notes: text('notes'),
    createdById: text('created_by_id').notNull().references(() => users.id),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
    /** Optimistic-concurrency guard, incremented on every write. */
    version: integer('version').notNull().default(1),

    /**
     * The product on the storefront, where there is one.
     *
     * A cache of what the last sync found rather than the thing that makes the
     * match: the store already keys on the stock number as its SKU, so losing
     * this costs one reconcile and not the mapping itself.
     */
    shopifyProductId: text('shopify_product_id'),
    shopifySyncedAt: timestamp('shopify_synced_at', { withTimezone: true }),
    /**
     * What the last successful push said about this watch.
     *
     * The one thing that lets the sync tell a watch that has changed from one
     * that merely exists. Without it the plan could only count pages, so it
     * offered to update all of them on every run, for ever. See
     * `fingerprintFor` in src/lib/shopify-map.ts for what goes into it.
     *
     * Null means "we do not know", which always counts as needing a push.
     */
    shopifyFingerprint: text('shopify_fingerprint'),
    /** Why the last push failed, where somebody looking at the watch will see it. */
    shopifyError: text('shopify_error'),
  },
  (t) => ({
    stockNoIdx: uniqueIndex('watches_stock_no_idx').on(t.stockNo),
    statusIdx: index('watches_status_idx').on(t.status),
    locationIdx: index('watches_location_idx').on(t.locationId),
    ownerIdx: index('watches_owner_idx').on(t.ownerId),
    supplierIdx: index('watches_supplier_idx').on(t.supplierId),
    brandIdx: index('watches_brand_idx').on(t.brandId),
    productTypeIdx: index('watches_product_type_idx').on(t.productType).where(sql`deleted_at IS NULL`),
    purchaseDateIdx: index('watches_purchase_date_idx').on(t.purchaseDate),
    serialIdx: index('watches_serial_idx').on(t.serial),
    statusLocationIdx: index('watches_status_location_idx').on(t.status, t.locationId),
    deletedIdx: index('watches_deleted_idx').on(t.deletedAt),
    invoiceIdx: index('watches_invoice_idx').on(t.invoiceId),
  }),
)

/**
 * A supplier invoice, as sent.
 *
 * Holds the document itself alongside the figures read out of it, so the
 * numbers in the system can always be checked against the paper they came
 * from. `issues` records the lines that could not be booked in — an invoice
 * that half-imported and said nothing would be worse than one that refused.
 */
export const purchaseInvoices = pgTable(
  'purchase_invoices',
  {
    id: text('id').primaryKey(),
    supplierId: text('supplier_id').notNull().references(() => suppliers.id),
    invoiceNo: text('invoice_no'),
    invoiceDate: timestamp('invoice_date', { withTimezone: true }),

    currency: text('currency', { enum: CURRENCIES }).notNull().default('GBP'),
    netAmount: integer('net_amount'),
    vatAmount: integer('vat_amount'),
    grossAmount: integer('gross_amount'),
    vatScheme: text('vat_scheme', { enum: VAT_SCHEMES }).notNull().default('UNKNOWN'),

    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    byteSize: integer('byte_size').notNull(),
    data: bytea('data').notNull(),
    rawText: text('raw_text'),

    extractedBy: text('extracted_by', { enum: EXTRACTION_METHODS }).notNull().default('RULES'),
    supplierMatch: text('supplier_match').notNull().default('CREATED'),
    lineCount: integer('line_count').notNull().default(0),
    createdCount: integer('created_count').notNull().default(0),
    /** JSON array of the lines that did not become stock, and why. */
    issues: text('issues'),

    createdById: text('created_by_id').notNull().references(() => users.id),
    createdAt: createdAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    supplierIdx: index('purchase_invoices_supplier_idx').on(t.supplierId),
    dateIdx: index('purchase_invoices_date_idx').on(t.invoiceDate),
  }),
)

/**
 * Image bytes stored in the database.
 *
 * Deliberately not object storage: at a few images per watch this avoids a
 * second service and a second set of credentials, and it makes a database
 * backup a complete backup. Uploads are downscaled in the browser first, so
 * rows stay well under a megabyte.
 */
export const watchImages = pgTable(
  'watch_images',
  {
    id: text('id').primaryKey(),
    watchId: text('watch_id').notNull().references(() => watches.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: IMAGE_KINDS }).notNull().default('WATCH'),
    /**
     * Where it came from, which decides whether the public may see it.
     *
     * `kind` says what is in the picture; this says whether anybody chose
     * to publish it. A photograph taken to be read contains a watch, is
     * classified WATCH quite correctly, and was published on the strength
     * of that — see migration 0082. UNKNOWN is everything written before
     * the column existed and is not public, because there is no signal in
     * those rows that separates a product shot from a scan.
     */
    origin: text('origin', { enum: IMAGE_ORIGINS }).notNull().default('UNKNOWN'),
    mimeType: text('mime_type').notNull(),
    byteSize: integer('byte_size').notNull(),
    width: integer('width'),
    height: integer('height'),
    data: bytea('data').notNull(),
    caption: text('caption'),
    sortOrder: integer('sort_order').notNull().default(0),
    /** The copy the storefront holds, so an unchanged photograph is not re-sent. */
    shopifyMediaId: text('shopify_media_id'),
    createdAt: createdAt(),
    createdById: text('created_by_id').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => ({ watchIdx: index('watch_images_watch_idx').on(t.watchId, t.kind, t.sortOrder) }),
)

/**
 * A bank of photographs kept against the reference rather than the watch.
 *
 * A photograph of a 179383 is a photograph of every 179383. Kept only on the
 * watch it was uploaded to, it left with that watch when it sold, and the
 * next one of the same model started from nothing. Banked here, any watch of
 * that reference can take a copy — a copy, so the watch still owns its own
 * row in `watchImages` and one selling cannot pull a picture out from under
 * another listing.
 *
 * Photographs of the watch only. A warranty card carries a serial, a date and
 * a dealer's stamp; it belongs to one watch, and copying it onto another
 * asserts a history that watch does not have.
 */
export const referenceImages = pgTable(
  'reference_images',
  {
    id: text('id').primaryKey(),
    brandId: text('brand_id').notNull().references(() => brands.id, { onDelete: 'cascade' }),
    /** Upper-cased with every separator removed, so one reference is one shelf. */
    reference: text('reference').notNull(),
    /** The reference as somebody wrote it, for showing back to them. */
    label: text('label').notNull(),
    mimeType: text('mime_type').notNull(),
    byteSize: integer('byte_size').notNull(),
    width: integer('width'),
    height: integer('height'),
    data: bytea('data').notNull(),
    /** SHA-256 of the bytes, so one photograph is banked once however many
        watches of that reference it was uploaded to. */
    digest: text('digest').notNull(),
    createdAt: createdAt(),
    createdById: text('created_by_id').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => ({
    unique: uniqueIndex('reference_images_unique_idx').on(t.brandId, t.reference, t.digest),
    lookup: index('reference_images_lookup_idx').on(t.brandId, t.reference, t.createdAt),
  }),
)

// ---------------------------------------------------------------------------
// Stock checks
// ---------------------------------------------------------------------------

/**
 * A counting session.
 *
 * Its lines are a snapshot taken when it opened rather than a live view of
 * stock, which is what makes the arithmetic hold: a watch sold halfway through
 * the count must not leave the list it is being counted against.
 */
export const stockChecks = pgTable(
  'stock_checks',
  {
    id: text('id').primaryKey(),
    /** Generated, e.g. "Vault — 19 September". */
    reference: text('reference').notNull(),
    /** Null means everywhere. Usually one safe or shop, because that is how counting is done. */
    locationId: text('location_id').references(() => locations.id),
    /**
     * Whose stock this check covers. Null means every owner.
     *
     * Alex: "so we can check as we store the watches" -- the stock is put
     * away by whose it is, so that is how it is counted. A safe holding
     * three owners' watches is three checks that can each be finished in a
     * sitting rather than one list that cannot.
     *
     * Independent of the location, as ownership always is: a watch can move
     * between vaults without changing hands and change hands without
     * moving. Either, both or neither may narrow a check.
     */
    ownerId: text('owner_id').references(() => owners.id),
    status: text('status', { enum: STOCK_CHECK_STATUSES }).notNull().default('OPEN'),

    /** How many lines were snapshotted, so progress needs no recount. */
    expectedCount: integer('expected_count').notNull().default(0),
    /** Written on completion, not maintained live — a running tally would be a second truth. */
    foundCount: integer('found_count'),
    missingCount: integer('missing_count'),
    elsewhereCount: integer('elsewhere_count'),

    notes: text('notes'),
    startedById: text('started_by_id').notNull().references(() => users.id),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    completedById: text('completed_by_id').references(() => users.id),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    statusIdx: index('stock_checks_status_idx').on(t.status),
    startedIdx: index('stock_checks_started_idx').on(t.startedAt),
    ownerIdx: index('stock_checks_owner_idx').on(t.ownerId),
  }),
)

export const stockCheckLines = pgTable(
  'stock_check_lines',
  {
    id: text('id').primaryKey(),
    checkId: text('check_id').notNull().references(() => stockChecks.id, { onDelete: 'cascade' }),
    watchId: text('watch_id').notNull().references(() => watches.id),
    /**
     * Where the record said it would be, copied at snapshot time — so a later
     * move cannot rewrite what the count was actually looking for.
     */
    expectedLocationId: text('expected_location_id').references(() => locations.id),
    status: text('status', { enum: STOCK_CHECK_LINE_STATUSES }).notNull().default('PENDING'),
    /** Where it turned out to be, when that is not where it was expected. */
    foundLocationId: text('found_location_id').references(() => locations.id),
    notes: text('notes'),
    checkedById: text('checked_by_id').references(() => users.id),
    checkedAt: timestamp('checked_at', { withTimezone: true }),
  },
  (t) => ({
    /** Counting one watch twice in a session is a mistake, not a second reading. */
    uniqueIdx: uniqueIndex('stock_check_lines_unique_idx').on(t.checkId, t.watchId),
    statusIdx: index('stock_check_lines_status_idx').on(t.checkId, t.status),
  }),
)

export const sales = pgTable(
  'sales',
  {
    id: text('id').primaryKey(),
    watchId: text('watch_id').notNull().references(() => watches.id, { onDelete: 'cascade' }),
    invoiceNo: text('invoice_no').notNull(),
    saleDate: timestamp('sale_date', { withTimezone: true }).notNull(),
    saleAmountUsd: integer('sale_amount_usd').notNull(),
    saleAmountGbp: integer('sale_amount_gbp').notNull(),
    saleFxRate: integer('sale_fx_rate'),
    /** The amount and currency the sale was actually agreed in. */
    saleAmount: integer('sale_amount'),
    saleCurrency: text('sale_currency', { enum: CURRENCIES }).notNull().default('USD'),
    customerName: text('customer_name'),
    customerEmail: text('customer_email'),
    customerPhone: text('customer_phone'),
    customerCompany: text('customer_company'),
    customerCountry: text('customer_country'),
    /**
     * The linked customer record, once there is one. `customerName` stays as
     * the fallback: sales recorded before the CRM existed must keep reading
     * correctly rather than becoming anonymous.
     */
    customerId: text('customer_id').references((): AnyPgColumn => customers.id),
    dealId: text('deal_id').references((): AnyPgColumn => deals.id),
    channel: text('channel', { enum: SALE_CHANNELS }).notNull().default('RETAIL'),
    commissionGbp: integer('commission_gbp').notNull().default(0),
    depositGbp: integer('deposit_gbp').notNull().default(0),
    paymentStatus: text('payment_status', { enum: PAYMENT_STATUSES }).notNull().default('PAID'),
    /** When Xero says the money arrived. The status says whether; this says when. */
    paidOn: timestamp('paid_on', { withTimezone: true }),
    /**
     * When it was due.
     *
     * "Past due" has to be past something. Without this the only thing the
     * ledger could say was "unpaid", which is a different question: an
     * invoice on 30-day terms raised yesterday is unpaid and healthy.
     */
    dueOn: timestamp('due_on', { withTimezone: true }),
    /**
     * Which Xero import last accounted for this sale.
     *
     * Alex's last data-quality flag is "Sale with no matching Xero invoice
     * on last import", which cannot be answered without remembering it.
     */
    xeroSeenImportId: text('xero_seen_import_id'),
    deliveryStatus: text('delivery_status', { enum: DELIVERY_STATUSES }).notNull().default('COLLECTED'),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    warrantyMonths: integer('warranty_months'),
    /** Realised profit, denormalised for fast reporting. */
    profitUsd: integer('profit_usd').notNull(),
    profitGbp: integer('profit_gbp').notNull(),
    /** Margin percentage ×100 (840 == 8.40%). */
    marginBps: integer('margin_bps').notNull(),
    notes: text('notes'),
    recordedById: text('recorded_by_id').notNull().references(() => users.id),
    /**
     * Who sold it, which is not the same question as who recorded it.
     *
     * Nullable, and it stays nullable: every sale booked before the list
     * existed has no answer, and inventing one would put a number against a
     * name that did not earn it.
     */
    soldById: text('sold_by_id').references((): AnyPgColumn => salesPeople.id, { onDelete: 'set null' }),

    /**
     * A voided sale is kept, not deleted. An invoice that was issued and then
     * cancelled is a fact; reports exclude voided rows so the figures move as
     * if it never completed, while the correction stays explicable.
     */
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedById: text('voided_by_id').references(() => users.id, { onDelete: 'set null' }),
    voidReason: text('void_reason'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    /**
     * One *live* sale per watch, and one live sale per invoice number.
     *
     * Both were unqualified unique indexes, written when a sale was a one-way
     * door. Voiding made that false: the watch comes back into stock and is
     * sold again, or the same invoice is re-entered against the right stock
     * number, and the insert failed on a constraint. Drizzle cannot express a
     * partial index, so these are declared in migration 0005 and mirrored here
     * as non-unique so the schema still documents the columns that are
     * indexed.
     */
    watchIdx: index('sales_watch_live_idx').on(t.watchId),
    invoiceIdx: index('sales_invoice_live_idx').on(t.invoiceNo),
    dateIdx: index('sales_date_idx').on(t.saleDate),
    soldByIdx: index('sales_sold_by_idx').on(t.soldById),
    channelIdx: index('sales_channel_idx').on(t.channel),
  }),
)

/**
 * Who sold the watch, as against who typed the sale in.
 *
 * A list of its own rather than the user table, because selling does not
 * require a login: a seat costs money and widens the attack surface, and
 * somebody on the shop floor who never opens the system still closed the
 * deal. The link to a user is optional, so the two can be tied together
 * where both exist.
 */
export const salesPeople = pgTable(
  'sales_people',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    /**
     * Where this person also signs in. `onDelete: 'set null'` because losing
     * an account must not take the attribution of every sale they ever made
     * with it.
     */
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    /**
     * Somebody who has left stops being offered without their past sales
     * disappearing from a report. Deactivating is the ordinary act here;
     * deleting is for a name typed wrongly.
     */
    isActive: boolean('is_active').notNull().default(true),
    /**
     * What they are paid every month regardless, in base minor units.
     *
     * Also the threshold their own sales have to clear before any share is
     * earned — "beyond their retainer" — so it does double duty and is one
     * number rather than two that could disagree.
     */
    retainer: integer('retainer').notNull().default(0),
    /**
     * Their share of the profit above the retainer, in basis points.
     *
     * 2500 is the quarter everybody is on today. Basis points rather than a
     * percent so an eighth is representable, and an integer rather than a
     * float so two people on the same rate cannot disagree in the last fils.
     */
    commissionBps: integer('commission_bps').notNull().default(2500),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    slugIdx: uniqueIndex('sales_people_slug_idx').on(t.slug),
    activeIdx: index('sales_people_active_idx').on(t.isActive),
  }),
)

export const stockMovements = pgTable(
  'stock_movements',
  {
    id: text('id').primaryKey(),
    watchId: text('watch_id').notNull().references(() => watches.id, { onDelete: 'cascade' }),
    fromLocationId: text('from_location_id').references(() => locations.id),
    toLocationId: text('to_location_id').notNull().references(() => locations.id),
    reason: text('reason'),
    movedById: text('moved_by_id').notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => ({
    watchIdx: index('stock_movements_watch_idx').on(t.watchId),
    createdIdx: index('stock_movements_created_idx').on(t.createdAt),
  }),
)

// ---------------------------------------------------------------------------
// Observability & platform
// ---------------------------------------------------------------------------

/**
 * One row per call to a model, including the ones that failed.
 *
 * The token counts came back on every response and went into the log, which
 * is visible to whoever has it open at the time and to nobody afterwards —
 * so "what did this cost us last month" had no answer. The cost is frozen at
 * the moment of the call, because published prices change.
 */
/**
 * Secrets the application holds, sealed.
 *
 * Its own table rather than app_settings, because updateSettings writes the
 * old and new values of every changed setting into the audit trail — a page
 * in this application — and getSettings hands every setting to the form that
 * renders them. A key routed through either would be on screen.
 */
export const storedSecrets = pgTable('stored_secrets', {
  name: text('name').primaryKey(),
  /** Sealed with AES-256-GCM. Never read by anything that renders. */
  secret: text('secret').notNull(),
  /** The prefix and length, which are safe to show and identify the key. */
  hint: text('hint').notNull(),
  updatedAt: updatedAt(),
  updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
})

export const aiUsage = pgTable(
  'ai_usage',
  {
    id: text('id').primaryKey(),
    /** Which feature spent it, so a bill can be attributed. */
    feature: text('feature').notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    /** Millionths of a dollar. Null means unpriced, not free. */
    costMicros: integer('cost_micros'),
    /** A run of failures is the clearest sign a key has lapsed. */
    ok: boolean('ok').notNull().default(true),
    error: text('error'),
    actorId: text('actor_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => ({
    createdIdx: index('ai_usage_created_idx').on(t.createdAt),
    featureIdx: index('ai_usage_feature_idx').on(t.feature, t.createdAt),
  }),
)

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    action: text('action', { enum: AUDIT_ACTIONS }).notNull(),
    /** JSON-encoded `{ field: { from, to } }` diff. */
    changes: text('changes'),
    summary: text('summary'),
    actorId: text('actor_id').references(() => users.id, { onDelete: 'set null' }),
    ipAddress: text('ip_address'),
    createdAt: createdAt(),
  },
  (t) => ({
    entityIdx: index('audit_entity_idx').on(t.entityType, t.entityId),
    actorIdx: index('audit_actor_idx').on(t.actorId),
    createdIdx: index('audit_created_idx').on(t.createdAt),
  }),
)

export const notifications = pgTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    type: text('type', { enum: NOTIFICATION_TYPES }).notNull(),
    title: text('title').notNull(),
    body: text('body'),
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => ({
    userReadIdx: index('notifications_user_read_idx').on(t.userId, t.readAt),
    createdIdx: index('notifications_created_idx').on(t.createdAt),
  }),
)

/**
 * A dealer saying "I want that", and the conversation that follows.
 *
 * Deliberately not a deal: a deal is something we have decided to pursue, and
 * anybody with a login being able to put one on the board makes the board
 * worthless. An enquiry becomes one when somebody approves it, and `dealId`
 * keeps the board row and the conversation that produced it joined.
 */
export const tradeEnquiries = pgTable(
  'trade_enquiries',
  {
    id: text('id').primaryKey(),
    watchId: text('watch_id').references(() => watches.id, { onDelete: 'set null' }),
    /** What the piece was called at the time, so this still reads if it goes. */
    subject: text('subject').notNull(),
    traderId: text('trader_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: TRADE_ENQUIRY_KINDS }).notNull().default('INTEREST'),
    /** What they offered, where they named a figure. A zero would read as nothing. */
    offerGbp: integer('offer_gbp'),
    status: text('status', { enum: TRADE_ENQUIRY_STATUSES }).notNull().default('OPEN'),
    dealId: text('deal_id').references((): AnyPgColumn => deals.id, { onDelete: 'set null' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedById: text('decided_by_id').references(() => users.id, { onDelete: 'set null' }),
    /** One per side: "has the dealer seen my reply" is all anybody asks of it. */
    traderReadAt: timestamp('trader_read_at', { withTimezone: true }),
    staffReadAt: timestamp('staff_read_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({
    statusIdx: index('trade_enquiries_status_idx').on(t.status, t.createdAt),
    traderIdx: index('trade_enquiries_trader_idx').on(t.traderId, t.createdAt),
    watchIdx: index('trade_enquiries_watch_idx').on(t.watchId),
  }),
)

/**
 * The thread.
 *
 * Both sides write here and who wrote it is the only distinction — a
 * conversation split into "theirs" and "ours" is two tables that have to be
 * read back in order anyway.
 */
export const tradeMessages = pgTable(
  'trade_messages',
  {
    id: text('id').primaryKey(),
    enquiryId: text('enquiry_id').notNull()
      .references(() => tradeEnquiries.id, { onDelete: 'cascade' }),
    authorId: text('author_id').references(() => users.id, { onDelete: 'set null' }),
    body: text('body').notNull(),
    createdAt: createdAt(),
  },
  (t) => ({ enquiryIdx: index('trade_messages_enquiry_idx').on(t.enquiryId, t.createdAt) }),
)

/**
 * Exchange rates, expressed as units of `code` per 1 GBP, scaled by 10,000.
 *
 * Rates are entered by hand rather than fetched: the team agrees deals at a
 * rate they choose, and a live feed would silently re-price stock between one
 * page load and the next. `updatedAt` is surfaced in the UI so anyone reading
 * a converted figure can see how stale it is.
 */
export const fxRates = pgTable('fx_rates', {
  code: text('code', { enum: CURRENCIES }).primaryKey(),
  ratePerGbp: integer('rate_per_gbp').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedById: text('updated_by_id').references(() => users.id, { onDelete: 'set null' }),
})

export const appSettings = pgTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: updatedAt(),
})

// ---------------------------------------------------------------------------
// CRM
// ---------------------------------------------------------------------------

/**
 * A customer.
 *
 * The dealership's other half. Everything here exists to answer a question
 * somebody asks out loud: who wants this watch, what did we last say to them,
 * and what has this relationship been worth.
 */
export const customers = pgTable(
  'customers',
  {
    id: text('id').primaryKey(),
    /** Human-quotable reference, e.g. C-0142. */
    reference: text('reference').notNull(),
    firstName: text('first_name').notNull(),
    lastName: text('last_name').notNull(),
    company: text('company'),
    email: text('email'),
    phone: text('phone'),
    altPhone: text('alt_phone'),
    country: text('country'),
    city: text('city'),
    addressLine1: text('address_line1'),
    addressLine2: text('address_line2'),
    postcode: text('postcode'),
    preferredChannel: text('preferred_channel', { enum: CONTACT_CHANNELS }).notNull().default('EMAIL'),
    language: text('language'),
    tier: text('tier', { enum: CUSTOMER_TIERS }).notNull().default('STANDARD'),
    /** Which side of the business they belong to: trade (B2B) or retail (B2C). */
    customerType: text('customer_type', { enum: CUSTOMER_TYPES }).notNull().default('RETAIL'),
    /**
     * Trade terms. A dealer buys against terms and a credit position rather
     * than a budget, and needs the paperwork a company needs.
     */
    paymentTerms: text('payment_terms', { enum: PAYMENT_TERMS }).notNull().default('UNKNOWN'),
    creditLimitGbp: integer('credit_limit_gbp'),
    vatNo: text('vat_no'),
    registrationNo: text('registration_no'),
    /** The same firm on the buying side, when a dealer both buys and sells. */
    supplierId: text('supplier_id').references((): AnyPgColumn => suppliers.id),
    leadSource: text('lead_source', { enum: LEAD_SOURCES }).notNull().default('UNKNOWN'),
    status: text('status', { enum: CUSTOMER_STATUSES }).notNull().default('ACTIVE'),
    /** Budget as a range in GBP minor units; a ceiling alone reads as a promise. */
    budgetMinGbp: integer('budget_min_gbp'),
    budgetMaxGbp: integer('budget_max_gbp'),
    birthday: date('birthday'),
    notes: text('notes'),
    riskNotes: text('risk_notes'),
    /**
     * Identification, in the same shape `supplierDocuments` uses for a
     * director's passport.
     *
     * `idCheckedAt` and `idCheckedById` are what make this a check rather
     * than a field: a number nobody confirmed against the document is a
     * number somebody read out over the phone.
     */
    idKind: text('id_kind', { enum: ID_DOCUMENT_KINDS }),
    idNumber: text('id_number'),
    /** As printed on it — an in-date check against a lapsed passport is not one. */
    idExpiresOn: date('id_expires_on'),
    idIssuer: text('id_issuer'),
    idCheckedAt: timestamp('id_checked_at', { withTimezone: true }),
    idCheckedById: text('id_checked_by_id').references(() => users.id, { onDelete: 'set null' }),
    marketingConsent: boolean('marketing_consent').notNull().default(false),
    consentRecordedAt: timestamp('consent_recorded_at', { withTimezone: true }),
    ownerId: text('owner_id').references(() => users.id),
    lastContactedAt: timestamp('last_contacted_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    referenceIdx: uniqueIndex('customers_reference_idx').on(t.reference).where(sql`deleted_at IS NULL`),
    nameIdx: index('customers_name_idx').on(t.lastName, t.firstName),
    emailIdx: index('customers_email_idx').on(t.email),
    phoneIdx: index('customers_phone_idx').on(t.phone),
    ownerIdx: index('customers_owner_idx').on(t.ownerId),
    typeIdx: index('customers_type_idx').on(t.customerType).where(sql`deleted_at IS NULL`),
    supplierIdx: index('customers_supplier_idx').on(t.supplierId),
  }),
)

/** Which brands a customer actually buys, so "who wants a Patek?" is a query. */
export const customerBrands = pgTable(
  'customer_brands',
  {
    customerId: text('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
    brandId: text('brand_id').notNull().references(() => brands.id, { onDelete: 'cascade' }),
  },
  (t) => ({ pk: primaryKey({ columns: [t.customerId, t.brandId] }) }),
)

export const tags = pgTable(
  'tags',
  {
    id: text('id').primaryKey(),
    label: text('label').notNull(),
    tone: text('tone').notNull().default('neutral'),
    createdAt: createdAt(),
  },
  (t) => ({ labelIdx: uniqueIndex('tags_label_idx').on(sql`lower(${t.label})`) }),
)

/** One tag vocabulary, attached to whichever entity wants it. */
export const entityTags = pgTable(
  'entity_tags',
  {
    tagId: text('tag_id').notNull().references(() => tags.id, { onDelete: 'cascade' }),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.tagId, t.entityType, t.entityId] }),
    entityIdx: index('entity_tags_entity_idx').on(t.entityType, t.entityId),
  }),
)

/** The named people at a supplier, rather than one contact field per company. */
export const supplierContacts = pgTable(
  'supplier_contacts',
  {
    id: text('id').primaryKey(),
    supplierId: text('supplier_id').notNull().references(() => suppliers.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    role: text('role'),
    email: text('email'),
    phone: text('phone'),
    isPrimary: boolean('is_primary').notNull().default(false),
    notes: text('notes'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({ supplierIdx: index('supplier_contacts_supplier_idx').on(t.supplierId) }),
)

/**
 * A deal: the sale before it is a sale.
 *
 * Winning one hands over to the `sales` ledger rather than duplicating it, so
 * revenue keeps a single source of truth.
 */
export const deals = pgTable(
  'deals',
  {
    id: text('id').primaryKey(),
    reference: text('reference').notNull(),
    title: text('title').notNull(),
    customerId: text('customer_id').references(() => customers.id),
    watchId: text('watch_id').references(() => watches.id),
    stage: text('stage', { enum: DEAL_STAGES }).notNull().default('ENQUIRY'),
    valueGbp: integer('value_gbp'),
    /**
     * What has been paid so far, against `valueGbp` which is what was agreed.
     *
     * The balance is the difference, and it is the figure somebody actually
     * asks for at the counter. Nullable because nothing paid is the normal
     * state of a deal, and a zero would read as "they paid nothing" rather
     * than "nobody has asked them to yet".
     */
    depositGbp: integer('deposit_gbp'),
    probability: integer('probability').notNull().default(20),
    expectedClose: date('expected_close'),
    ownerId: text('owner_id').references(() => users.id),
    source: text('source', { enum: LEAD_SOURCES }).notNull().default('UNKNOWN'),
    notes: text('notes'),
    lostReason: text('lost_reason'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    stageChangedAt: timestamp('stage_changed_at', { withTimezone: true }).notNull().defaultNow(),
    /** Position within its column, so a hand-ordered board survives a refresh. */
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    referenceIdx: uniqueIndex('deals_reference_idx').on(t.reference).where(sql`deleted_at IS NULL`),
    stageIdx: index('deals_stage_idx').on(t.stage).where(sql`deleted_at IS NULL`),
    customerIdx: index('deals_customer_idx').on(t.customerId),
    watchIdx: index('deals_watch_idx').on(t.watchId),
    ownerIdx: index('deals_owner_idx').on(t.ownerId),
  }),
)

export const dealStageEvents = pgTable(
  'deal_stage_events',
  {
    id: text('id').primaryKey(),
    dealId: text('deal_id').notNull().references(() => deals.id, { onDelete: 'cascade' }),
    fromStage: text('from_stage', { enum: DEAL_STAGES }),
    toStage: text('to_stage', { enum: DEAL_STAGES }).notNull(),
    actorId: text('actor_id').references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => ({ dealIdx: index('deal_stage_events_deal_idx').on(t.dealId, t.createdAt) }),
)

/** What was actually put to the customer, and what came back. */
export const offers = pgTable(
  'offers',
  {
    id: text('id').primaryKey(),
    dealId: text('deal_id').references(() => deals.id, { onDelete: 'cascade' }),
    customerId: text('customer_id').references(() => customers.id),
    watchId: text('watch_id').references(() => watches.id),
    amount: integer('amount').notNull(),
    currency: text('currency', { enum: CURRENCIES }).notNull().default('GBP'),
    amountGbp: integer('amount_gbp').notNull(),
    status: text('status', { enum: OFFER_STATUSES }).notNull().default('SENT'),
    validUntil: date('valid_until'),
    notes: text('notes'),
    respondedAt: timestamp('responded_at', { withTimezone: true }),
    createdBy: text('created_by').references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({
    dealIdx: index('offers_deal_idx').on(t.dealId),
    customerIdx: index('offers_customer_idx').on(t.customerId),
    watchIdx: index('offers_watch_idx').on(t.watchId),
  }),
)

/** Demand you do not yet hold: what a customer is waiting for. */
export const watchRequests = pgTable(
  'watch_requests',
  {
    id: text('id').primaryKey(),
    /*
     * Who wants it: a customer of ours, or a partner's agent.
     *
     * Nullable since the portal learned to write here. Everybody who wanted a
     * watch used to be somebody we had sold to; a broker's agent asking for a
     * Daytona through their own link is not, and a stub customer record for
     * each of them would be a CRM full of people nobody has met.
     */
    customerId: text('customer_id').references(() => customers.id, { onDelete: 'cascade' }),
    partnerId: text('partner_id').references(() => partners.id, { onDelete: 'set null' }),
    partnerAgentId: text('partner_agent_id').references(() => partnerAgents.id, { onDelete: 'set null' }),
    /** Who typed it, where the door is a company's rather than a person's. */
    askedByName: text('asked_by_name'),
    brandId: text('brand_id').references(() => brands.id),
    model: text('model'),
    referenceNo: text('reference_no'),
    dial: text('dial'),
    bracelet: text('bracelet'),
    condition: text('condition', { enum: CONDITIONS }).notNull().default('UNKNOWN'),
    boxPapers: text('box_papers', { enum: BOX_PAPERS }).notNull().default('UNKNOWN'),
    budgetGbp: integer('budget_gbp'),
    targetDate: date('target_date'),
    priority: text('priority', { enum: PRIORITIES }).notNull().default('NORMAL'),
    status: text('status', { enum: REQUEST_STATUSES }).notNull().default('OPEN'),
    notes: text('notes'),
    ownerId: text('owner_id').references(() => users.id),
    fulfilledBy: text('fulfilled_by').references(() => watches.id),
    fulfilledAt: timestamp('fulfilled_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    customerIdx: index('watch_requests_customer_idx').on(t.customerId),
    partnerIdx: index('watch_requests_partner_idx').on(t.partnerId).where(sql`deleted_at IS NULL`),
    statusIdx: index('watch_requests_status_idx').on(t.status).where(sql`deleted_at IS NULL`),
    brandIdx: index('watch_requests_brand_idx').on(t.brandId),
  }),
)

/** Who was asked to find it, and what they said. */
export const requestEnquiries = pgTable(
  'request_enquiries',
  {
    id: text('id').primaryKey(),
    requestId: text('request_id').notNull().references(() => watchRequests.id, { onDelete: 'cascade' }),
    supplierId: text('supplier_id').references(() => suppliers.id),
    status: text('status', { enum: REQUEST_ENQUIRY_STATUSES }).notNull().default('SENT'),
    quotedGbp: integer('quoted_gbp'),
    notes: text('notes'),
    actorId: text('actor_id').references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({ requestIdx: index('request_enquiries_request_idx').on(t.requestId) }),
)

/**
 * One timeline primitive.
 *
 * Calls, emails, WhatsApp, meetings, notes and the system's own events are all
 * rows here, each pointing at whichever entities it concerns. Six separate
 * feeds is how a CRM becomes something people stop reading.
 */
export const activities = pgTable(
  'activities',
  {
    id: text('id').primaryKey(),
    type: text('type', { enum: ACTIVITY_TYPES }).notNull(),
    direction: text('direction', { enum: ACTIVITY_DIRECTIONS }).notNull().default('OUTBOUND'),
    subject: text('subject'),
    body: text('body'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    durationMin: integer('duration_min'),
    customerId: text('customer_id').references(() => customers.id, { onDelete: 'cascade' }),
    supplierId: text('supplier_id').references(() => suppliers.id, { onDelete: 'cascade' }),
    watchId: text('watch_id').references(() => watches.id, { onDelete: 'cascade' }),
    dealId: text('deal_id').references(() => deals.id, { onDelete: 'cascade' }),
    requestId: text('request_id').references(() => watchRequests.id, { onDelete: 'cascade' }),
    actorId: text('actor_id').references(() => users.id),
    /** Written by the application, and rendered quieter than a real conversation. */
    isSystem: boolean('is_system').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    customerIdx: index('activities_customer_idx').on(t.customerId, t.occurredAt),
    supplierIdx: index('activities_supplier_idx').on(t.supplierId, t.occurredAt),
    watchIdx: index('activities_watch_idx').on(t.watchId, t.occurredAt),
    dealIdx: index('activities_deal_idx').on(t.dealId, t.occurredAt),
    recentIdx: index('activities_recent_idx').on(t.occurredAt),
  }),
)

/** The follow-up that otherwise lives in somebody's head. */
export const tasks = pgTable(
  'tasks',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    notes: text('notes'),
    kind: text('kind', { enum: TASK_KINDS }).notNull().default('FOLLOW_UP'),
    dueAt: timestamp('due_at', { withTimezone: true }),
    status: text('status', { enum: TASK_STATUSES }).notNull().default('OPEN'),
    priority: text('priority', { enum: PRIORITIES }).notNull().default('NORMAL'),
    assigneeId: text('assignee_id').references(() => users.id),
    customerId: text('customer_id').references(() => customers.id, { onDelete: 'cascade' }),
    supplierId: text('supplier_id').references(() => suppliers.id, { onDelete: 'cascade' }),
    watchId: text('watch_id').references(() => watches.id, { onDelete: 'cascade' }),
    dealId: text('deal_id').references(() => deals.id, { onDelete: 'cascade' }),
    requestId: text('request_id').references(() => watchRequests.id, { onDelete: 'cascade' }),
    /**
     * The rule that generated this task. Unique, so a rule that fires every
     * night produces one reminder rather than one per night.
     */
    autoKey: text('auto_key'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    completedBy: text('completed_by').references(() => users.id),
    createdBy: text('created_by').references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    autoKeyIdx: uniqueIndex('tasks_auto_key_idx').on(t.autoKey).where(sql`auto_key IS NOT NULL`),
    openIdx: index('tasks_open_idx').on(t.status, t.dueAt).where(sql`deleted_at IS NULL`),
    assigneeIdx: index('tasks_assignee_idx').on(t.assigneeId, t.status),
    customerIdx: index('tasks_customer_idx').on(t.customerId),
    dealIdx: index('tasks_deal_idx').on(t.dealId),
  }),
)

void sql

// --- Inferred model types --------------------------------------------------

export type User = typeof users.$inferSelect
export type NewUser = typeof users.$inferInsert
export type Session = typeof sessions.$inferSelect
/**
 * What the business costs to run, before a single watch is sold.
 *
 * Only the costs somebody types in. The sales retainers and the commission
 * are already held against each salesperson and are read from there, so a
 * wage cannot be entered twice and this table cannot drift from the
 * commission report. The guard is structural: there is nowhere here to put
 * a salesperson's retainer.
 */
/**
 * A fee earned selling somebody else's watch.
 *
 * No stock behind it: we never bought the watch, so there is no cost, no
 * margin and nothing to mark as sold. Its own table rather than a nullable
 * `watchId` on `sales`, because seven queries inner-join sales to watches
 * and a null would quietly drop these rows from the sales list, the
 * customer's history and the reports — while the queries that did show them
 * would be averaging a sale price and a margin over a thing that was never
 * stock.
 *
 * The whole fee is the profit, which is why a salesperson's commission can
 * be worked out on it exactly as it is on the profit of a stock sale.
 */
export const brokerages = pgTable(
  'brokerages',
  {
    id: text('id').primaryKey(),
    /** What was sold, in words — there is no watch record to point at. */
    description: text('description').notNull(),
    /** Whose watch it was, and who bought it. Neither is necessarily ours. */
    soldFor: text('sold_for'),
    soldTo: text('sold_to'),
    customerId: text('customer_id').references((): AnyPgColumn => customers.id),
    /**
     * The watch of ours it was, where it was one of ours.
     *
     * Null for the common case — a fee on somebody else's watch, which
     * never appears in our stock. Set where a piece on our own book went
     * out for a fee rather than a margin, and setting it is what takes the
     * watch off the shelf and off the website.
     */
    watchId: text('watch_id').references((): AnyPgColumn => watches.id, { onDelete: 'set null' }),
    brokeredOn: timestamp('brokered_on', { withTimezone: true }).notNull(),
    reference: text('reference'),
    /** The fee as agreed, in the currency it was agreed in. */
    feeAmount: integer('fee_amount').notNull(),
    feeCurrency: text('fee_currency', { enum: CURRENCIES }).notNull().default('AED'),
    feeFxRate: integer('fee_fx_rate'),
    /** The same fee in base minor units, which is what the reports add up. */
    feeBase: integer('fee_base').notNull(),
    paymentStatus: text('payment_status', { enum: PAYMENT_STATUSES }).notNull().default('PAID'),
    soldById: text('sold_by_id').references((): AnyPgColumn => salesPeople.id, { onDelete: 'set null' }),
    /** Which Xero import last accounted for this fee, if any. */
    xeroSeenImportId: text('xero_seen_import_id'),
    notes: text('notes'),
    recordedById: text('recorded_by_id').notNull().references(() => users.id),
    /** Voided rather than deleted, as a sale is. */
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedById: text('voided_by_id').references(() => users.id, { onDelete: 'set null' }),
    voidReason: text('void_reason'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    dateIdx: index('brokerages_date_idx').on(t.brokeredOn),
    personIdx: index('brokerages_person_idx').on(t.soldById, t.brokeredOn),
  }),
)

/**
 * Money lent against watches we hold as security.
 *
 * The customer keeps ownership; we advance a sum, hold their watches, and
 * earn interest every month until they redeem. The principal is capital
 * out that we expect back rather than a cost, which is why it is not a
 * purchase, and the watches are not ours, which is why they are not stock.
 */
export const buybacks = pgTable(
  'buybacks',
  {
    id: text('id').primaryKey(),
    reference: text('reference'),
    customerId: text('customer_id').references((): AnyPgColumn => customers.id),
    customerName: text('customer_name').notNull(),
    /** What we advanced, as agreed and in base minor units. */
    principalAmount: integer('principal_amount').notNull(),
    principalCurrency: text('principal_currency', { enum: CURRENCIES }).notNull().default('AED'),
    principalFxRate: integer('principal_fx_rate'),
    principalBase: integer('principal_base').notNull(),
    /**
     * The monthly interest, as a rate and as the amount it comes to.
     *
     * Both, so a rate changed later never silently rewrites what was
     * already billed: the charges already raised keep their own figures.
     */
    rateBps: integer('rate_bps').notNull(),
    monthlyBase: integer('monthly_base').notNull(),
    startedOn: timestamp('started_on', { withTimezone: true }).notNull(),
    /** When it is due to be redeemed. An extension moves it. */
    dueOn: timestamp('due_on', { withTimezone: true }),
    status: text('status', { enum: BUYBACK_STATUSES }).notNull().default('OPEN'),
    closedOn: timestamp('closed_on', { withTimezone: true }),
    soldById: text('sold_by_id').references((): AnyPgColumn => salesPeople.id, { onDelete: 'set null' }),
    notes: text('notes'),
    recordedById: text('recorded_by_id').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => ({
    statusIdx: index('buybacks_status_idx').on(t.status, t.startedOn),
    personIdx: index('buybacks_person_idx').on(t.soldById, t.startedOn),
    customerIdx: index('buybacks_customer_idx').on(t.customerId),
  }),
)

/**
 * The watches securing a loan.
 *
 * Described rather than referenced: they are not ours, and putting them in
 * `watches` would place somebody else's property in our stock, in the
 * capital-deployed figure and on the website. `watchId` is filled in only
 * on default, when the watch does become ours.
 */
export const buybackItems = pgTable(
  'buyback_items',
  {
    id: text('id').primaryKey(),
    buybackId: text('buyback_id').notNull()
      .references((): AnyPgColumn => buybacks.id, { onDelete: 'cascade' }),
    description: text('description').notNull(),
    brand: text('brand'),
    model: text('model'),
    serial: text('serial'),
    year: integer('year'),
    /** What this one was valued at, since the figures move with the watches. */
    agreedBase: integer('agreed_base'),
    watchId: text('watch_id').references((): AnyPgColumn => watches.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ loanIdx: index('buyback_items_loan_idx').on(t.buybackId) }),
)

/**
 * The money: one row per month of interest, plus any extension fee.
 *
 * A row each rather than a running total, because "they have paid four of
 * six months" is the question this exists to answer and a single figure
 * cannot answer it.
 */
export const buybackCharges = pgTable(
  'buyback_charges',
  {
    id: text('id').primaryKey(),
    buybackId: text('buyback_id').notNull()
      .references((): AnyPgColumn => buybacks.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: BUYBACK_CHARGE_KINDS }).notNull(),
    /** Which month of the loan this is. Null for an extension fee. */
    periodIndex: integer('period_index'),
    dueOn: timestamp('due_on', { withTimezone: true }).notNull(),
    amount: integer('amount').notNull(),
    currency: text('currency', { enum: CURRENCIES }).notNull().default('AED'),
    fxRate: integer('fx_rate'),
    amountBase: integer('amount_base').notNull(),
    paymentStatus: text('payment_status', { enum: PAYMENT_STATUSES }).notNull().default('PENDING'),
    paidOn: timestamp('paid_on', { withTimezone: true }),
    /**
     * The Xero invoice for this charge.
     *
     * Its own, not the loan's: a loan running six months is six charges
     * and six invoices, so the reference on the loan cannot stand for any
     * one of them.
     */
    invoiceNo: text('invoice_no'),
    /** Which Xero import last accounted for this charge, if any. */
    xeroSeenImportId: text('xero_seen_import_id'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedById: text('voided_by_id').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    voidReason: text('void_reason'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    loanIdx: index('buyback_charges_loan_idx').on(t.buybackId, t.dueOn),
    dueIdx: index('buyback_charges_due_idx').on(t.dueOn),
  }),
)

/**
 * A buy-back going round again.
 *
 * The billing never needed this — a month open is a month earned, and the
 * charges raise themselves. What needed it is the agreement: the
 * conversation where the customer says they will take another month. With
 * nowhere to put that, a loan simply ran past the date it was due to be
 * redeemed and the screen said nothing about it.
 */
export const buybackRenewals = pgTable(
  'buyback_renewals',
  {
    id: text('id').primaryKey(),
    buybackId: text('buyback_id').notNull()
      .references((): AnyPgColumn => buybacks.id, { onDelete: 'cascade' }),
    /** When they agreed, which is not always when somebody typed it in. */
    agreedOn: timestamp('agreed_on', { withTimezone: true }).notNull().defaultNow(),
    previousDueOn: timestamp('previous_due_on', { withTimezone: true }),
    newDueOn: timestamp('new_due_on', { withTimezone: true }).notNull(),
    months: integer('months').notNull().default(1),
    /** The extension fee raised with it, where one was charged. */
    chargeId: text('charge_id')
      .references((): AnyPgColumn => buybackCharges.id, { onDelete: 'set null' }),
    note: text('note'),
    recordedById: text('recorded_by_id').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ loanIdx: index('buyback_renewals_loan_idx').on(t.buybackId, t.agreedOn) }),
)

export const overheads = pgTable(
  'overheads',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    category: text('category').$type<OverheadCategory>().notNull().default('OTHER'),
    /**
     * Base minor units per occurrence, not per month.
     *
     * A rent billed quarterly is stored as the quarter's figure and the
     * report divides it down; storing a third of it would lose the number
     * anybody could check against the invoice.
     */
    amount: integer('amount').notNull(),
    cadence: text('cadence').$type<OverheadCadence>().notNull().default('MONTHLY'),
    /**
     * The months this cost actually applies to.
     *
     * Without them, adding the rent today would rewrite every month of
     * history, and a cost that stopped in March would go on being charged
     * in October.
     */
    startsOn: date('starts_on').notNull(),
    endsOn: date('ends_on'),
    notes: text('notes'),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    activeIdx: index('overheads_active_idx').on(t.isActive),
    periodIdx: index('overheads_period_idx').on(t.startsOn, t.endsOn),
  }),
)

export type Overhead = typeof overheads.$inferSelect
export type NewOverhead = typeof overheads.$inferInsert
export type UserPreference = typeof userPreferences.$inferSelect
export type Location = typeof locations.$inferSelect
export type NewLocation = typeof locations.$inferInsert
export type Supplier = typeof suppliers.$inferSelect
export type NewSupplier = typeof suppliers.$inferInsert
export type Brand = typeof brands.$inferSelect
export type Watch = typeof watches.$inferSelect
export type NewWatch = typeof watches.$inferInsert
export type WatchImage = typeof watchImages.$inferSelect
export type Sale = typeof sales.$inferSelect
export type NewSale = typeof sales.$inferInsert
export type StockMovement = typeof stockMovements.$inferSelect
export type AuditLog = typeof auditLogs.$inferSelect
export type Notification = typeof notifications.$inferSelect
export type AppSetting = typeof appSettings.$inferSelect
export type FxRate = typeof fxRates.$inferSelect
export type Customer = typeof customers.$inferSelect
export type NewCustomer = typeof customers.$inferInsert
export type SupplierContact = typeof supplierContacts.$inferSelect
export type Deal = typeof deals.$inferSelect
export type NewDeal = typeof deals.$inferInsert
export type Offer = typeof offers.$inferSelect
export type WatchRequest = typeof watchRequests.$inferSelect
export type NewWatchRequest = typeof watchRequests.$inferInsert
export type RequestEnquiry = typeof requestEnquiries.$inferSelect
export type Activity = typeof activities.$inferSelect
export type NewActivity = typeof activities.$inferInsert
export type Task = typeof tasks.$inferSelect
export type NewTask = typeof tasks.$inferInsert
export type Tag = typeof tags.$inferSelect

/* ================= USDT wallets ================= */

/**
 * A wallet of ours, as an address.
 *
 * Alex: "we need an inovative way to utilise AI and our USDT wallet addresses
 * the record all transactions."
 *
 * Nothing here is a key and nothing here can spend. An address is public —
 * the whole chain can read it already — and reading it is all this does. The
 * reason to hold them is that the chain is better evidence than an invoice:
 * it cannot be edited after the fact, and every payment is on it whether or
 * not anybody wrote it down.
 */
export const wallets = pgTable(
  'wallets',
  {
    id: text('id').primaryKey(),
    label: text('label').notNull(),
    chain: text('chain', { enum: WALLET_CHAINS }).notNull(),
    /**
     * As the chain writes it.
     *
     * TRON is case-sensitive base58. Ethereum is stored lower-cased, because
     * the same address arrives in four capitalisations and they are one
     * wallet — which is a bug nobody finds until a payment goes unmatched.
     */
    address: text('address').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    notes: text('notes'),
    /** How far back the first scan looks, so an old wallet is not re-read whole. */
    watchFrom: timestamp('watch_from', { withTimezone: true }),
    createdById: text('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => ({
    addressIdx: uniqueIndex('wallets_address_idx').on(t.chain, t.address)
      .where(sql`deleted_at IS NULL`),
  }),
)

/** One run against the explorers, so a batch can be reviewed as a batch. */
export const walletScans = pgTable(
  'wallet_scans',
  {
    id: text('id').primaryKey(),
    /** Null means every active wallet, which is the ordinary case. */
    walletId: text('wallet_id').references(() => wallets.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('RUNNING'),
    found: integer('found').notNull().default(0),
    added: integer('added').notNull().default(0),
    error: text('error'),
    actorId: text('actor_id').references(() => users.id, { onDelete: 'set null' }),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => ({ recentIdx: index('wallet_scans_recent_idx').on(t.startedAt) }),
)

/** One transfer of one token, as the chain has it. */
export const walletTransfers = pgTable(
  'wallet_transfers',
  {
    id: text('id').primaryKey(),
    walletId: text('wallet_id').notNull().references(() => wallets.id, { onDelete: 'cascade' }),
    chain: text('chain', { enum: WALLET_CHAINS }).notNull(),
    txHash: text('tx_hash').notNull(),
    /** Where an explorer gives one. Neither of ours does — see the index below. */
    logIndex: integer('log_index').notNull().default(0),
    direction: text('direction', { enum: TRANSFER_DIRECTIONS }).notNull(),
    counterparty: text('counterparty').notNull(),
    /**
     * The integer the chain stores, as text.
     *
     * Up to 256 bits, which no JavaScript number holds — and rounding
     * somebody's payment on the way into the database is not a thing to do
     * casually. The usable figure is derived from it once, below.
     */
    amountRaw: text('amount_raw').notNull(),
    /** The same figure in cents, USDT being a six-decimal dollar. */
    amountUsd: integer('amount_usd').notNull(),
    tokenSymbol: text('token_symbol').notNull().default('USDT'),
    contract: text('contract').notNull(),
    blockTime: timestamp('block_time', { withTimezone: true }).notNull(),
    scanId: text('scan_id').references(() => walletScans.id, { onDelete: 'set null' }),
    /**
     * Everything the explorer said, kept whole.
     *
     * A field nothing reads today is the field somebody needs when a payment
     * is disputed a year from now.
     */
    raw: jsonb('raw').$type<Record<string, unknown>>().notNull().default({}),
    /** Set when this one is not ours to reconcile: our own transfer, a gas top-up, a test. */
    ignoredAt: timestamp('ignored_at', { withTimezone: true }),
    ignoredById: text('ignored_by_id').references(() => users.id, { onDelete: 'set null' }),
    ignoreReason: text('ignore_reason'),
    createdAt: createdAt(),
  },
  (t) => ({
    /*
     * What makes two rows the same transfer.
     *
     * The obvious key is the hash and the log index, and neither explorer
     * returns a log index: both give one row per transfer carrying the
     * transaction's hash and nothing to tell two transfers inside one
     * transaction apart. So the identity is what the row says — who paid
     * whom, how much, in which transaction — which makes a re-scan idempotent
     * where a position in a page of results would duplicate a payment every
     * time a page boundary moved.
     */
    identityIdx: uniqueIndex('wallet_transfers_identity_idx')
      .on(t.chain, t.txHash, t.direction, t.counterparty, t.amountRaw),
    timeIdx: index('wallet_transfers_time_idx').on(t.blockTime),
    walletIdx: index('wallet_transfers_wallet_idx').on(t.walletId, t.blockTime),
  }),
)

/**
 * What a transfer paid for.
 *
 * A row per pairing rather than a column on either side, because neither
 * direction is one-to-one: one payment settles two invoices often enough,
 * and one invoice is routinely paid in three transfers over a week.
 */
export const walletLinks = pgTable(
  'wallet_links',
  {
    id: text('id').primaryKey(),
    transferId: text('transfer_id').notNull()
      .references(() => walletTransfers.id, { onDelete: 'cascade' }),
    /** Exactly one of these, which a check constraint enforces. */
    saleId: text('sale_id').references(() => sales.id, { onDelete: 'cascade' }),
    brokerageId: text('brokerage_id').references(() => brokerages.id, { onDelete: 'cascade' }),
    /** This record's share of the transfer, in cents. */
    amountUsd: integer('amount_usd').notNull(),
    /**
     * Who thought of it, kept after approval.
     *
     * "The model suggested this and somebody agreed" is a different fact
     * from "somebody typed it in", and the difference is the first thing
     * worth knowing when a reconciliation turns out to be wrong.
     */
    basis: text('basis', { enum: LINK_BASES }).notNull().default('RULE'),
    confidence: integer('confidence').notNull().default(0),
    reason: text('reason'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvedById: text('approved_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => ({
    transferIdx: index('wallet_links_transfer_idx').on(t.transferId),
    saleIdx: index('wallet_links_sale_idx').on(t.saleId),
    brokerageIdx: index('wallet_links_brokerage_idx').on(t.brokerageId),
  }),
)

/**
 * A counterparty we have seen before.
 *
 * The second payment from the same address is the easiest match in the
 * system, and the chain gives it away: an address that paid invoice 1727 in
 * March is almost certainly the same customer in June. Learned when somebody
 * approves a link rather than typed in by hand.
 */
export const walletCounterparties = pgTable(
  'wallet_counterparties',
  {
    id: text('id').primaryKey(),
    chain: text('chain', { enum: WALLET_CHAINS }).notNull(),
    address: text('address').notNull(),
    customerId: text('customer_id')
      .references((): AnyPgColumn => customers.id, { onDelete: 'set null' }),
    partnerId: text('partner_id')
      .references((): AnyPgColumn => partners.id, { onDelete: 'set null' }),
    label: text('label'),
    note: text('note'),
    firstSeen: timestamp('first_seen', { withTimezone: true }).notNull().defaultNow(),
    lastSeen: timestamp('last_seen', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({
    addressIdx: uniqueIndex('wallet_counterparties_address_idx').on(t.chain, t.address),
  }),
)

/* ================= Xero reconciliation ================= */

/**
 * The sales ledger against the accounts.
 *
 * Alex: "We reconciled 14 sales against 12 Xero invoices by hand today and
 * 11 of them had at least one error."
 *
 * Xero is the source of truth for the invoice number, the invoice date, the
 * customer name, the amount, the currency and the payment status. This
 * system owns everything else, and nothing in the reconcile path writes
 * cost, sold-by, stock number or notes.
 */
export const xeroImports = pgTable(
  'xero_imports',
  {
    id: text('id').primaryKey(),
    fileName: text('file_name').notNull(),
    baseCurrency: text('base_currency', { enum: CURRENCIES }).notNull().default('AED'),
    invoiceCount: integer('invoice_count').notNull().default(0),
    /** Rows carrying no invoice number: totals, separators, notes. */
    skippedRows: integer('skipped_rows').notNull().default(0),
    /**
     * The first and last invoice date in the file.
     *
     * So "missing from the last import" can be asked of the sales that
     * import was meant to account for, rather than of the whole book.
     */
    coversFrom: timestamp('covers_from', { withTimezone: true }),
    coversTo: timestamp('covers_to', { withTimezone: true }),
    importedById: text('imported_by_id').notNull().references(() => users.id),
    /** Null until somebody approves it. Nothing writes until approved. */
    appliedAt: timestamp('applied_at', { withTimezone: true }),
    appliedById: text('applied_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({ recentIdx: index('xero_imports_recent_idx').on(t.createdAt) }),
)

/** One line of a Xero invoice, as the export stated it. */
export interface XeroInvoiceLine {
  description: string
  amount: number | null
  quantity: number | null
}

export const xeroInvoices = pgTable(
  'xero_invoices',
  {
    id: text('id').primaryKey(),
    importId: text('import_id').notNull()
      .references(() => xeroImports.id, { onDelete: 'cascade' }),
    invoiceNo: text('invoice_no').notNull(),
    contactName: text('contact_name').notNull().default(''),
    invoiceDate: timestamp('invoice_date', { withTimezone: true }),
    dueDate: timestamp('due_date', { withTimezone: true }),
    currency: text('currency', { enum: CURRENCIES }).notNull().default('AED'),
    /** The total in the invoice's own currency, in minor units. */
    total: integer('total').notNull().default(0),
    /**
     * The rate this invoice is read in base at.
     *
     * On the row rather than looked up, because Alex asked for it to be
     * "shown and editable per invoice" — a rate somebody corrected has to
     * survive the next page load.
     */
    fxRate: integer('fx_rate'),
    /** Xero's own word, not ours. */
    status: text('status').notNull().default('DRAFT'),
    reference: text('reference').notNull().default(''),
    lines: jsonb('lines').$type<XeroInvoiceLine[]>().notNull().default([]),
    sourceRows: jsonb('source_rows').$type<number[]>().notNull().default([]),
    /** SALE, BUYBACK or NOT_A_SALE, once the user has said which. */
    bucket: text('bucket').notNull().default('SALE'),
    createdAt: createdAt(),
  },
  (t) => ({
    importIdx: index('xero_invoices_import_idx').on(t.importId),
    numberIdx: index('xero_invoices_number_idx').on(t.invoiceNo),
  }),
)

export const xeroLinks = pgTable(
  'xero_links',
  {
    id: text('id').primaryKey(),
    importId: text('import_id').notNull()
      .references(() => xeroImports.id, { onDelete: 'cascade' }),
    xeroInvoiceId: text('xero_invoice_id').notNull()
      .references(() => xeroInvoices.id, { onDelete: 'cascade' }),
    /**
     * What it points at. Exactly one of the three is set, which a check
     * constraint enforces rather than leaving to this file to remember.
     *
     * Three typed columns rather than one untyped id, so the database
     * still knows the link points at something real and still cleans up
     * after a deleted row.
     */
    kind: text('kind').notNull().default('SALE'),
    saleId: text('sale_id').references(() => sales.id, { onDelete: 'cascade' }),
    brokerageId: text('brokerage_id').references(() => brokerages.id, { onDelete: 'cascade' }),
    buybackChargeId: text('buyback_charge_id')
      .references(() => buybackCharges.id, { onDelete: 'cascade' }),
    /** invoice | stock | fuzzy | probable | manual — how much to trust it. */
    tier: text('tier').notNull(),
    /** This sale's share of the invoice, in the invoice's minor units. */
    allocated: integer('allocated').notNull().default(0),
    /** Null until the user decides. */
    approved: boolean('approved'),
    createdAt: createdAt(),
  },
  (t) => ({ invoiceIdx: index('xero_links_invoice_idx').on(t.xeroInvoiceId) }),
)

/**
 * An invoice that outlives the file it arrived in.
 *
 * Alex: "it shows every single reconciliation every single time rather than
 * hiding ones that have already been reconciled."
 *
 * Every other table here hangs off the import — `xero_invoices` and
 * `xero_links` both carry `importId` and cascade with it — so there was
 * nowhere to record that an invoice had been dealt with, only that it
 * appeared in a file. One row per invoice rather than per sighting is what
 * lets the worklist get shorter.
 *
 * See `src/lib/xero-snapshot.ts` for the comparison this table feeds.
 */
export const xeroInvoiceState = pgTable(
  'xero_invoice_state',
  {
    id: text('id').primaryKey(),
    /** The number, upper-cased and stripped: INV-77, inv 77 and INV77 are one. */
    invoiceKey: text('invoice_key').notNull(),
    /** Xero's own id, once there is a connection to learn it from. */
    xeroGuid: text('xero_guid'),
    /** Null while there is still a question about this invoice. */
    settledAt: timestamp('settled_at', { withTimezone: true }),
    settledById: text('settled_by_id').references(() => users.id, { onDelete: 'set null' }),
    /** APPLIED, ACCEPTED, NOT_A_SALE or MANUAL — why it stopped being a question. */
    settledReason: text('settled_reason'),
    /**
     * The figures as they stood when it was settled.
     *
     * A snapshot, not a hash: the question on the next import is not "did
     * this change" but "what changed", and a total that moved from 183,621
     * to 180,000 has to be able to say so.
     */
    settledSnapshot: jsonb('settled_snapshot').$type<XeroSnapshot | null>(),
    lastSeenImportId: text('last_seen_import_id')
      .references(() => xeroImports.id, { onDelete: 'set null' }),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({
    keyIdx: uniqueIndex('xero_invoice_state_key_idx').on(t.invoiceKey),
  }),
)

/**
 * What we call somebody, against what Xero calls them.
 *
 * "Henry Fisher" and "Sweepings Hands" share no letters at all, which is
 * why no amount of fuzzy matching replaces this table.
 */
export const customerAliases = pgTable(
  'customer_aliases',
  {
    id: text('id').primaryKey(),
    systemName: text('system_name').notNull(),
    xeroName: text('xero_name').notNull(),
    /** Normalised on write so a lookup need not lower-case the table. */
    xeroKey: text('xero_key').notNull(),
    customerId: text('customer_id')
      .references((): AnyPgColumn => customers.id, { onDelete: 'set null' }),
    approvedById: text('approved_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => ({ keyIdx: uniqueIndex('customer_aliases_key_idx').on(t.xeroKey) }),
)

/**
 * A link we hand the trade, so they can see what we have.
 *
 * Alex: "Create a catalogue link that shows all the watches except in
 * transit & hong kong to show traders what we have with filtering and no
 * pricing."
 *
 * Several rather than one. A single standing URL cannot be withdrawn from
 * one dealer without being withdrawn from all of them, and the first thing
 * wanted after sending a link to one WhatsApp group is a different link for
 * the next. Each carries a label so that a revoked token can be named.
 *
 * Distinct from a reseller's trade room, which is a reseller's own shop with
 * their branding and their passphrase on it. This is ours, it has no
 * passphrase, and the token is the whole of the secret.
 */
export const catalogueLinks = pgTable(
  'catalogue_links',
  {
    id: text('id').primaryKey(),
    /** Who it was made for, in our own words: "Dubai dealers". */
    label: text('label').notNull(),
    /** The credential in the URL. Long, random, and revocable on its own. */
    token: text('token').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    /**
     * Whether this link offers the trade shots behind the tap.
     *
     * Off by default. A trade shot is a record picture, taken on whatever
     * surface was to hand and often with the papers in frame, and a link
     * that may be forwarded is the wrong home for it until somebody decides
     * otherwise.
     */
    showTradePhotos: boolean('show_trade_photos').notNull().default(false),
    /** Proof of life, so a link nobody opens can be recognised as spent. */
    lastViewedAt: timestamp('last_viewed_at', { withTimezone: true }),
    viewCount: integer('view_count').notNull().default(0),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdById: text('created_by_id').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => ({
    tokenIdx: uniqueIndex('catalogue_links_token_idx').on(t.token),
    activeIdx: index('catalogue_links_active_idx').on(t.isActive),
  }),
)

export type CatalogueLink = typeof catalogueLinks.$inferSelect

export type XeroImport = typeof xeroImports.$inferSelect
export type NewXeroImport = typeof xeroImports.$inferInsert
export type XeroInvoiceRow = typeof xeroInvoices.$inferSelect
export type NewXeroInvoiceRow = typeof xeroInvoices.$inferInsert
export type XeroLink = typeof xeroLinks.$inferSelect
export type NewXeroLink = typeof xeroLinks.$inferInsert
/**
 * A watch bought from the person who owned it.
 *
 * Stock has arrived two ways until now: a trade invoice read by
 * `invoice-service`, and a defaulted buy-back. Neither fits a private
 * seller walking in with a watch, because there is no invoice to read —
 * WE write it. A self-billing invoice, issued on the seller's behalf, is
 * why this needs a record of its own rather than a note on the watch.
 *
 * What has to survive an audit years later is not the watch, which is in
 * `watches` either way. It is the evidence that the business bought it
 * legitimately from a named individual at a stated price.
 */
export const watchPurchases = pgTable(
  'watch_purchases',
  {
    id: text('id').primaryKey(),
    /**
     * The number on the document, as the customer's copy shows it.
     *
     * Issued in sequence and editable, because the business is already at
     * 80 on a sequence this system did not write — a run of Word documents
     * in a folder. Insisting on starting at 1 would leave two sequences
     * both claiming to be the purchase ledger.
     */
    invoiceNo: text('invoice_no').notNull(),
    invoiceDate: timestamp('invoice_date', { withTimezone: true }).notNull(),
    /**
     * Who sold it.
     *
     * Their address, contact details and identity document live on the CRM
     * record and are deliberately not copied here: one of the two would go
     * stale and nobody would know which.
     */
    customerId: text('customer_id').notNull().references((): AnyPgColumn => customers.id),
    /**
     * The same person, as the stock book files them.
     *
     * `watches.supplierId` is NOT NULL and means "where this watch came
     * from". A private seller is the supplier of that watch in every sense
     * the book means it — the reasoning a defaulted buy-back already uses.
     */
    supplierId: text('supplier_id').notNull().references((): AnyPgColumn => suppliers.id),
    /**
     * Whether the seller is a person or a business.
     *
     * A company has a trade licence rather than an Emirates ID, usually
     * invoices us rather than being self-billed, and may charge VAT that
     * is recoverable — which the margin-scheme wording on the face of a
     * self-billed invoice would flatly contradict.
     */
    sellerKind: text('seller_kind', { enum: SELLER_KINDS }).notNull().default('INDIVIDUAL'),
    companyName: text('company_name'),
    tradeLicence: text('trade_licence'),
    /** Their TRN, where they are registered for VAT. */
    taxNumber: text('tax_number'),
    /**
     * Whether WE wrote the invoice.
     *
     * A private seller has nothing to invoice us on, so we self-bill. A
     * company usually sends its own, and issuing a second document for
     * one transaction is how a purchase ends up counted twice.
     */
    selfBilled: boolean('self_billed').notNull().default(true),
    /** Their number, when the document is theirs rather than ours. */
    supplierInvoiceNo: text('supplier_invoice_no'),
    /** The TOTAL, as agreed and in base minor units. Lines carry the parts. */
    amount: integer('amount').notNull(),
    currency: text('currency', { enum: CURRENCIES }).notNull().default('AED'),
    fxRate: integer('fx_rate'),
    amountBase: integer('amount_base').notNull(),
    paymentMethod: text('payment_method', { enum: PAYMENT_METHODS }).notNull(),
    /**
     * Where the money was sent, when it was sent anywhere.
     *
     * Printed on the customer's copy, because the seller needs to see the
     * account their money is going to. Null for cash and for USDT.
     */
    bankAccountName: text('bank_account_name'),
    bankName: text('bank_name'),
    bankAccountNumber: text('bank_account_number'),
    bankIban: text('bank_iban'),
    bankSwift: text('bank_swift'),
    /**
     * Margin, in practice always: a watch bought from a private individual
     * carries no reclaimable input VAT, and the invoice says so in as many
     * words. A column rather than a constant so it can be compared against
     * the watch's own, which is the one the reports read.
     */
    vatScheme: text('vat_scheme', { enum: VAT_SCHEMES }).notNull().default('MARGIN'),
    notes: text('notes'),
    createdById: text('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => ({
    invoiceNoIdx: uniqueIndex('watch_purchases_invoice_no_idx').on(t.invoiceNo),
    customerIdx: index('watch_purchases_customer_idx').on(t.customerId),
    dateIdx: index('watch_purchases_date_idx').on(t.invoiceDate),
  }),
)

/**
 * The watches on one purchase.
 *
 * Alex: "if we're buying multiple watches not just 1", and "a price per
 * watch". Two watches on one invoice are rarely worth the same, and a
 * total divided evenly is an invented figure that then follows each of
 * them through every margin the business reports.
 */
export const watchPurchaseLines = pgTable(
  'watch_purchase_lines',
  {
    id: text('id').primaryKey(),
    purchaseId: text('purchase_id').notNull()
      .references((): AnyPgColumn => watchPurchases.id, { onDelete: 'cascade' }),
    watchId: text('watch_id').notNull().references((): AnyPgColumn => watches.id),
    amount: integer('amount').notNull(),
    amountBase: integer('amount_base').notNull(),
    /** The order they are listed, so a reissued invoice reads the same. */
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => ({
    // A watch is bought once.
    watchIdx: uniqueIndex('watch_purchase_lines_watch_idx').on(t.watchId),
    purchaseIdx: index('watch_purchase_lines_purchase_idx').on(t.purchaseId, t.sortOrder),
  }),
)

export type WatchPurchase = typeof watchPurchases.$inferSelect
export type NewWatchPurchase = typeof watchPurchases.$inferInsert
export type WatchPurchaseLine = typeof watchPurchaseLines.$inferSelect

export type CustomerAlias = typeof customerAliases.$inferSelect
