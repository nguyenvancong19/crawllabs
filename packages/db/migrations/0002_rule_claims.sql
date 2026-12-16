-- Claims produced by deterministic rules (labels, JSON-LD, tel: links) carry extracted_by = 'rules'
-- (plan v2 Bước 5); the original CHECK only knew llm/dom/api/manual.
SET search_path = sourcing, public;

ALTER TABLE claim DROP CONSTRAINT claim_extracted_by_check;
ALTER TABLE claim ADD CONSTRAINT claim_extracted_by_check
    CHECK (extracted_by IN ('llm', 'dom', 'api', 'manual', 'rules'));
