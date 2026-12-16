import { getRouteApi, useRouter } from "@tanstack/react-router";
import { ArrowLeftIcon, ShieldCheckIcon } from "lucide-react";

import type { EvidenceMeta, Meta } from "@/api/types";
import { PageHeader } from "@/components/common/PageHeader";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/QueryState";
import { SafeExternalLink } from "@/components/common/SafeExternalLink";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDateTime } from "@/lib/format";
import { labelOf, useMeta } from "@/meta/useMeta";

import { useEvidenceMeta, useEvidenceText, useEvidenceUrl } from "./useEvidence";

const routeApi = getRouteApi("/_auth/evidence/$evidenceId");
type EvidenceTab = "shot" | "text" | "html";

const RENDER_MODE: Record<string, string> = {
  http: "Tải HTTP", browser: "Trình duyệt", cdp: "Trình duyệt (CDP)", api: "API", manual: "Nhập tay",
};

export function EvidencePage() {
  const { evidenceId } = routeApi.useParams();
  const id = Number(evidenceId);
  const evidence = useEvidenceMeta(id);
  const router = useRouter();

  return (
    <div className="space-y-6">
      <Button variant="ghost" size="sm" className="-ml-2" onClick={() => router.history.back()}>
        <ArrowLeftIcon aria-hidden /> Quay lại
      </Button>
      <PageHeader title={`Bằng chứng #${evidenceId}`} description="Nội dung trang đã lưu lúc thu thập — dùng để kiểm chứng thông tin nhà cung cấp." />
      {evidence.isPending ? <LoadingRows rows={3} /> : evidence.isError ? (
        <ErrorState message={evidence.error.message} onRetry={() => void evidence.refetch()} />
      ) : <EvidenceBody evidence={evidence.data} />}
    </div>
  );
}

function MetaList({ evidence, meta }: { evidence: EvidenceMeta; meta: Meta | undefined }) {
  const rows: Array<[string, React.ReactNode]> = [
    ["URL", <SafeExternalLink key="u" href={evidence.url} />],
    ["URL cuối", evidence.final_url && evidence.final_url !== evidence.url ? <SafeExternalLink key="f" href={evidence.final_url} /> : "—"],
    ["HTTP", evidence.http_status ?? "—"],
    ["Thu thập lúc", formatDateTime(evidence.fetched_at)],
    ["Cách tải", RENDER_MODE[evidence.render_mode] ?? evidence.render_mode],
    ["Nguồn", labelOf(meta, "source_type", evidence.source_type)],
  ];
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2 rounded-xl border bg-card p-4 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function EvidenceBody({ evidence }: { evidence: EvidenceMeta }) {
  const { data: meta } = useMeta();
  const search = routeApi.useSearch();
  const navigate = routeApi.useNavigate();
  const tab: EvidenceTab = search.tab ?? (evidence.has_shot ? "shot" : "text");
  const setTab = (next: string) => void navigate({ search: { tab: next as EvidenceTab }, replace: true });

  return (
    <div className="space-y-4">
      <MetaList evidence={evidence} meta={meta} />
      {evidence.upload_status !== "uploaded" && (
        <StatusBadge tone={evidence.upload_status === "failed" ? "danger" : "info"}>
          {evidence.upload_status === "failed" ? "Lưu nội dung thất bại" : "Nội dung đang được lưu…"}
        </StatusBadge>
      )}
      <Tabs value={tab} onValueChange={setTab} className="gap-3">
        <TabsList aria-label="Nội dung bằng chứng">
          <TabsTrigger value="shot">Ảnh chụp</TabsTrigger>
          <TabsTrigger value="text">Văn bản</TabsTrigger>
          <TabsTrigger value="html">HTML (an toàn)</TabsTrigger>
        </TabsList>
        <TabsContent value="shot">
          {evidence.has_shot ? <Screenshot id={evidence.id} url={evidence.url} /> : (
            <EmptyState title="Chưa có ảnh chụp" description="Trang này được tải không qua trình duyệt nên không có ảnh. Xem tab Văn bản." />
          )}
        </TabsContent>
        <TabsContent value="text"><ExtractedText id={evidence.id} /></TabsContent>
        <TabsContent value="html"><SandboxedHtml id={evidence.id} /></TabsContent>
      </Tabs>
    </div>
  );
}

function Screenshot({ id, url }: { id: number; url: string | null }) {
  const shot = useEvidenceUrl(id, "shot");
  if (shot.isPending) return <Skeleton className="aspect-[16/10] w-full" />;
  if (shot.isError) return <ErrorState message={shot.error.message} onRetry={() => void shot.refetch()} />;
  return (
    <figure className="overflow-hidden rounded-xl border bg-card">
      <img src={shot.data.url} alt={`Ảnh chụp trang ${url ?? ""}`} referrerPolicy="no-referrer" loading="lazy" className="h-auto w-full" />
    </figure>
  );
}

function ExtractedText({ id }: { id: number }) {
  const { link, text } = useEvidenceText(id, true);
  if (link.isError) return <ErrorState message={link.error.message} onRetry={() => void link.refetch()} />;
  if (text.isError) return <ErrorState message={text.error.message} onRetry={() => void text.refetch()} />;
  if (!text.isSuccess) return <LoadingRows rows={3} />;
  return (
    <pre lang="zh" className="max-h-[70vh] overflow-auto rounded-xl border bg-card p-4 text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
      {text.data || "(Trống)"}
    </pre>
  );
}

function SandboxedHtml({ id }: { id: number }) {
  const html = useEvidenceUrl(id, "html");
  if (html.isPending) return <Skeleton className="h-[60vh] w-full" />;
  if (html.isError) return <ErrorState message={html.error.message} onRetry={() => void html.refetch()} />;
  return (
    <div className="space-y-2">
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <ShieldCheckIcon aria-hidden className="size-4" /> Hiển thị trong khung cách ly: script, form và liên kết của trang gốc đều bị chặn.
      </p>
      <iframe src={html.data.url} sandbox="" referrerPolicy="no-referrer" title="Bản HTML đã lưu (đã chặn script)"
        className="h-[70vh] w-full rounded-xl border bg-white" />
    </div>
  );
}
