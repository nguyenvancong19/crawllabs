-- Query packs (keywords.query_packs: Bên A's ready-made queries) are frozen with origin `pack`.
SET search_path = sourcing, public;

ALTER TABLE query_log DROP CONSTRAINT query_log_origin_check;
ALTER TABLE query_log ADD CONSTRAINT query_log_origin_check CHECK (origin IN ('template', 'llm', 'extra', 'pack', 'manual'));
