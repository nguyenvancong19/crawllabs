import { EyeIcon, RefreshCwIcon, SparklesIcon } from "lucide-react";
import { useWatch, type Control } from "react-hook-form";

import { ApiError } from "@/api/problem";
import type { KeywordPreview, KeywordPreviewRequest, Meta, PlannedQuery } from "@/api/types";
import { errorMessage } from "@/components/common/errors";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formatInt } from "@/lib/format";
import type { Tone } from "@/lib/tones";

import { parseKeywords, type CreateRunValues } from "./create-run-schema";
import { useKeywordPreview } from "./useArea";

const ORIGIN: Record<PlannedQuery["origin"], { label: string; tone: Tone }> = {
  template: { label: "Mẫu", tone: "neutral" },
  extra: { label: "Thêm tay", tone: "info" },
  llm: { label: "AI", tone: "violet" },
  pack: { label: "Gói", tone: "teal" },
};

function requestOf(values: Partial<Omit<CreateRunValues, "alibaba1688_api">>): KeywordPreviewRequest {
  return {
    sourcing: {product_type: values.product_type ?? "", product_terms: parseKeywords(values.product_terms ?? ""), description: values.description ?? ""},
    generate_variants: false,
    max_queries_per_source: values.max_queries_per_source ?? 100,
    unlimited_serp_queries: values.unlimited_serp_queries ?? true,
    brand_keys: [...new Set([...(values.brand_keys ?? []), ...parseKeywords(values.brand_names ?? "")])],
    city_key: values.city_key ?? "",
    supplier_types: values.supplier_types ?? [],
    sources: values.sources ?? [],
    extra_keywords: parseKeywords(values.extra_keywords ?? ""),
    query_packs: [],
  };
}

/** The agreed keyword set (HĐ 4.5) before the run starts: nothing is searched or paid for here. */
export function KeywordPreviewPanel({ control, meta }: { control: Control<CreateRunValues>; meta: Meta }) {
  const values = useWatch({ control });
  const preview = useKeywordPreview();
  const request = requestOf(values);
  const ready = Number.isInteger(request.max_queries_per_source) && request.max_queries_per_source >= 1 && request.max_queries_per_source <= 500 && (request.sourcing?.product_type.length ?? 0) >= 2 && request.city_key !== "" && request.supplier_types.length > 0 && (request.sources?.length ?? 0) > 0;
  const stale = preview.isSuccess && JSON.stringify({ ...preview.variables, generate_variants: false }) !== JSON.stringify({ ...request, generate_variants: false });

  return (
    <div className="space-y-3 rounded-lg border border-dashed p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {ready ? "Xem trước mẫu miễn phí; nút sinh biến thể dùng LLM đã cấu hình và có thể tính phí." : "Nhập sản phẩm, chọn khu vực, loại hình và nguồn để xem trước bộ từ khóa."}
        </p>
        <Button type="button" variant="outline" size="sm" disabled={!ready || preview.isPending} onClick={() => preview.mutate({ ...request, generate_variants: true })}>
          <SparklesIcon aria-hidden /> Sinh biến thể bằng LLM
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={!ready || preview.isPending} onClick={() => preview.mutate(request)}>
          {preview.isPending ? <Spinner /> : preview.isSuccess ? <RefreshCwIcon aria-hidden /> : <EyeIcon aria-hidden />}
          {preview.isPending ? "Đang tải…" : preview.isSuccess ? "Xem lại" : "Xem trước bộ từ khóa"}
        </Button>
      </div>
      {preview.isError && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>
            {preview.error instanceof ApiError && Object.values(preview.error.fieldErrors).length > 0
              ? Object.values(preview.error.fieldErrors).join(" · ")
              : errorMessage(preview.error)}
          </AlertDescription>
        </Alert>
      )}
      {preview.data && <PreviewResult preview={preview.data} meta={meta} stale={stale} />}
    </div>
  );
}

function PreviewResult({ preview, meta, stale }: { preview: KeywordPreview; meta: Meta; stale: boolean }) {
  const bySource = new Map<string, PlannedQuery[]>();
  for (const q of preview.queries) bySource.set(q.source, [...(bySource.get(q.source) ?? []), q]);
  return (
    <div className={stale ? "space-y-3 opacity-60" : "space-y-3"}>
      <p className="text-sm">
        Khu vực: <strong lang="zh">{preview.area_label}</strong>
        {stale && <span role="status" className="ml-2 text-xs text-[var(--tone-warning-fg)]">Lựa chọn đã đổi — bấm “Xem lại” để cập nhật.</span>}
      </p>
      {[...bySource].map(([source, queries]) => (
        <section key={source} aria-label={`Truy vấn ${source}`} className="space-y-1.5">
          <h3 className="text-sm font-medium">
            {meta.sources.find((s) => s.key === source)?.label ?? source}{" "}
            <span className="tabular text-xs font-normal text-muted-foreground">
              {formatInt(queries.length)}{preview.unlimited_serp_queries && ["baidu", "bing_cn"].includes(source) ? " truy vấn · không giới hạn số lượng" : `/${formatInt(preview.max_queries_per_source)} truy vấn`}
            </span>
          </h3>
          <ul className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto">
            {queries.map((q) => (
              <li key={q.text} className="inline-flex items-center gap-1.5 rounded-md border bg-card px-2 py-1 text-sm">
                <span lang="zh">{q.text}</span>
                <StatusBadge tone={ORIGIN[q.origin].tone}>{ORIGIN[q.origin].label}</StatusBadge>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {preview.llm_variants.note && <p className="text-xs text-muted-foreground">{preview.llm_variants.note}</p>}
      {preview.llm_variants.enabled && (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <SparklesIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          Khi bắt đầu chạy, AI thêm tối đa {formatInt(preview.llm_variants.max)} biến thể cho mỗi nguồn, gồm 1688 (nếu đã cấu hình LLM); bộ từ khóa được chốt lại lúc đó.
        </p>
      )}
    </div>
  );
}
