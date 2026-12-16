import { ApifyError, type ApifyClient } from "@sourcinghub/infra";
/** Accept only read methods: this recovery path cannot start a paid actor. */
export async function readExistingDataset(client: Pick<ApifyClient, "getRun" | "items">, actorRunId: string): Promise<{datasetId:string; rows:unknown[]; usageTotalUsd:number|null; startedAt:string|null}> {
  const external = await client.getRun(actorRunId);
  if (external.status !== "SUCCEEDED" || !external.defaultDatasetId) throw new ApifyError("REPLAY_RUN_NOT_SUCCEEDED");
  const rows: unknown[] = [];
  for (let offset=0; offset<5000; offset+=50) {
    const page=await client.items(external.defaultDatasetId,offset,50);
    rows.push(...page);
    if(page.length<50) return {datasetId:external.defaultDatasetId,rows,usageTotalUsd:external.usageTotalUsd??null,startedAt:external.startedAt??null};
  }
  throw new ApifyError("REPLAY_DATASET_EXCEEDS_5000");
}
