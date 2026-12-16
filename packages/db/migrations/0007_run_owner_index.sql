-- Run history is always filtered by its creator. Existing ownership remains unchanged.
CREATE INDEX IF NOT EXISTS ix_run_created_by_id ON run (created_by, id DESC);
