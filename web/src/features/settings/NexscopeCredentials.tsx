import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/components/common/errors";

export function NexscopeCredentials() {
  const client = useQueryClient();
  const status = useQuery({ queryKey: ["nexscope", "credentials"], queryFn: async () => unwrap(await api.GET("/api/v1/sources/nexscope/credentials")) });
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function save(remove = false) {
    setBusy(true); setMessage("");
    try {
      // Do not place the key in React Query's mutation cache, URLs, localStorage or messages.
      const result = remove ? await api.DELETE("/api/v1/sources/nexscope/credentials") : await api.PUT("/api/v1/sources/nexscope/credentials", { body: { api_key: key } });
      unwrap({ ...result, data: undefined });
      setMessage(remove ? "Đã xóa khóa của bạn." : "Đã lưu mã hóa. Chưa gọi API, chưa tiêu thụ credit.");
      await client.invalidateQueries({ queryKey: ["nexscope", "credentials"] });
    } catch (error) { setMessage(errorMessage(error)); }
    finally { setKey(""); setBusy(false); }
  }
  return <section className="space-y-3 rounded-xl border p-5" aria-label="Khóa Nexscope riêng">
    <h2 className="font-semibold">Nexscope 1688 — khóa riêng của bạn</h2>
    <p className="text-sm">{status.data?.has_secret ? "Đã cấu hình" : "Chưa cấu hình"}. Khóa được mã hóa trên máy chủ và chỉ dùng cho các lần chạy do bạn tạo.</p>
    {status.isError && <p role="alert">{errorMessage(status.error)}</p>}
    <form className="space-y-3" onSubmit={e => { e.preventDefault(); void save(); }}>
      <label htmlFor="nexscope-key" className="text-sm">API key</label>
      <Input id="nexscope-key" type="password" autoComplete="new-password" spellCheck={false} minLength={8} maxLength={500} required value={key} onChange={e => setKey(e.target.value)} disabled={busy} />
      <div className="flex gap-2"><Button type="submit" disabled={busy || !key.trim()}>Lưu khóa</Button><Button type="button" variant="outline" disabled={busy || !status.data?.has_secret} onClick={() => void save(true)}>Xóa khóa</Button></div>
    </form>
    {message && <p role="status" className="text-sm">{message}</p>}
    <p className="text-xs text-muted-foreground">Lưu khóa không kiểm tra bằng request tính phí. Khi dùng trên mạng, truy cập Crawl-Lab qua HTTPS. Không chia sẻ khóa hoặc đưa vào file Excel.</p>
  </section>;
}
