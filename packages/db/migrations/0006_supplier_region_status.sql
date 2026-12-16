-- Where each supplier is relative to the run's target area (core rules.regionStatus): a supplier
-- proven to be elsewhere is listed apart ("Ngoài khu vực") instead of in the shortlist.
SET search_path = sourcing, public;

ALTER TABLE supplier_version
  ADD COLUMN region_status text NOT NULL DEFAULT 'unknown'
  CHECK (region_status IN ('match', 'outside', 'unknown'));
