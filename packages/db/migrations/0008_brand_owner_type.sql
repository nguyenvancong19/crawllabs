-- Brand owners (雅诗兰黛(上海)商贸, 广州珂拉琪化妆品) are labelled apart from distributors.
SET search_path = sourcing, public;

ALTER TABLE supplier_version DROP CONSTRAINT supplier_version_supplier_type_check;
ALTER TABLE supplier_version ADD CONSTRAINT supplier_version_supplier_type_check
  CHECK (supplier_type IN ('wholesaler', 'distributor', 'trading', 'supply_chain', 'oem', 'retail', 'brand_owner', 'unrelated'));
