import { useHasRole } from "@/auth/RequireRole";
import { NexscopeOptions } from "./NexscopeOptions";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, CoinsIcon, LockIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Controller, useForm, useWatch, type Control, type UseFormSetError } from "react-hook-form";

import { ApiError } from "@/api/problem";
import type { Meta } from "@/api/types";
import { CheckboxChips } from "@/components/common/CheckboxChips";
import { errorMessage } from "@/components/common/errors";
import { PageHeader } from "@/components/common/PageHeader";
import { ErrorState, LoadingRows } from "@/components/common/QueryState";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useMeta } from "@/meta/useMeta";

import { SerpDepthSelect } from "./SerpDepthSelect";
import { ExcelBatchPanel } from "./ExcelBatchPanel";
import { AreaField } from "./AreaField";
import { createRunSchema, DEFAULT_SERP_DEPTH, defaultValues, parseKeywords, REUSE_OPTIONS, toRunCreate, type CreateRunValues } from "./create-run-schema";
import { KeywordPreviewPanel } from "./KeywordPreviewPanel";
import { useCreateRun } from "./useCreateRun";

/** What each source does, for the chip's tooltip and screen readers. */
const SOURCE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  baidu: "Kết quả tìm kiếm Baidu qua DataForSEO.",
  bing_cn: "Kết quả tìm kiếm Bing Trung Quốc qua DataForSEO.",
  baidu_b2b: "Sàn B2B 百度爱采购: tìm qua Bing, chỉ giữ trang shop; không cần tài khoản.",
  alibaba1688: "Tìm shop qua Nexscope API hoặc browser-host.",
  apify_1688_search: "Tìm sản phẩm và shop 1688 theo từ khóa qua Apify.",
  apify_1688_wholesale: "Đọc chi tiết, MOQ và giá từ URL sản phẩm 1688 có sẵn.",
  apify_alibaba: "Tìm sản phẩm và nhà cung cấp Alibaba theo từ khóa qua Apify.",
};

const FIELDS = new Set<keyof CreateRunValues>(["product_type", "product_terms", "description", "brand_names", "brand_keys", "city_key", "supplier_types", "sources", "extra_keywords", "mode", "serp_max_raw_urls", "serp_depth", "max_queries_per_source", "unlimited_serp_queries", "baidu_depth", "bing_depth", "serp_allocation", "reuse_days", "query_packs"]);

function applyServerErrors(error: unknown, setError: UseFormSetError<CreateRunValues>): string {
  if (!(error instanceof ApiError)) return errorMessage(error);
  Object.entries(error.fieldErrors).forEach(([path, message]) => {
    const rawField = path === "serp_limits.allocation" ? "serp_allocation" : path === "serp_limits.depth_by_source.baidu" ? "baidu_depth" : path === "serp_limits.depth_by_source.bing_cn" ? "bing_depth" : path === "serp_limits.max_raw_urls" ? "serp_max_raw_urls" : path === "serp_limits.depth_per_query" ? "serp_depth" : path.split(".")[0];
    const field = (rawField === "brand_keys" ? "brand_names" : rawField) as keyof CreateRunValues;
    if (FIELDS.has(field)) setError(field, { message });
  });
  return error.message;
}

export function CreateRunPage() {
  const isAdmin = useHasRole("admin");
  const meta = useMeta();
  return (
    <div className="space-y-6">
      <Link to="/runs" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeftIcon aria-hidden className="size-4" /> Lần chạy
      </Link>
      <PageHeader title="Tạo lần chạy" description="Nhập sản phẩm, mô hình nhà cung cấp, thành phố và nguồn; hệ thống sẽ sinh truy vấn, thu thập và chấm điểm nhà cung cấp." />
      {isAdmin && <details className="rounded-xl border p-4"><summary className="cursor-pointer font-medium">Tạo nhiều lần chạy từ Excel</summary><div className="mt-4"><ExcelBatchPanel /></div></details>}
      {meta.isPending ? <LoadingRows rows={4} /> : meta.isError ? (
        <ErrorState message={meta.error.message} onRetry={() => void meta.refetch()} />
      ) : <CreateRunForm meta={meta.data} />}
    </div>
  );
}

function CreateRunForm({ meta }: { meta: Meta }) {
  const navigate = useNavigate();
  const create = useCreateRun();
  const [formError, setFormError] = useState<string | null>(null);
  const initial = defaultValues(meta);
  const [areaLabel, setAreaLabel] = useState<string | null>(meta.cities.find((c) => c.key === initial.city_key)?.label ?? null);
  const form = useForm<CreateRunValues>({ resolver: zodResolver(createRunSchema), defaultValues: initial });
  const { control, handleSubmit, setError, formState: { errors } } = form;

  const selectedSources = useWatch({ control, name: "sources" });
  const hasSerp = selectedSources.some(s => ["baidu", "bing_cn", "baidu_b2b"].includes(s));
  const hasApify = selectedSources.some(s => s.startsWith("apify_"));
  const submit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const run = await create.mutateAsync(toRunCreate(values, meta));
      await navigate({ to: "/runs/$runId", params: { runId: String(run.id) } });
    } catch (error) {
      setFormError(applyServerErrors(error, setError));
    }
  });

  return (
    <form onSubmit={submit} noValidate className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="space-y-4">
        <Step n={1} title="Nhu cầu tìm nguồn">
          <div className="space-y-4">
            <div><Label htmlFor="product-type">Loại sản phẩm</Label>
              <Textarea id="product-type" rows={1} placeholder="Ví dụ: Kem chống nắng SPF50, áo khoác, đèn LED…" {...form.register("product_type")} />
              {errors.product_type && <p role="alert" className="text-destructive">{errors.product_type.message}</p>}</div>
            <div><Label htmlFor="product-terms">Tên sản phẩm để tìm kiếm (tiếng Trung hoặc tiếng Anh)</Label>
              <Textarea id="product-terms" rows={2} placeholder={"Ví dụ: 防晒霜\nSunscreen SPF50"} {...form.register("product_terms")} />
              <p className="text-xs text-muted-foreground">Mỗi dòng một cách gọi tương đương. Các từ này được dùng để sinh truy vấn và đối chiếu kết quả. Sản phẩm chưa quen thuộc nên bổ sung tên tiếng Trung để tăng độ phủ.</p>
              {errors.product_terms && <p role="alert" className="text-destructive">{errors.product_terms.message}</p>}</div>
            <div><Label htmlFor="description">Mô tả chi tiết yêu cầu</Label>
              <Textarea id="description" rows={4} placeholder="Quy cách, vật liệu, số lượng dự kiến, yêu cầu đóng gói, chứng nhận…" {...form.register("description")} />
              <p className="text-xs text-muted-foreground">Lưu cùng lần tìm kiếm để đối chiếu. Hãy đưa tên sản phẩm trọng tâm vào trường tìm kiếm phía trên.</p></div>
          </div>
        </Step>
        <Step n={2} title="Khu vực & loại hình">
          <AreaField control={control} meta={meta} error={errors.city_key?.message} onLabel={setAreaLabel} />
          <Controller control={control} name="supplier_types" render={({ field }) => (
            <CheckboxChips legend="Loại nhà cung cấp" value={field.value} onChange={field.onChange} error={errors.supplier_types?.message}
              options={[...meta.supplier_types.filter(t => t.key !== "oem"), {key:"oem",label:"Nhà máy OEM/ODM"}].map((t) => ({ value: t.key, label: t.label }))} />
          )} />
        </Step>
        <Step n={3} title="Nguồn dữ liệu">
          <Controller control={control} name="sources" render={({ field }) => (
            <CheckboxChips legend="Nguồn" description="Chọn nguồn cần dùng; tùy chọn chỉ hiện cho nguồn đã chọn. Apify cần token trên máy chủ."
              value={field.value} onChange={field.onChange} error={errors.sources?.message}
              options={meta.sources.filter((s) => s.enabled).map((s) => ({
                value: s.key, label: s.label, description: SOURCE_DESCRIPTIONS[s.key],
                hint: s.key.startsWith("apify_") ? <span className="text-xs">Apify API</span> : s.requires_account ? <span className="inline-flex items-center gap-0.5"><LockIcon aria-hidden className="size-3" />cần tài khoản</span> : undefined,
              }))} />
          )} />
          {hasSerp && <div className="space-y-4 rounded-lg border bg-muted/20 p-4"><h3 className="font-semibold">Bing / Baidu · DataForSEO SERP API</h3>          <div className="grid gap-4 sm:grid-cols-2">
            <Controller control={control} name="serp_max_raw_urls" render={({ field }) => <div className="space-y-2">
              <Label htmlFor="serp-max-raw">Mục tiêu URL mới tối đa / lần chạy</Label>
              <input {...field} value={Number.isFinite(field.value) ? field.value : ""} id="serp-max-raw" type="number" min={10} max={50000} onChange={event => field.onChange(event.target.value === "" ? NaN : Number(event.target.value))} className="w-full rounded-md border bg-background p-2" />
              {errors.serp_max_raw_urls && <p role="alert" className="text-sm text-destructive">{errors.serp_max_raw_urls.message}</p>}
            </div>} />
            {selectedSources.includes("baidu") && <Controller control={control} name="baidu_depth" render={({ field }) => <SerpDepthSelect id="baidu-depth" label="Baidu: URL tối đa / truy vấn SERP" value={field.value ?? DEFAULT_SERP_DEPTH} onChange={field.onChange} />} />}
            {selectedSources.includes("bing_cn") && <Controller control={control} name="bing_depth" render={({ field }) => <SerpDepthSelect id="bing-depth" label="Bing CN: URL tối đa / truy vấn SERP" value={field.value ?? DEFAULT_SERP_DEPTH} onChange={field.onChange} />} />}
          </div>
          <Controller control={control} name="serp_allocation" render={({ field }) => <div className="space-y-2">
            <Label htmlFor="serp-allocation">Cách phân bổ truy vấn</Label>
            <select id="serp-allocation" className="w-full rounded-md border bg-background p-2" value={field.value ?? "balanced"} onChange={field.onChange}>
              <option value="balanced">Phủ nhiều từ khóa: chia lượt theo hạn mức còn lại</option>
              <option value="per_query">Tìm sâu: dùng mốc URL đã chọn cho mỗi truy vấn</option>
            </select>
          </div>} />
          <p className="text-sm text-muted-foreground">Mục tiêu dùng chung cho Bing/Baidu, chỉ tính URL mới sau gộp trùng và loại trước crawl. URL trùng, quảng cáo và tên miền loại trừ không chiếm mục tiêu. Phủ nhiều từ khóa giảm độ sâu từng lượt trong mốc tối đa của nguồn; Tìm sâu dùng mốc đã chọn khi còn đủ chỗ. Dừng khi đủ mục tiêu, hết truy vấn hoặc hết ngân sách; không bảo đảm đạt đủ số URL hay số nhà cung cấp. Standard tối đa 700 kết quả/truy vấn, Live tối đa 200. Không gồm 1688, Baidu B2B hay trang liên hệ đọc thêm.</p>
          <Controller control={control} name="reuse_days" render={({ field }) => <div className="space-y-2">
            <Label htmlFor="reuse-days">Dữ liệu tìm kiếm</Label>
            <select id="reuse-days" aria-describedby="reuse-days-hint" className="w-full rounded-md border bg-background p-2"
              value={field.value} onChange={(event) => field.onChange(Number(event.target.value))}>
              {REUSE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            <p id="reuse-days-hint" className="text-xs text-muted-foreground">Truy vấn giống hệt (cùng nguồn, độ sâu, từ khóa) đã tìm ở lần chạy trước trong khoảng này được dùng lại, không trả phí lần nữa. Nhật ký truy vấn ghi rõ ngày của kết quả dùng lại.</p>
          </div>} />
</div>}
          {hasApify && <div className="space-y-4 rounded-lg border bg-muted/20 p-4">
            <h3 className="font-semibold">Apify · Giới hạn thu thập</h3>
            {selectedSources.some(s => s === "apify_1688_search" || s === "apify_1688_wholesale") && <div className="space-y-2"><label className="flex items-center gap-2 text-sm"><input type="checkbox" {...form.register("apify_browser_enrich")} />Dùng browser-host bổ sung hồ sơ 1688 còn thiếu</label><Label htmlFor="apify-browser-cap">Số shop tối đa cần đọc bổ sung</Label><input id="apify-browser-cap" type="number" min={0} max={100} className="w-full rounded-md border p-2" {...form.register("apify_max_browser_shops", {valueAsNumber:true})} /><p className="text-xs text-muted-foreground">Cần profile 1688 đã đăng nhập. Chỉ đọc URL đã tìm được; không tìm lại bằng trình duyệt.</p></div>}
            {selectedSources.includes("apify_alibaba") && <p className="text-xs text-muted-foreground">Alibaba: tìm ứng viên có sản phẩm mục tiêu, gồm đơn vị sản xuất và thương mại. Chính hãng và đại lý cấp 1 cần xác minh riêng. Browser-host hiện hỗ trợ đọc bổ sung 1688.</p>}
            <p className="text-sm text-muted-foreground">Mỗi từ khóa hoặc URL tạo một tác vụ Apify riêng. Các giới hạn này dùng cho từng nguồn Apify đã chọn.</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <div><Label htmlFor="apify-results">Kết quả / từ khóa</Label><input id="apify-results" type="number" min={1} max={500} className="mt-2 w-full rounded-md border p-2" {...form.register("apify_max_results", {valueAsNumber:true})} />{errors.apify_max_results && <p role="alert">{errors.apify_max_results.message}</p>}</div>
              <div><Label htmlFor="apify-queries">Tác vụ tối đa / nguồn</Label><input id="apify-queries" type="number" min={1} max={20} className="mt-2 w-full rounded-md border p-2" {...form.register("apify_max_queries", {valueAsNumber:true})} />{errors.apify_max_queries && <p role="alert">{errors.apify_max_queries.message}</p>}</div>
            </div>
            {selectedSources.includes("apify_1688_wholesale") && <div className="space-y-2"><Label htmlFor="apify-products">Wholesale · URL sản phẩm 1688 (mỗi dòng một URL)</Label><Textarea id="apify-products" rows={4} placeholder="https://detail.1688.com/offer/123456789.html" {...form.register("apify_product_urls")} /><p className="text-xs text-muted-foreground">Đọc các URL đầu tiên theo giới hạn tác vụ. Nguồn này không tìm kiếm bằng từ khóa.</p>{errors.apify_product_urls && <p role="alert" className="text-sm text-destructive">{errors.apify_product_urls.message}</p>}</div>}
          </div>}
        {selectedSources.includes("alibaba1688") && <Controller control={control} name="alibaba1688_api" render={({ field }) => <div><NexscopeOptions id="run-nexscope" value={field.value} onChange={field.onChange} />{errors.alibaba1688_api && <p role="alert" className="text-sm text-destructive">Kiểm tra các giới hạn Nexscope đã nhập.</p>}</div>} />}
        </Step>
        <Step n={4} title="Từ khóa">
          {hasSerp && <><Controller control={control} name="unlimited_serp_queries" render={({ field }) => <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={field.value ?? true} onChange={event => field.onChange(event.target.checked)} /> Không giới hạn số truy vấn Baidu/Bing CN
          </label>} />
          <Controller control={control} name="max_queries_per_source" render={({ field }) => <div className="space-y-2">
            <Label htmlFor="max-queries">Số truy vấn tối đa mỗi nguồn</Label>
            <input {...field} value={Number.isFinite(field.value) ? field.value : ""} id="max-queries" type="number" min={1} max={500} onChange={event => field.onChange(event.target.value === "" ? NaN : Number(event.target.value))} className="w-full rounded-md border bg-background p-2" />
            {errors.max_queries_per_source && <p role="alert" className="text-sm text-destructive">{errors.max_queries_per_source.message}</p>}
            <p className="text-sm text-muted-foreground">Khi bật không giới hạn, Baidu/Bing dùng toàn bộ truy vấn khác nhau sinh được, không cắt ở 30/100/500. Mức số bên trên áp dụng khi tắt lựa chọn này và cho các nguồn khác. Mục tiêu URL mới và ngân sách vẫn có thể dừng tìm kiếm.</p>
          </div>} />
          </>}
          <KeywordsField control={control} error={errors.extra_keywords?.message} />
          {hasSerp && <details><summary className="cursor-pointer text-sm">Xem trước truy vấn SERP</summary><KeywordPreviewPanel control={control} meta={meta} /></details>}
        </Step>
        <Step n={5} title="Chế độ chạy">
          <ModeField control={control} />
        </Step>
      </div>
      <Summary control={control} areaLabel={areaLabel} submitting={create.isPending} formError={formError} />
    </form>
  );
}

function Step({ n, title, optional, children }: { n: number; title: string; optional?: boolean; children: ReactNode }) {
  return (
    <section aria-labelledby={`step-${n}`} className="rounded-xl border bg-card p-5">
      <h2 id={`step-${n}`} className="mb-4 flex items-center gap-3 text-base font-semibold">
        <span aria-hidden className="grid size-7 place-items-center rounded-full bg-sidebar text-xs text-sidebar-primary">{n}</span>
        {title}
        {optional && <span className="text-xs font-normal text-muted-foreground">(không bắt buộc)</span>}
      </h2>
      <div className="space-y-5">{children}</div>
    </section>
  );
}

/** Bên A's ready-made queries, grouped; packs for another city are not offered. */
function KeywordsField({ control, error }: { control: Control<CreateRunValues>; error?: string }) {
  return (
    <Controller control={control} name="extra_keywords" render={({ field }) => (
      <div className="grid gap-1.5">
        <Label htmlFor="extra-keywords">Mỗi dòng một từ khóa</Label>
        <Textarea id="extra-keywords" rows={5} className="font-mono text-sm" placeholder={"兰蔻 正品 批发\n雅诗兰黛 一手货源"}
          aria-invalid={!!error} aria-describedby={error ? "kw-error" : "kw-hint"} {...field} />
        {error ? <p id="kw-error" className="text-sm text-destructive">{error}</p> : (
          <p id="kw-hint" className="text-xs text-muted-foreground">Nhập từ khóa cho lần chạy này. LLM đã cấu hình sẽ dùng brand, từ khóa, khu vực và loại nhà cung cấp để sinh biến thể. Dòng trùng sẽ bị bỏ.</p>
        )}
      </div>
    )} />
  );
}

const MODES = [
  { value: "realtime", title: "Thời gian thực", body: "Chạy ngay, kết quả tạm xuất hiện dần." },
  { value: "batch", title: "Theo lô", body: "Gom truy vấn để rẻ hơn, kết quả chậm hơn." },
] as const;

function ModeField({ control }: { control: Control<CreateRunValues> }) {
  return (
    <Controller control={control} name="mode" render={({ field }) => (
      <fieldset>
        <legend className="sr-only">Chế độ chạy</legend>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {MODES.map((mode) => (
            <label key={mode.value} className={cn(
              "cursor-pointer rounded-lg border p-3 transition-colors hover:border-primary/50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50",
              field.value === mode.value && "border-primary bg-accent",
            )}>
              <input type="radio" name={field.name} value={mode.value} checked={field.value === mode.value}
                onChange={() => field.onChange(mode.value)} className="sr-only" />
              <span className="block text-sm font-semibold">{mode.title}</span>
              <span className="block text-xs text-muted-foreground">{mode.body}</span>
            </label>
          ))}
        </div>
      </fieldset>
    )} />
  );
}

interface SummaryProps {
  control: Control<CreateRunValues>;
  areaLabel: string | null;
  submitting: boolean;
  formError: string | null;
}

function Summary({ control, areaLabel, submitting, formError }: SummaryProps) {
  const values = useWatch({ control });
  const keywords = parseKeywords(values.extra_keywords ?? "").length;
  const rows: Array<[string, string]> = [
    ["Sản phẩm", values.product_type ?? ""],
    ["Khu vực", values.city_key ? (areaLabel ?? values.city_key) : "—"],
    ["Loại hình", String(values.supplier_types?.length ?? 0)],
    ["Nguồn", String(values.sources?.length ?? 0)],
    ["Từ khóa thêm", String(keywords)],
    ["Dữ liệu tìm kiếm", values.reuse_days ? `Dùng lại ${values.reuse_days} ngày` : "Luôn tìm mới"],
  ];
  return (
    <aside aria-label="Tóm tắt" className="space-y-4 rounded-xl border bg-card p-5 lg:sticky lg:top-20">
      <h2 className="text-base font-semibold">Tóm tắt</h2>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="tabular text-right font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="flex gap-2 rounded-lg bg-[var(--tone-warning-bg)] p-3 text-xs text-[var(--tone-warning-fg)]">
        <CoinsIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span>SERP dùng ngân sách cấu hình hiện có. Apify tính phí riêng theo tác vụ, với trần APIFY_MAX_CHARGE_USD trên máy chủ; không tính vào ngân sách SERP.</span>
      </p>
      {formError && (
        <Alert variant="destructive" role="alert"><AlertDescription>{formError}</AlertDescription></Alert>
      )}
      <Button type="submit" className="w-full" disabled={submitting}>
        {submitting && <Spinner />} Tạo và bắt đầu chạy
      </Button>
    </aside>
  );
}
