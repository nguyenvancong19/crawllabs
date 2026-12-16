import { useHasRole } from "@/auth/RequireRole";
import { getRouteApi, Link } from "@tanstack/react-router";
import { InfoIcon } from "lucide-react";

import { ErrorState, LoadingRows } from "@/components/common/QueryState";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useRunEvents } from "@/features/events/useRunEvents";
import { formatInt } from "@/lib/format";

import { ExportsTab } from "../results/ExportsTab";
import { QueryLogTab } from "../results/QueryLogTab";
import { SnapshotsTab } from "../results/SnapshotsTab";
import { SupplierSheet } from "../results/SupplierSheet";
import { SupplierTab } from "../results/SupplierTab";
import { RunHeader } from "./RunHeader";
import { RunProgressPanel } from "./RunProgressPanel";
import type { RunTab } from "./search";
import { useRun } from "./useRunDetail";

const routeApi = getRouteApi("/_auth/runs/$runId");

export function RunDetailPage() {
  const { runId: raw } = routeApi.useParams();
  const runId = Number(raw);
  const search = routeApi.useSearch();
  const navigate = routeApi.useNavigate();
  const admin = useHasRole("admin");
  const run = useRun(runId);
  const live = useRunEvents({ runId, enabled: Number.isInteger(runId) && run.isSuccess });

  if (run.isPending) return <LoadingRows rows={6} />;
  if (run.isError) return <ErrorState message={run.error.message} onRetry={() => void run.refetch()} />;

  const tab: RunTab = !admin && search.tab === "exports" ? "short" : search.tab ?? "short";
  const setTab = (next: string) => void navigate({ search: (prev) => ({ ...prev, tab: next as RunTab }), replace: true });
  const { progress } = run.data;

  return (
    <div className="space-y-6">
      <RunHeader run={run.data} live={live} />
      {run.data.reference_list_id === null && (
        <Alert>
          <InfoIcon aria-hidden />
          <AlertDescription>
            <p>
              Lần chạy này chưa đối chiếu với danh sách nhà cung cấp Bên A đã biết, nên cột “Mới” để trống.{" "}
              <Link to="/reference-lists" className="font-medium underline underline-offset-2">Tải danh sách đối chiếu</Link> trước khi tạo lần chạy tiếp theo.
            </p>
          </AlertDescription>
        </Alert>
      )}
      <RunProgressPanel progress={progress} runStatus={run.data.status} isExcelBatch={!!run.data.excel_batch} />
      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        <div className="-mx-1 overflow-x-auto px-1 pb-1">
          <TabsList aria-label="Kết quả lần chạy">
            <TabsTrigger value="short">Shortlist <span className="tabular text-muted-foreground">{formatInt(progress.shortlist)}</span></TabsTrigger>
            <TabsTrigger value="long">Longlist <span className="tabular text-muted-foreground">{formatInt(progress.suppliers)}</span></TabsTrigger>
            <TabsTrigger value="outside">Ngoài khu vực</TabsTrigger>
            <TabsTrigger value="queries">Log discovery</TabsTrigger>
            <TabsTrigger value="snapshots">Snapshots</TabsTrigger>
            {admin && <TabsTrigger value="exports">Xuất file</TabsTrigger>}
          </TabsList>
        </div>
        <TabsContent value="short"><SupplierTab runId={runId} list="short" /></TabsContent>
        <TabsContent value="long"><SupplierTab runId={runId} list="long" /></TabsContent>
        <TabsContent value="outside"><SupplierTab runId={runId} list="outside" /></TabsContent>
        <TabsContent value="queries"><QueryLogTab runId={runId} /></TabsContent>
        <TabsContent value="snapshots"><SnapshotsTab runId={runId} /></TabsContent>
        {admin && <TabsContent value="exports"><ExportsTab runId={runId} latestSeq={progress.snapshot_seq} batch={run.data.excel_batch ?? undefined} /></TabsContent>}
      </Tabs>
      <SupplierSheet runId={runId} />
    </div>
  );
}
