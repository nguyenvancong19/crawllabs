/** Everything a job needs, built once per process; tests build their own with loopback-friendly parts. */
import {
  ApifyClient, apifyConfiguration, apifyAdapters, type ISupplierDiscoverySource,
  createFetcher,
  createModelResolver,
  filePromptStore,
  LlmGateway,
  Notifier,
  RobotsCache,
  SecretBox,
  SecretStore,
  crawlerAddressPolicy,
  type BlobStore,
  type Fetcher,
  type NexscopeClient,
} from "@sourcinghub/infra";
import type { BudgetConfig, LlmConfig, NotifyConfig } from "@sourcinghub/core";
import type { Db } from "@sourcinghub/db";
import { DataForSeoClient } from "@sourcinghub/sources";
import { z } from "zod";

import type { Renderer } from "./render/renderer.ts";
import { proxyRoutes, type ProxyRoute } from "./proxy-routes.ts";
import { RunConfigCache } from "./run-config.ts";

export interface WorkerDeps {
  readonly apifyClient?: ApifyClient | null;
  readonly apifySources?: ReadonlyMap<string, ISupplierDiscoverySource>;
  readonly nexscopeClient?: (key: string) => Pick<NexscopeClient, "search">;
  readonly db: Db;
  readonly configs: RunConfigCache;
  readonly fetcher: Fetcher;
  readonly robots: RobotsCache;
  /** Fetcher + robots.txt through an approved proxy by label (`website.proxy`); null when unusable. */
  readonly proxyRoute?: (label: string) => Promise<ProxyRoute | null>;
  readonly blob: BlobStore;
  readonly spoolDir: string;
  readonly egress: string;
  /** DataForSEO client from the `dataforseo` secret (`{"login": "...", "password": "..."}`). */
  readonly dataForSeo: () => Promise<DataForSeoClient>;
  /** LLM gateway for the run's llm/budget config; null when no secret store is configured. */
  readonly llm: ((llm: LlmConfig, budget: BudgetConfig) => LlmGateway) | null;
  readonly renderer: Renderer | null;
  readonly random: () => number;
  /** Base URL of the web UI, for links in exports and notifications. */
  readonly publicBaseUrl: string;
  /** HMAC key for `signed` evidence links in exports; signed exports fail without it. */
  readonly evidenceLinkSecret: string | null;
  /** Encrypted provider secrets (browser host tokens…); null without SECRETS_KEK. */
  readonly secrets: SecretStore | null;
  /** Notifier for a run's notify config; null when no secret store is configured. */
  readonly notifier: ((notify: NotifyConfig) => Notifier) | null;
}

const dataForSeoSecret = z.object({ login: z.string().min(1), password: z.string().min(1) });

export interface ProductionDepsInput {
  readonly db: Db;
  readonly blob: BlobStore;
  readonly spoolDir: string;
  readonly egress: string;
  readonly egressPublicIps: readonly string[];
  readonly renderer: Renderer | null;
  readonly publicBaseUrl: string;
  readonly webhookInternalHosts: readonly string[];
  readonly env: NodeJS.ProcessEnv;
}

export function productionDeps(input: ProductionDepsInput): WorkerDeps {
  const fetcherOptions = { allowAddress: crawlerAddressPolicy(input.egressPublicIps) };
  const fetcher = createFetcher(fetcherOptions);
  const box = input.env.SECRETS_KEK ? SecretBox.fromEnv(input.env) : null;
  const secrets = box ? new SecretStore(input.db, box) : null;
  const apify = apifyConfiguration(input.env);
  return {
    apifyClient: apify ? new ApifyClient(apify) : null, apifySources: apifyAdapters(),
    db: input.db,
    configs: new RunConfigCache(input.db),
    fetcher,
    robots: new RobotsCache(fetcher, "SourcingBot"),
    proxyRoute: proxyRoutes(input.db, box, fetcherOptions),
    blob: input.blob,
    spoolDir: input.spoolDir,
    egress: input.egress,
    dataForSeo: async () => {
      if (!secrets) throw new Error("SECRETS_KEK is not set: cannot read the dataforseo secret");
      const raw = await secrets.require("dataforseo");
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        // Never echo the parser message: it quotes the beginning of the secret.
        throw new Error('dataforseo secret is malformed: expected {"login": "...", "password": "..."}');
      }
      const credentials = dataForSeoSecret.safeParse(parsed);
      if (!credentials.success) throw new Error('dataforseo secret is malformed: expected {"login": "...", "password": "..."}');
      return new DataForSeoClient(credentials.data);
    },
    llm: secrets
      ? (llm, budget) =>
          new LlmGateway({ db: input.db, llm, budget, prompts: filePromptStore(), resolveModel: createModelResolver(llm, secrets) })
      : null,
    renderer: input.renderer,
    random: Math.random,
    publicBaseUrl: input.publicBaseUrl,
    evidenceLinkSecret: input.env.EVIDENCE_LINK_SECRET || null,
    secrets,
    notifier: secrets
      ? (notify) => new Notifier(notify, secrets, { baseUrl: input.publicBaseUrl, internalWebhookHosts: input.webhookInternalHosts })
      : null,
  };
}
