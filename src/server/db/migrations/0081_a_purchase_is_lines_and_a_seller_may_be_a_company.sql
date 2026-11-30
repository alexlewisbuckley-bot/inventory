-- A purchase is lines, and the seller may be a company.
--
-- Two things the first cut got wrong, both of them by assuming the
-- simplest case was the only one.
--
-- "One watch per purchase: a private seller with two watches is two
-- invoices, which is how the paperwork already works." That was a guess
-- about somebody else's paperwork, and it was wrong. The attached invoice
-- has a DESCRIPTION block with a Net Amount under it — a layout that has
-- been able to carry several lines all along.
--
-- And a private individual was assumed throughout, down to the VAT
-- treatment being hardcoded to the margin scheme. A company has a trade
-- licence rather than an Emirates ID, usually invoices us rather than
-- being self-billed, and — the expensive part — may charge VAT that is
-- recoverable, which "sold under the VAT secondhand margin scheme" on the
-- face of the document would flatly contradict.

-- ---------------------------------------------------------------------
-- The lines.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS watch_purchase_lines (
  id            text PRIMARY KEY,
  purchase_id   text NOT NULL REFERENCES watch_purchases(id) ON DELETE CASCADE,
  watch_id      text NOT NULL REFERENCES watches(id),

  /*
   * What this watch cost, as agreed and in base.
   *
   * Per line rather than split from a total. Alex: "A price per watch."
   * Two watches on one invoice are rarely worth the same, and a cost
   * divided evenly is an invented figure that then follows each of them
   * through every margin the business reports.
   */
  amount        integer NOT NULL,
  amount_base   integer NOT NULL,

  -- The order they are listed on the document, so a reissued invoice
  -- reads the same as the one the seller is holding.
  sort_order    integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- A watch is bought once. The same watch on two purchases would double
-- the cost side of every figure it appears in.
CREATE UNIQUE INDEX IF NOT EXISTS watch_purchase_lines_watch_idx
  ON watch_purchase_lines (watch_id);

CREATE INDEX IF NOT EXISTS watch_purchase_lines_purchase_idx
  ON watch_purchase_lines (purchase_id, sort_order);

-- ---------------------------------------------------------------------
-- Carry the one-watch purchases across before the column goes.
-- ---------------------------------------------------------------------
INSERT INTO watch_purchase_lines (id, purchase_id, watch_id, amount, amount_base, sort_order)
SELECT
  'wpl_' || substr(md5(random()::text || p.id), 1, 20),
  p.id, p.watch_id, p.amount, p.amount_base, 0
FROM watch_purchases p
WHERE p.watch_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM watch_purchase_lines l WHERE l.purchase_id = p.id);

DROP INDEX IF EXISTS watch_purchases_watch_idx;
ALTER TABLE watch_purchases DROP COLUMN IF EXISTS watch_id;

-- ---------------------------------------------------------------------
-- Who we are buying from.
-- ---------------------------------------------------------------------
ALTER TABLE watch_purchases
  -- INDIVIDUAL or COMPANY. Defaulted to the case that existed before, so
  -- every row already written keeps meaning what it meant.
  ADD COLUMN IF NOT EXISTS seller_kind   text NOT NULL DEFAULT 'INDIVIDUAL',
  -- A company trades under a name, not a first and last one.
  ADD COLUMN IF NOT EXISTS company_name  text,
  -- The trade licence number, and the TRN if they are registered for VAT.
  ADD COLUMN IF NOT EXISTS trade_licence text,
  ADD COLUMN IF NOT EXISTS tax_number    text,
  /*
   * Whether WE wrote the invoice.
   *
   * Alex: "Either, case by case." A private seller has nothing to invoice
   * us on, so we self-bill. A company usually sends its own invoice, and
   * issuing a second document for the same transaction is how one
   * purchase ends up counted twice. True for everything recorded so far,
   * because everything recorded so far was self-billed.
   */
  ADD COLUMN IF NOT EXISTS self_billed   boolean NOT NULL DEFAULT true;

-- Their own invoice number, when the document is theirs rather than ours.
-- Kept apart from `invoice_no`, which is this business's own sequence:
-- one of them is ours to issue and the other is theirs to quote.
ALTER TABLE watch_purchases
  ADD COLUMN IF NOT EXISTS supplier_invoice_no text;

/*
 * The invoice number is ours only when we wrote it.
 *
 * The unique index covered every row; a purchase we did not self-bill has
 * no number of ours and must not take one, nor collide with another
 * purchase that has none. Rebuilt to cover the self-billed rows only.
 */
DROP INDEX IF EXISTS watch_purchases_invoice_no_idx;
CREATE UNIQUE INDEX IF NOT EXISTS watch_purchases_invoice_no_idx
  ON watch_purchases (invoice_no) WHERE deleted_at IS NULL AND self_billed;

CREATE INDEX IF NOT EXISTS watch_purchases_seller_kind_idx
  ON watch_purchases (seller_kind) WHERE deleted_at IS NULL;
