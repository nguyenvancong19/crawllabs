import type { RunCreate } from "@/api/types";

export type Api1688Options = Required<Pick<
  NonNullable<RunCreate["alibaba1688_api"]>,
  "provider" | "page_size" | "max_pages_per_query" | "max_queries" |
  "max_shops_per_query" | "max_shops" | "enrich"
>>;
export const defaultApi1688: Api1688Options = {
  provider: "nexscope", page_size: 20, max_pages_per_query: 3,
  max_queries: 5, max_shops_per_query: 30, max_shops: 100, enrich: true,
};

export function NexscopeOptions({ value, onChange, id, disabled = false }: {
  value?: Api1688Options;
  onChange: (value: Api1688Options | undefined) => void;
  id: string;
  disabled?: boolean;
}) {
  const queries = value?.max_queries ?? defaultApi1688.max_queries;
  const pages = value?.max_pages_per_query ?? defaultApi1688.max_pages_per_query;
  return <fieldset disabled={disabled} className="space-y-3 rounded-lg border p-3">
    <legend className="px-1 text-sm font-medium">Cách tìm kiếm 1688</legend>
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={!!value} onChange={e => onChange(e.target.checked ? { ...defaultApi1688 } : undefined)} />
      Dùng Nexscope API (thử nghiệm)
    </label>
    {!value ? <p className="text-xs text-muted-foreground">Tìm kiếm bằng profile browser-host như hiện tại.</p> : <>
      <p className="text-xs text-muted-foreground">Dùng khóa riêng tại Cài đặt → Nguồn dữ liệu. Không đặt ngân sách credit nội bộ; API sử dụng số dư thực tế của tài khoản. Các giới hạn này độc lập với Bing/Baidu.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {([
          ["page_size", "Sản phẩm / trang", 10, 100],
          ["max_pages_per_query", "Trang tối đa / truy vấn", 1, 20],
          ["max_queries", "Truy vấn tối đa / bộ", 1, 100],
          ["max_shops_per_query", "Shop tối đa / truy vấn", 1, 1000],
          ["max_shops", "Shop duy nhất tối đa / bộ", 1, 1000],
        ] as const).map(([key, label, min, max]) => <label key={key} htmlFor={`${id}-${key}`} className="grid gap-1 text-sm">{label}
          <input id={`${id}-${key}`} type="number" min={min} max={max} required className="rounded-md border bg-background p-2" value={value[key] ?? defaultApi1688[key]} onChange={e => onChange({ ...value, [key]: e.target.valueAsNumber })} />
        </label>)}
      </div>
      <p className="text-xs text-muted-foreground">Tối đa {queries} truy vấn × {pages} trang = {queries * pages} request API/bộ nếu có đủ từ khóa. Dừng sớm khi hết kết quả, đủ shop hoặc nhà cung cấp báo lỗi. Số shop thực tế có thể ít hơn do trùng hoặc sai ngành hàng.</p>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={value.enrich ?? true} onChange={e => onChange({ ...value, enrich: e.target.checked })} />
        Browser-host bổ sung thông tin shop
      </label>
      <p className="text-xs text-muted-foreground">Bật bổ sung cần profile 1688 đã đăng nhập. Credit chỉ được ghi nhận để theo dõi, không dùng để chặn truy vấn. Lần chạy và kết quả được lưu trong lịch sử của tài khoản tạo run.</p>
    </>}
  </fieldset>;
}
