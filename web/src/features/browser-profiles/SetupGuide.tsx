import { MonitorSmartphoneIcon } from "lucide-react";
import type { ReactNode } from "react";

const STEPS: Array<{ title: string; body: ReactNode }> = [
  {
    title: "Chạy máy chủ trình duyệt",
    body: <>Khởi động container <code className="rounded bg-muted px-1">browser-host</code> trên máy chủ rồi đăng ký bằng lệnh <code className="rounded bg-muted px-1">sourcing hosts add</code>. Máy chủ sẽ hiện ở tab “Máy chủ trình duyệt”.</>,
  },
  { title: "Tạo profile", body: "Quản trị viên bấm “Thêm profile”, đặt tên, nhãn tài khoản 1688 (không nhập mật khẩu) và chọn máy chủ." },
  { title: "Khởi động", body: "Bấm “Khởi động” để mở trình duyệt riêng của profile trên máy chủ." },
  {
    title: "Đăng nhập qua trình duyệt từ xa",
    body: "Bấm “Đăng nhập”, rồi tự đăng nhập 1688 và tự giải xác minh trong khung trình duyệt từ xa (noVNC). Hệ thống không vượt CAPTCHA thay người.",
  },
];

/** Honest empty state: nothing exists yet, here is exactly what to do (and who does it). */
export function SetupGuide({ isAdmin }: { isAdmin: boolean }) {
  return (
    <section aria-labelledby="setup-title" className="rounded-xl border border-dashed bg-card p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-accent text-accent-foreground">
          <MonitorSmartphoneIcon aria-hidden className="size-5" />
        </span>
        <div className="min-w-0">
          <h2 id="setup-title" className="text-lg font-semibold">Chưa có profile trình duyệt nào</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Cần ít nhất một profile đã đăng nhập thì nguồn 1688 mới chạy được.
            {isAdmin ? "" : " Các bước 1–3 do quản trị viên làm; bạn làm bước 4."}
          </p>
        </div>
      </div>
      <ol className="mt-5 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {STEPS.map((step, index) => (
          <li key={step.title} className="relative rounded-lg border bg-background p-4 pl-12 text-sm">
            <span aria-hidden className="tabular absolute left-4 top-4 grid size-6 place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
              {index + 1}
            </span>
            <p className="font-medium">{step.title}</p>
            <p className="mt-1 text-muted-foreground">{step.body}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
