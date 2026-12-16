import { useState, type FormEvent } from "react";
import { useAuth } from "./auth-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function LoginPage({ onSuccess }: { onSuccess: () => void }) {
  const { login } = useAuth();
  const [mode, setMode] = useState<"login" | "register" | "resend" | "verify">(() =>
    new URLSearchParams(location.hash.slice(1)).has("verify") ? "verify" : "login");
  const [token] = useState(() => new URLSearchParams(location.hash.slice(1)).get("verify") ?? "");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(""); setMessage("");
    try {
      if (mode === "login") {
        await login(email, password);
        onSuccess();
      } else {
        const endpoint = mode === "verify" ? "verify-email" : mode === "resend" ? "resend-verification" : "register";
        const response = await fetch("/api/v1/auth/" + endpoint, {
          method: "POST", headers: {"Content-Type":"application/json"},
          body: JSON.stringify(mode === "verify" ? {token} : mode === "register" ? {email,password} : {email}),
        });
        const result = await response.json() as {message?:string;detail?:string};
        if (!response.ok) throw new Error(result.detail ?? "Không xử lý được yêu cầu.");
        setMessage(result.message ?? "Đã xử lý.");
        setPassword("");
        if (mode === "verify") {
          history.replaceState(null, "", location.pathname + location.search);
          setMode("login");
        } else setMode("resend");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Vui lòng thử lại.");
    } finally { setBusy(false); }
  }
  const title = {login:"Đăng nhập",register:"Tạo tài khoản",resend:"Gửi lại email xác minh",verify:"Xác minh email"}[mode];
  return <main className="grid min-h-svh place-items-center bg-muted px-4 py-8">
    <section className="w-full max-w-md rounded-xl border bg-card p-5 shadow-sm sm:p-8">
      <p className="text-sm font-semibold text-primary">SourcingHub</p>
      <h1 className="mt-2 text-2xl font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">Tìm nguồn hàng và đối tác sản xuất theo nhu cầu của bạn.</p>
      <form onSubmit={submit} className="mt-6 space-y-4">
        {mode !== "verify" && <div className="space-y-2"><Label htmlFor="email">Email</Label>
          <Input id="email" type="email" required maxLength={254} autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} /></div>}
        {(mode === "login" || mode === "register") && <div className="space-y-2"><Label htmlFor="password">Mật khẩu</Label>
          <Input id="password" type="password" required minLength={mode === "register" ? 12 : 1} maxLength={256}
            autoComplete={mode === "register" ? "new-password" : "current-password"} value={password} onChange={e=>setPassword(e.target.value)} />
          {mode === "register" && <p className="text-xs text-muted-foreground">Tối thiểu 12 ký tự. Kiểm tra hộp thư để kích hoạt tài khoản.</p>}</div>}
        {mode === "verify" && <p>Nhấn xác minh để kích hoạt email của bạn. Liên kết có hiệu lực 24 giờ.</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {message && <p role="status" className="text-sm">{message}</p>}
        <Button className="w-full" disabled={busy} type="submit">{busy ? "Đang xử lý…" : title}</Button>
      </form>
      <nav className="mt-6 flex flex-wrap justify-between gap-3 border-t pt-4 text-sm">
        {(["login","register","resend"] as const).filter(v=>v!==mode).map(value=>
          <button key={value} type="button" className="font-medium text-primary hover:underline" disabled={busy} onClick={()=>{setMode(value);setError("");setMessage("");}}>
            {{login:"Đăng nhập",register:"Đăng ký",resend:"Gửi lại xác minh"}[value]}
          </button>)}
      </nav>
    </section>
  </main>;
}
