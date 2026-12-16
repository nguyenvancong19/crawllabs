import { NexscopeOptions, type Api1688Options } from "./NexscopeOptions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import type { components } from "@/api/schema";
import { ConfirmButton } from "@/components/common/ConfirmButton";
import { errorMessage } from "@/components/common/errors";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { useMeta, labelOf } from "@/meta/useMeta";
import { DEFAULT_SERP_DEPTH } from "./create-run-schema";
import { SerpDepthSelect } from "./SerpDepthSelect";
import { BatchExportButton } from "../results/BatchExportButton";
import { runKeys } from "../keys";

type Preview = components["schemas"]["ExcelPreview"];
type BatchBody = components["schemas"]["ExcelBatchCreate"];
const TERMINAL = new Set(["completed", "completed_with_pending", "failed", "cancelled"]);
const inputClass = "w-full rounded-md border bg-background p-2";
function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Không đọc được file Excel."));
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.readAsDataURL(file);
  });
}
function initialBatch() {
  const id = globalThis.location?.hash.match(/^#excel-batch=([\da-f-]{36})$/i)?.[1];
  return id ?? "";
}

export function ExcelBatchPanel() {
  const client = useQueryClient();
  const meta = useMeta();
  const [api1688, setApi1688] = useState<Api1688Options | undefined>();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [filename, setFilename] = useState("");
  const [error, setError] = useState("");
  const [batchId, setBatchId] = useState(initialBatch);
  const [unlimitedQueries, setUnlimitedQueries] = useState(true);
  const [baiduDepth, setBaiduDepth] = useState(DEFAULT_SERP_DEPTH);
  const [bingDepth, setBingDepth] = useState(DEFAULT_SERP_DEPTH);
  const [allocation, setAllocation] = useState<"balanced" | "per_query">("balanced");
  const [settings, setSettings] = useState({ max_concurrent: 1, max_queries_per_source: 100, max_raw_urls: 1400 });
  const submission = useRef({ body: "", key: "" });
  const previewFile = useMutation({ mutationFn: async (file: File) => {
    if (!file.name.toLowerCase().endsWith(".xlsx")) throw new Error("Chỉ nhận file .xlsx.");
    if (file.size > 500_000) throw new Error("File vượt quá 500 KB (tối đa 200 bộ dữ liệu). Chia thành nhiều file.");
    return unwrap(await api.POST("/api/v1/runs/excel-preview", { body: { filename: file.name, content_base64: await base64Of(file) } }));
  } });
  const create = useMutation({ mutationFn: async (body: BatchBody) => {
    const serialized = JSON.stringify(body);
    if (submission.current.body !== serialized) submission.current = { body: serialized, key: crypto.randomUUID() };
    return unwrap(await api.POST("/api/v1/runs/excel-batch", { params: { header: { "idempotency-key": submission.current.key } }, body }));
  } });
  const status = useQuery({
    queryKey: ["runs", "excel-batch", batchId], enabled: !!batchId,
    queryFn: async () => unwrap(await api.GET("/api/v1/runs", { params: { query: { batch_id: batchId, limit: 200, include_archived: true } } })),
    refetchInterval: query => query.state.data?.items.length && query.state.data.items.every(run => TERMINAL.has(run.status)) ? false : 10000,
  });
  const has1688 = preview?.rows.some(item => item.run?.sources?.includes("alibaba1688")) ?? false;
  const badRows = preview?.rows.filter(item => item.errors.length > 0).length ?? 0;
  const validSettings = Object.entries(settings).every(([key, value]) => Number.isInteger(value) && value >= (key === "max_raw_urls" ? 10 : 1) && value <= ({ max_concurrent: 3, max_queries_per_source: 500, max_raw_urls: 50000 }[key as keyof typeof settings]));
  async function select(file: File) {
    setError(""); setPreview(null); setFilename(file.name); submission.current = { body: "", key: "" };
    try { setPreview(await previewFile.mutateAsync(file)); }
    catch (e) { setError(errorMessage(e)); }
  }
  async function start() {
    if (!preview || badRows || !validSettings) return;
    setError("");
    try {
      const result = await create.mutateAsync({ ...(has1688 && api1688 ? { alibaba1688_api: api1688 } : {}), name: filename, rows: preview.rows.map(item => item.row), ...settings, unlimited_serp_queries: unlimitedQueries, baidu_depth: baiduDepth, bing_depth: bingDepth, depth_per_query: DEFAULT_SERP_DEPTH, allocation });
      setBatchId(result.batch_id);
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}#excel-batch=${result.batch_id}`);
      setPreview(null);
      void client.invalidateQueries({ queryKey: runKeys.lists() });
    } catch (e) { setError(errorMessage(e)); }
  }
  return <section aria-labelledby="excel-batch-title" className="space-y-4 rounded-xl border bg-card p-5">
    <h2 id="excel-batch-title" className="text-lg font-semibold">Nhập Excel chạy hàng loạt</h2>
    <p className="text-sm text-muted-foreground">Mỗi dòng tạo một lần chạy độc lập: Baidu/Bing CN dùng DataForSEO, 1688 dùng browser-host hoặc Nexscope nếu bạn chọn bên dưới. Hàng đợi lưu trên máy chủ và tiếp tục khi đóng tab. API, worker, PostgreSQL và MinIO cần luôn hoạt động.</p>
    <div className="flex flex-wrap items-center gap-3">
      <Label htmlFor="excel-batch-file">Chọn file Excel</Label>
      <input id="excel-batch-file" type="file" accept=".xlsx" aria-invalid={!!error} aria-describedby={error ? "excel-batch-error" : undefined} disabled={previewFile.isPending || create.isPending} onChange={event => { const file = event.target.files?.[0]; if (file) void select(file); event.target.value = ""; }} />
    </div>
    <p className="text-xs text-muted-foreground">Tối đa 200 bộ/file, 500 KB. Cột: Brand, Tên sản phẩm, Thành phố, Loại hình cung cấp, Nguồn. Nhiều loại hình/nguồn ngăn bằng dấu chấm phẩy. Dùng tên khu vực đã cấu hình, tên Trung/Việt hoặc mã như 4401. Nguồn nhận: baidu, bing_cn, 1688 hoặc alibaba1688; ví dụ baidu;1688. Không nhận công thức Excel.</p>
    {has1688 && <NexscopeOptions id="batch-nexscope" value={api1688} onChange={setApi1688} disabled={create.isPending} />}
    {has1688 && !api1688 && <p role="note" className="text-sm">Đợt có nguồn 1688. Nhiều loại hình được hiểu là chấp nhận một trong các loại đã chọn. Tìm kiếm ưu tiên brand + sản phẩm; ứng viên đúng sản phẩm nhưng thiếu brand được giữ để xác minh. Tạo profile và đăng nhập tại Trình duyệt &amp; Tài khoản trước khi chạy; giữ browser-host hoạt động. Với một profile, nên chọn 1 bộ đồng thời. CAPTCHA cần bạn xử lý rồi tiếp tục; bộ đang chờ xác minh vẫn giữ lượt. Giới hạn truy vấn bên dưới vẫn áp dụng cho 1688 dù bật không giới hạn Baidu/Bing. Số trang và shop mỗi truy vấn 1688 lấy từ cấu hình nguồn/profile, không dùng mốc URL SERP.</p>}
    <label className="flex items-center gap-2 text-sm font-medium">
      <input type="checkbox" checked={unlimitedQueries} onChange={event => setUnlimitedQueries(event.target.checked)} disabled={create.isPending} /> Không giới hạn số truy vấn Baidu/Bing CN cho mỗi bộ
    </label>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {([
        ["max_concurrent", "Số bộ tìm kiếm đồng thời", 1, 3],
        ["max_queries_per_source", "Truy vấn tối đa / nguồn / bộ", 1, 500],
        ["max_raw_urls", "Mục tiêu URL mới Baidu/Bing tối đa / bộ", 10, 50000],
      ] as const).map(([key, text, min, max]) => <div key={key} className="space-y-1">
        <Label htmlFor={`batch-${key}`}>{text}</Label>
        <input id={`batch-${key}`} type="number" min={min} max={max} value={Number.isFinite(settings[key]) ? settings[key] : ""} className={inputClass} disabled={create.isPending || (key === "max_queries_per_source" && unlimitedQueries && !has1688)} onChange={event => setSettings(previous => ({ ...previous, [key]: event.target.value === "" ? NaN : Number(event.target.value) }))} />
      </div>)}
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <SerpDepthSelect id="batch-baidu-depth" label="Baidu: URL / truy vấn SERP / bộ" value={baiduDepth} onChange={setBaiduDepth} disabled={create.isPending} />
      <SerpDepthSelect id="batch-bing-depth" label="Bing CN: URL / truy vấn SERP / bộ" value={bingDepth} onChange={setBingDepth} disabled={create.isPending} />
    </div>
    <div className="space-y-1">
      <Label htmlFor="batch-allocation">Cách phân bổ truy vấn cho mỗi bộ</Label>
      <select id="batch-allocation" className={inputClass} value={allocation} disabled={create.isPending} onChange={event => setAllocation(event.target.value as "balanced" | "per_query")}>
        <option value="balanced">Phủ nhiều từ khóa: chia lượt theo hạn mức còn lại</option>
        <option value="per_query">Tìm sâu: dùng mốc URL đã chọn cho mỗi truy vấn</option>
      </select>
    </div>
    <p className="text-xs text-muted-foreground">Chỉ URL mới sau gộp trùng và loại trước crawl được tính vào mục tiêu. Phủ nhiều từ khóa chia độ sâu từng lượt trong mốc tối đa của nguồn; Tìm sâu dùng mốc đã chọn khi còn đủ chỗ. Standard tối đa 700 kết quả/truy vấn, Live tối đa 200. Hệ thống thử các từ khóa khác khi chưa đủ mục tiêu, dừng khi đủ URL mới, hết truy vấn hoặc hết ngân sách; không tự tìm lặp vô hạn.</p>
    <p className="text-xs text-muted-foreground">Một bộ nhường lượt tìm kiếm khi toàn bộ truy vấn đã kết thúc (100%). Các bộ tiếp theo bắt đầu mà không phải chờ đọc và trích xuất URL của bộ trước; phần đó tiếp tục chạy nền. Kết quả chỉ là cuối cùng khi xử lý URL và tổng hợp cũng đã xong.</p>
    <p className="text-xs text-muted-foreground">Các giới hạn áp dụng riêng cho từng bộ. Ngân sách tháng của hệ thống vẫn dùng chung. Không tự lặp lại đợt khi hết danh sách; chi phí tăng theo lượng truy vấn và độ sâu.</p>
    {!validSettings && <p role="alert" className="text-sm text-destructive">Kiểm tra khoảng số cho phép ở các ô giới hạn.</p>}
    {previewFile.isPending && <p role="status" className="flex gap-2"><Spinner /> Đang kiểm tra Excel…</p>}
    {error && <p id="excel-batch-error" role="alert" className="text-sm text-destructive">{error}</p>}
    {preview && <>
      <p className="text-sm">{filename}: {preview.rows.length} bộ, {badRows} dòng lỗi. Chỉ tạo đợt khi tất cả dòng hợp lệ.</p>
      <div className="max-h-80 overflow-auto"><table className="w-full text-left text-sm">
        <caption className="sr-only">Xem trước nội dung file Excel</caption>
        <thead><tr>{["Dòng", "Brand", "Sản phẩm", "Khu vực", "Loại hình", "Nguồn", "Kiểm tra"].map(text => <th key={text} scope="col" className="p-2">{text}</th>)}</tr></thead>
        <tbody>{preview.rows.map((item, index) => <tr key={index} className="border-t">
          {[item.row.row_number, item.row.brand, item.row.product, item.row.city, item.run?.supplier_types.join("; ") ?? item.row.supplier_types, item.run?.sources?.join("; ") ?? item.row.sources].map((value, i) => <td key={i} className="p-2 align-top">{value}</td>)}
          <td className={`p-2 ${item.errors.length ? "text-destructive" : ""}`}>{item.errors.join(" · ") || "Hợp lệ"}</td>
        </tr>)}</tbody>
      </table></div>
      <ConfirmButton variant="default" disabled={!!badRows || !preview.rows.length || !validSettings || create.isPending}
        trigger={<>{create.isPending && <Spinner />} Tạo đợt và bắt đầu chạy</>}
        title={`Tạo ${preview.rows.length} lần chạy?`}
        description={<>Mỗi lần chạy gửi truy vấn tìm kiếm có tính phí (Baidu {baiduDepth}, Bing {bingDepth} kết quả/truy vấn; cứ 10 kết quả tính 1 lượt). Truy vấn vượt trần ngân sách mỗi lần chạy sẽ bị bỏ qua.</>}
        confirmLabel="Tạo và chạy" onConfirm={() => void start()} />
    </>}
    {batchId && <div className="space-y-2 border-t pt-4">
      <h3 className="font-medium">Tiến độ đợt Excel</h3>
      <p className="text-xs text-muted-foreground break-all">Mã đợt: {batchId}. Lưu đường dẫn trang này để mở lại tiến độ; từng run cũng nằm trong Lần chạy.</p>
      <BatchExportButton batchId={batchId} name={status.data?.items[0]?.excel_batch?.name} />
      {status.data && !status.data.items.every(run => TERMINAL.has(run.status)) && (
        <p className="text-xs text-muted-foreground">Đợt chưa xong: file tổng hợp chỉ có kết quả tới thời điểm tải. Tải lại khi mọi lần chạy đã kết thúc.</p>
      )}
      {status.isError && <p role="alert" className="text-sm text-destructive">{status.error.message}</p>}
      {status.data && <>
        <p className="text-sm">Đã xong truy vấn {status.data.items.filter(run => { const q = run.progress.queries; return q.total > 0 && q.ok + q.error + q.blocked + (q.skipped ?? 0) >= q.total; }).length}/{status.data.total} bộ · Đã kết thúc toàn bộ xử lý {status.data.items.filter(run => TERMINAL.has(run.status)).length}/{status.data.total} bộ. Dữ liệu cập nhật mỗi 10 giây.</p>
        <div className="max-h-96 overflow-auto"><table className="w-full text-left text-sm">
          <caption className="sr-only">Tiến độ từng lần chạy trong đợt Excel</caption>
          <thead><tr>{["Dòng", "Lần chạy / sản phẩm", "Trạng thái run", "Truy vấn đã xử lý", "Còn đọc / trích", "Shortlist"].map(text => <th key={text} scope="col" className="p-2">{text}</th>)}</tr></thead>
          <tbody>{[...status.data.items].sort((a, b) => a.id - b.id).map(run => {
            const q = run.progress.queries;
            const searchDone = q.total > 0 && q.ok + q.error + q.blocked + (q.skipped ?? 0) >= q.total;
            return <tr key={run.id} className="border-t"><td className="p-2">{run.excel_batch?.row_number}</td><td className="p-2"><Link className="underline" to="/runs/$runId" params={{ runId: String(run.id) }}>{run.label}</Link><div>{run.excel_batch?.product}</div></td><td className="p-2">{run.status === "queued" ? "Chờ trong hàng đợi" : searchDone && !TERMINAL.has(run.status) ? "Xong truy vấn, đang xử lý kết quả" : labelOf(meta.data, "run_status", run.status)}</td><td className="p-2">{q.ok + q.error + q.blocked + (q.skipped ?? 0)}/{q.total}</td><td className="p-2">{run.progress.pipeline ? `${run.progress.pipeline.pending_urls} / ${run.progress.pipeline.extract_pending}` : "—"}</td><td className="p-2">{run.progress.shortlist}</td></tr>;
          })}</tbody>
        </table></div>
      </>}
    </div>}
  </section>;
}
