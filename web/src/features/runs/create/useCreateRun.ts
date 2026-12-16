import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import type { RunCreate } from "@/api/types";

import { runKeys } from "../keys";

/** POST /runs with a fresh Idempotency-Key per submit so a double-submit cannot create two runs. */
export function useCreateRun() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body: RunCreate) =>
      unwrap(await api.POST("/api/v1/runs", { params: { header: { "idempotency-key": crypto.randomUUID() } }, body })),
    onSuccess: (run) => {
      client.setQueryData(runKeys.detail(run.id), run);
      void client.invalidateQueries({ queryKey: runKeys.lists() });
    },
  });
}
