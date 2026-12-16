-- Lead scoring (0010) added the risk level `check` (sources disagree: shown for someone to look at,
-- never penalised). Without it every recompute of a lead-scored run failed on this constraint.
SET search_path = sourcing, public;

ALTER TABLE risk_flag DROP CONSTRAINT risk_flag_level_check;
ALTER TABLE risk_flag ADD CONSTRAINT risk_flag_level_check CHECK (level IN ('critical', 'warning', 'check', 'note'));
