SET search_path = sourcing, public;
CREATE TABLE apify_request (
 query_log_id bigint PRIMARY KEY REFERENCES query_log(id) ON DELETE CASCADE,
 status text NOT NULL CHECK(status IN ('submitting','running','reading','applied','failed','uncertain')),
 actor_run_id text, dataset_id text, next_offset integer NOT NULL DEFAULT 0,
 result_count integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
