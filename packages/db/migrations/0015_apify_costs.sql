SET search_path = sourcing, public;
ALTER TABLE api_usage ADD COLUMN external_ref text;
CREATE UNIQUE INDEX api_usage_external_ref_uq ON api_usage(external_ref) WHERE external_ref IS NOT NULL;
ALTER TABLE apify_request ADD COLUMN cost_usd numeric(12,6),
 ADD COLUMN cost_status text NOT NULL DEFAULT 'pending' CHECK(cost_status IN ('pending','synced','unavailable','reused')),
 ADD COLUMN cost_checked_at timestamptz, ADD COLUMN cost_checks integer NOT NULL DEFAULT 0;
CREATE INDEX apify_request_actor_idx ON apify_request(actor_run_id);
