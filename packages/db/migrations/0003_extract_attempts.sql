-- Failed LLM extractions of a page are counted so a page that keeps failing is given up after a
-- few tries instead of holding the run open forever (review of plan v2 Bước 6).
SET search_path = sourcing, public;

ALTER TABLE extract_pending ADD COLUMN attempts integer NOT NULL DEFAULT 0;
