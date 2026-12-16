-- Proxies are chosen by label (config `website.proxy.label`, CLI `proxy test <label>`).
SET search_path = sourcing, public;

CREATE UNIQUE INDEX proxy_label_key ON proxy (label);
