-- Search results kept across runs (smart-search v2, bước 1.7): the same query (engine, location,
-- language, depth, exact keyword) within `sources.reuse.serp_days` is answered from here instead of
-- paying DataForSEO again. Only successful answers are stored; the query that paid is kept for audit.
SET search_path = sourcing, public;

CREATE TABLE serp_cache (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source         text NOT NULL,
  location_code  integer NOT NULL,
  language_code  text NOT NULL,
  depth          integer NOT NULL,
  keyword_sha256 text NOT NULL,
  keyword        text NOT NULL,
  items          jsonb NOT NULL,
  cost_usd       numeric(10, 4) NOT NULL DEFAULT 0,  -- estimate of what the paid call cost (shown as saved)
  query_log_id   bigint REFERENCES query_log (id) ON DELETE SET NULL,
  fetched_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, location_code, language_code, depth, keyword_sha256)
);
CREATE INDEX serp_cache_fetched_at ON serp_cache (fetched_at);
