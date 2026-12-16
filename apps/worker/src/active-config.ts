/**
 * Config of the active versions, for work that is not tied to one run's pinned versions: the
 * pre-delivery gate and upkeep jobs (session checks, notifications) always follow the latest config.
 */
import { keywordsConfigSchema, notifyConfigSchema, sourcesConfigSchema, type Alibaba1688Config, type KeywordsConfig, type NotifyConfig, type SerpFilterConfig } from "@sourcinghub/core";
import { activeConfigIds, loadConfigVersions, type ConfigKind, type Executor } from "@sourcinghub/db";

async function activeBody(db: Executor, kind: ConfigKind): Promise<unknown> {
  const id = (await activeConfigIds(db))[kind];
  const [version] = id === undefined ? [] : await loadConfigVersions(db, [id]);
  return version?.body ?? {};
}

/** The gate judges junk with the active search filter: it checks what is about to be sent. */
export async function activeSerpFilter(db: Executor): Promise<SerpFilterConfig> {
  return sourcesConfigSchema.parse(await activeBody(db, "sources")).website.serp_filter;
}

export async function activeSiteConfig(db: Executor): Promise<Alibaba1688Config> {
  return sourcesConfigSchema.parse(await activeBody(db, "sources")).alibaba1688;
}

export async function activeKeywords(db: Executor): Promise<KeywordsConfig> {
  return keywordsConfigSchema.parse(await activeBody(db, "keywords"));
}

export async function activeNotifyConfig(db: Executor): Promise<NotifyConfig> {
  return notifyConfigSchema.parse(await activeBody(db, "notify"));
}
