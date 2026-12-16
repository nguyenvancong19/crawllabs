import { CheckIcon, KeyboardIcon, LaptopIcon, Undo2Icon } from "lucide-react";

import type { HumanTaskKind } from "@/api/types";
import { ConfirmButton } from "@/components/common/ConfirmButton";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import type { ResolveHint } from "../resolve-hints";

interface SessionPanelProps {
  kind: HumanTaskKind | undefined;
  profileLabel: string | null;
  hint: ResolveHint | null;
  canAct: boolean;
  connected: boolean;
  resolving: boolean;
  releasing: boolean;
  onResolve: () => void;
  onRelease: () => void;
  onFocusRemote: () => void;
}

function Steps({ kind, profileLabel }: { kind: HumanTaskKind | undefined; profileLabel: string | null }) {
  const account = profileLabel
    ? <>của khách hàng dành cho profile <strong className="font-medium text-foreground">{profileLabel}</strong></>
    : "của khách hàng";
  if (kind === "captcha") {
    return (
      <ol className="list-decimal space-y-1.5 pl-5">
        <li>Trong khung trình duyệt, tự hoàn thành bước xác minh (CAPTCHA, kéo thanh trượt…) mà 1688 đang hiện.</li>
        <li>Đợi trang 1688 tải lại bình thường.</li>
        <li>Bấm <strong className="text-foreground">Đã xong</strong>. Hệ thống sẽ kiểm tra lại rồi tiếp tục thu thập.</li>
      </ol>
    );
  }
  return (
    <ol className="list-decimal space-y-1.5 pl-5">
      <li>Trong khung trình duyệt, đăng nhập 1688 bằng tài khoản {account}. Mật khẩu chỉ gõ trong khung, hệ thống không lưu.</li>
      <li>Nếu 1688 hỏi xác minh (CAPTCHA, mã SMS…), tự hoàn thành. Hệ thống không vượt xác minh thay bạn.</li>
      <li>Khi đã thấy trang chủ 1688 ở trạng thái đăng nhập, bấm <strong className="text-foreground">Đã xong</strong>.</li>
    </ol>
  );
}

/** Instructions and the task buttons; deliberately outside the remote canvas and keyboard-reachable. */
export function SessionPanel(props: SessionPanelProps) {
  const { kind, profileLabel, hint, canAct, connected, resolving, releasing, onResolve, onRelease, onFocusRemote } = props;
  return (
    <aside aria-label="Hướng dẫn và thao tác" className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-4 text-sm lg:col-start-2 lg:row-start-1 lg:overflow-y-auto">
      <section aria-labelledby="session-steps" className="space-y-2 text-muted-foreground">
        <h2 id="session-steps" className="text-base font-semibold text-foreground">Cần làm</h2>
        <Steps kind={kind} profileLabel={profileLabel} />
      </section>
      {hint && (
        <Alert className="border-[var(--tone-warning-fg)]/40 bg-[var(--tone-warning-bg)] text-[var(--tone-warning-fg)]">
          <AlertTitle className="line-clamp-none">{hint.title}</AlertTitle>
          <AlertDescription className="text-[var(--tone-warning-fg)]">{hint.description}</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-2">
        <Button onClick={onResolve} disabled={!canAct || resolving} size="lg">
          {resolving ? <Spinner aria-label="Đang kiểm tra" /> : <CheckIcon aria-hidden />} Đã xong
        </Button>
        <ConfirmButton trigger={<>{releasing ? <Spinner aria-label="Đang trả" /> : <Undo2Icon aria-hidden />} Trả lại việc</>}
          title="Trả lại việc này?" confirmLabel="Trả lại" disabled={!canAct || releasing} onConfirm={onRelease}
          description="Phiên trình duyệt từ xa sẽ đóng và người khác có thể nhận việc. Những gì đã làm trong trình duyệt vẫn giữ nguyên." />
      </div>
      <div className="space-y-2 border-t pt-3 text-xs text-muted-foreground">
        <Button variant="ghost" size="sm" className="-ml-2" onClick={onFocusRemote} disabled={!connected}>
          <KeyboardIcon aria-hidden /> Gõ phím vào trình duyệt từ xa
        </Button>
        <p>Bấm vào khung để điều khiển. Khi đang ở trong khung, mọi phím đều gửi sang trình duyệt từ xa; bấm chuột ra ngoài khung để dùng lại phím của trang này.</p>
        <p className="flex gap-1.5 lg:hidden"><LaptopIcon aria-hidden className="size-4 shrink-0" />Nên dùng máy tính có màn hình rộng (≥ 1024 px) để thao tác dễ hơn.</p>
      </div>
    </aside>
  );
}
