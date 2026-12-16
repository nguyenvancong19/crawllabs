/**
 * The run's target area. `city_key` is either a configured city (keywords.yaml `cities`, with its
 * aliases and phone area codes) or an administrative code from the region catalog: 44 (a province),
 * 4401 (a city) or 440106 (a district) — any place in mainland China without editing the config.
 */
import type { City, KeywordsConfig } from "./config.ts";
import { getRegion, regionPath, shortRegionName } from "./normalize/regions.ts";

const REGION_CODE = /^\d{2}(?:\d{2}){0,2}$/;

/** Configured cities may name their code; otherwise a numeric USCC admin prefix is one. */
function configuredRegion(city: City): string | null {
  const code = city.region_code ?? city.admin_prefix;
  return code && REGION_CODE.test(code) && getRegion(code) ? code : null;
}

function fromCatalog(code: string): City | null {
  const region = getRegion(code);
  if (!region || region.placeholder) return null;
  const path = regionPath(code);
  const short = shortRegionName(region.name);
  // A district is searched together with its city ("广州天河区"): district names repeat across China.
  const parent = region.level === 3 ? path.at(-2) : undefined;
  const city = parent ? shortRegionName(parent) : undefined;
  const name = city ? `${city}${region.name}` : short;
  return {
    name_cn: name,
    aliases: [...new Set([region.name, short])].filter((alias) => alias !== name),
    province: path[0] ?? null,
    admin_prefix: code,
    region_code: code,
    area_codes: [],
  };
}

export function isRegionCode(key: string): boolean {
  return REGION_CODE.test(key);
}

export function targetCity(cfg: KeywordsConfig, key: string): City | null {
  const configured = cfg.cities[key];
  if (configured) return { ...configured, region_code: configuredRegion(configured) };
  return REGION_CODE.test(key) ? fromCatalog(key) : null;
}

export function requireTargetCity(cfg: KeywordsConfig, key: string): City {
  const city = targetCity(cfg, key);
  if (!city) throw new Error(`Unknown city key: ${key}`);
  return city;
}

/** Name for labels: the Vietnamese name of a configured city, else the Chinese path. */
export function targetLabel(cfg: KeywordsConfig | null, key: string): string {
  const configured = cfg?.cities[key];
  if (configured) return configured.name_vi ?? configured.name_cn;
  return REGION_CODE.test(key) && getRegion(key) ? regionPath(key).join(" ") : key;
}
