-- An invoice that outlives the file it arrived in.
--
-- Alex: "it also shows every single reconciliation every single time rather
-- than hiding ones that have already been reconciled ... it should be much
-- easier to see what is needed at that time, it doesn't need to show every
-- single thing."
--
-- That is not a display fault, which is why hiding rows on the page would
-- not have fixed it. Every table here hangs off the import: `xero_invoices`
-- and `xero_links` both carry `import_id` and cascade with it, and the page
-- renders one file's review. There has never been anywhere to record that
-- INV-77 has been dealt with — only that it appeared in file X and that
-- file X was applied. Export an overlapping range and the whole month comes
-- back to be reviewed again, because nothing in the schema is able to say
-- otherwise.
--
-- So an invoice gets an identity of its own, independent of any file. One
-- row per invoice, not per sighting.
--
-- Keyed on the invoice number for now, normalised, because that is the only
-- stable identifier an export carries. Xero's own InvoiceID is the better
-- key and the column is here waiting for it: when the API connection lands,
-- the sync writes `xero_guid` and the key becomes that, without the history
-- in this table being thrown away.
CREATE TABLE IF NOT EXISTS xero_invoice_state (
  id                  text PRIMARY KEY,
  -- The invoice number, upper-cased with punctuation stripped, so INV-77,
  -- inv 77 and INV77 are one invoice rather than three.
  invoice_key         text NOT NULL,
  -- Xero's own id, once there is a connection to learn it from. Null until
  -- then, and unique when set.
  xero_guid           text,

  -- Null while there is still a question about this invoice.
  settled_at          timestamptz,
  settled_by_id       text REFERENCES users(id) ON DELETE SET NULL,
  -- Why it was settled: APPLIED (its differences were written), ACCEPTED
  -- (the difference was looked at and ours kept), NOT_A_SALE, or MANUAL.
  settled_reason      text,

  -- The figures as they stood when somebody settled it.
  --
  -- A snapshot rather than a hash, because the question on the next import
  -- is not "did this change" but "what changed": a total that moved from
  -- 183,621 to 180,000 has to be able to say so. Six fields, which are the
  -- six Xero owns.
  settled_snapshot    jsonb,

  -- The last time an import carried this invoice, for "when did we last
  -- hear about it" without reading every file again.
  last_seen_import_id text REFERENCES xero_imports(id) ON DELETE SET NULL,
  last_seen_at        timestamptz,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- One row per invoice is the whole point of the table, so the database
-- holds that rather than the service remembering to.
CREATE UNIQUE INDEX IF NOT EXISTS xero_invoice_state_key_idx
  ON xero_invoice_state (invoice_key);

CREATE UNIQUE INDEX IF NOT EXISTS xero_invoice_state_guid_idx
  ON xero_invoice_state (xero_guid) WHERE xero_guid IS NOT NULL;

-- The worklist's own question: what is still open.
CREATE INDEX IF NOT EXISTS xero_invoice_state_open_idx
  ON xero_invoice_state (settled_at) WHERE settled_at IS NULL;
