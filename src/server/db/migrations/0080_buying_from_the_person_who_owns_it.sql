-- Buying a watch from the person who owns it.
--
-- Stock has arrived two ways until now: a trade invoice read by
-- invoice-service, and a defaulted buy-back. Neither fits a private seller
-- walking in with a watch. There is no invoice to read, because WE write it:
-- a self-billing invoice, issued on the seller's behalf, which is the whole
-- reason this needs a record of its own rather than a note on the watch.
--
-- What has to survive an audit years later is not the watch — that is in
-- `watches` either way — but the evidence that the business bought it
-- legitimately from a named individual at a stated price: who they are,
-- where they live, which document proved it, what they were paid and how.
-- That is the table.
CREATE TABLE IF NOT EXISTS watch_purchases (
  id                  text PRIMARY KEY,

  /*
   * The number on the document, as the customer's copy shows it.
   *
   * Issued in sequence and editable, because the business is already at 80
   * on a sequence this system did not write: a run of Word documents in a
   * folder. A system that insisted on starting at 1 would leave two
   * sequences claiming to be the purchase ledger.
   *
   * Unique, and the database holds that rather than the service
   * remembering to, because two purchases sharing an invoice number is a
   * question nobody can answer afterwards.
   */
  invoice_no          text NOT NULL,
  invoice_date        timestamptz NOT NULL,

  -- Who sold it. The CRM record carries their address, their contact
  -- details and their identity document, so none of that is copied here:
  -- one of them would go stale and nobody would know which.
  customer_id         text NOT NULL REFERENCES customers(id),

  /*
   * The same person, as the stock book files them.
   *
   * `watches.supplier_id` is NOT NULL and means "where this watch came
   * from". A private seller is the supplier of that watch in every sense
   * the book means it — the same reasoning a defaulted buy-back already
   * uses — so one is created or found for them and recorded here, so the
   * two records can never drift apart.
   */
  supplier_id         text NOT NULL REFERENCES suppliers(id),

  -- What was bought. One watch per purchase: a private seller with two
  -- watches is two invoices, which is how the paperwork already works.
  watch_id            text NOT NULL REFERENCES watches(id),

  /*
   * What was paid, in the currency it was agreed in, and again in base.
   *
   * The same triple the watch itself keeps, for the same reason: the
   * agreed figure is what the invoice must print, and the base figure is
   * what every report adds up. Storing only one of them means either the
   * invoice lies or the ledger does.
   */
  amount              integer NOT NULL,
  currency            text NOT NULL,
  fx_rate             integer,
  amount_base         integer NOT NULL,

  -- Cash, a transfer, or USDT.
  payment_method      text NOT NULL,

  /*
   * Where the money was sent, when it was sent anywhere.
   *
   * Only meaningful for a transfer, and printed on the customer's copy —
   * the attached invoice has this block because the seller needs to see
   * the account their money is going to. Null for cash and for USDT.
   */
  bank_account_name   text,
  bank_name           text,
  bank_account_number text,
  bank_iban           text,
  bank_swift          text,

  /*
   * Margin, in practice always.
   *
   * A watch bought from a private individual cannot carry reclaimable
   * input VAT, so it is a margin-scheme purchase and the invoice says so
   * in as many words. Kept as a column rather than a constant because the
   * scheme travels with the watch and the watch's own column is the one
   * the reports read — these two must agree, and a column that can be
   * compared is better than an assumption that cannot.
   */
  vat_scheme          text NOT NULL DEFAULT 'MARGIN',

  notes               text,
  created_by_id       text REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz
);

-- Two purchases cannot share an invoice number. Live rows only, so a
-- deleted mistake does not block reissuing the number it took.
CREATE UNIQUE INDEX IF NOT EXISTS watch_purchases_invoice_no_idx
  ON watch_purchases (invoice_no) WHERE deleted_at IS NULL;

-- One watch, one purchase. The same watch recorded as bought twice would
-- double the cost side of every margin figure it appears in.
CREATE UNIQUE INDEX IF NOT EXISTS watch_purchases_watch_idx
  ON watch_purchases (watch_id) WHERE deleted_at IS NULL;

-- "What have we bought from this person before" is the question a dealer
-- asks before agreeing a price on the second one.
CREATE INDEX IF NOT EXISTS watch_purchases_customer_idx
  ON watch_purchases (customer_id) WHERE deleted_at IS NULL;

-- The ledger, newest first, which is how the screen reads it.
CREATE INDEX IF NOT EXISTS watch_purchases_date_idx
  ON watch_purchases (invoice_date DESC) WHERE deleted_at IS NULL;
