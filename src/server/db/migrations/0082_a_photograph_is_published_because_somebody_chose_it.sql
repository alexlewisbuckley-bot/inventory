-- A photograph goes on the website because somebody chose it, not because
-- of what it contains.
--
-- Alex, with a storefront page showing a phone snap of a watch sitting in
-- its box beside its warranty card and a handwritten note: "please make
-- sure these images scanned dont make themselves shown on website at any
-- costs this is private confidential images used for scanning information
-- that public should never see."
--
-- Seven different queries decide what the public may fetch, and every one
-- of them asks the same question: is this image `kind = 'WATCH'`? That
-- was a reasonable rule when the only way an image arrived was somebody
-- adding it to a watch's gallery. It stopped being one when photographs
-- started arriving to be read — a tray on a desk, an Emirates ID, a
-- guarantee card held next to the piece it belongs to.
--
-- The flaw is not that the classification is wrong. It is that a scanning
-- photograph genuinely does contain a watch, so it is classified WATCH,
-- correctly, and published. No improvement to the classifier can fix
-- that, because the question the gate asks — what is in this picture? —
-- is the wrong question. The right one is whether anybody ever chose to
-- publish it.
--
-- So the fact is recorded instead. Where an image came from is something
-- the code always knew at the moment of writing and simply threw away.

ALTER TABLE watch_images
  ADD COLUMN origin TEXT NOT NULL DEFAULT 'UNKNOWN';

-- UNKNOWN, not UPLOAD, for everything already here.
--
-- There is no signal in the existing rows that separates a product shot
-- from a scan: both are `kind = 'WATCH'`, both were written by the same
-- code, often in the same second. Defaulting them to UPLOAD would be the
-- software asserting something it cannot know, about precisely the
-- images this change exists to protect.
--
-- So they are unknown, and unknown is not public. That takes photographs
-- off the trade catalogue and the partner portals until somebody confirms
-- them, which is the cost of "at any costs" — and the gallery has a
-- control to confirm a watch's photographs in one press.
--
-- It does not reach Shopify. The storefront holds its own copy of every
-- image it has already imported, by design, and nothing in this database
-- can withdraw it. Anything already published there has to be removed
-- there.

CREATE INDEX watch_images_origin_idx ON watch_images (origin);

COMMENT ON COLUMN watch_images.origin IS
  'UPLOAD: a person put this on the watch. SCAN: it arrived through a reading flow and is never public. UNKNOWN: it predates this column.';
