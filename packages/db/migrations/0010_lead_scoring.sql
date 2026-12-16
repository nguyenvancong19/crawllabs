-- Lead scoring (scoring schema_ver "2"): business-model tags, contact points with their owner,
-- priority group A–D and the next step, and contact completeness next to the potential score.
-- Snapshots scored with the legacy scoring leave every new column at its default / NULL.
SET search_path = sourcing, public;

ALTER TABLE supplier_version
  ADD COLUMN business_tags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN contacts jsonb,
  ADD COLUMN priority_group text CHECK (priority_group IN ('A', 'B', 'C', 'D')),
  ADD COLUMN follow_up text CHECK (follow_up IN ('need_contact', 'need_check', 'ready'));

ALTER TABLE score
  ADD COLUMN contact_total numeric(5, 2),
  ADD COLUMN contact_breakdown jsonb;
