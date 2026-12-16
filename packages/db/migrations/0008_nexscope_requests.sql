-- Separate from DataForSEO api_usage/quota. No credentials or unfiltered upstream payloads.
SET search_path TO sourcing, public;
CREATE TABLE nexscope_request (
    id bigserial PRIMARY KEY,
    run_id bigint NOT NULL REFERENCES run(id) ON DELETE CASCADE,
    query_log_id bigint NOT NULL REFERENCES query_log(id) ON DELETE CASCADE,
    page integer NOT NULL CHECK (page BETWEEN 1 AND 20),
    credential_hash text NOT NULL,
    status text NOT NULL CHECK (status IN ('calling','received','applied','failed','uncertain')),
    reserved_credits numeric NOT NULL CHECK (reserved_credits >= 0),
    reported_credits numeric CHECK (reported_credits >= 0),
    payload jsonb,
    error_code text,
    created_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    UNIQUE(query_log_id, page)
);
CREATE INDEX nexscope_account_requests ON nexscope_request(credential_hash, created_at);
CREATE INDEX nexscope_run_requests ON nexscope_request(run_id);
