SET search_path = sourcing, public;
CREATE UNIQUE INDEX reference_list_active_owner ON reference_list (created_by) WHERE is_active;
DROP INDEX reference_list_one_active;
