import type { BrowserProfileDetail } from "@/api/types";
import { useHasRole } from "@/auth/RequireRole";
import { ErrorState, LoadingRows } from "@/components/common/QueryState";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatDateTime } from "@/lib/format";
import { useMeta } from "@/meta/useMeta";

import { ProfileSheetActions } from "./ProfileActions";
import { HostField } from "./HostField";
import { PagesBar, ProfileStatusBadge, RunningDot, SessionCell } from "./ProfileBits";
import { CookieSummaryTable, FactList, LimitsForm, LimitsSummary, SessionHistory, SheetSection } from "./ProfileSheetSections";
import { useBrowserProfile } from "./useBrowserProfiles";

/** Profile detail as a side sheet; `?profile=<id>` opens it so it can be linked. */
export function ProfileSheet({ profileId, onClose }: { profileId: number | undefined; onClose: () => void }) {
  const detail = useBrowserProfile(profileId);
  return (
    <Sheet open={profileId !== undefined} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-2xl">
        {detail.isPending ? (
          <>
            <SheetHeader><SheetTitle>Đang tải profile…</SheetTitle><SheetDescription className="sr-only">Đang tải</SheetDescription></SheetHeader>
            <div className="px-4"><LoadingRows rows={5} /></div>
          </>
        ) : detail.isError ? (
          <>
            <SheetHeader><SheetTitle>Không tải được</SheetTitle><SheetDescription className="sr-only">Lỗi</SheetDescription></SheetHeader>
            <div className="px-4"><ErrorState message={detail.error.message} onRetry={() => void detail.refetch()} /></div>
          </>
        ) : <ProfileBody profile={detail.data} />}
      </SheetContent>
    </Sheet>
  );
}

function ProfileBody({ profile }: { profile: BrowserProfileDetail }) {
  const { data: meta } = useMeta();
  const isAdmin = useHasRole("admin");
  const facts: Array<[string, React.ReactNode]> = [
    ["Máy chủ trình duyệt", isAdmin ? <HostField key="host" profile={profile} /> : profile.host_id],
    ["Trình duyệt trên máy chủ", <RunningDot key="running" running={profile.running} />],
    ["Trình duyệt", profile.engine],
    ["Ngôn ngữ / múi giờ", `${profile.locale} · ${profile.timezone}`],
    ["Cửa sổ", profile.window_size],
    ["Proxy", <span key="proxy" className="text-muted-foreground">Chưa bật (giai đoạn sau)</span>],
    ["Trang hôm nay", <PagesBar key="pages" today={profile.pages_today} limit={profile.pages_limit} className="max-w-60" />],
    ["Nghỉ đến", formatDateTime(profile.cooldown_until)],
    ["Dùng lần cuối", formatDateTime(profile.last_used_at)],
    ["Việc chờ người", String(profile.open_task_count)],
    ["Lỗi gần nhất", profile.last_error ?? "—"],
    ["Tạo lúc", formatDateTime(profile.created_at)],
  ];
  return (
    <>
      <SheetHeader className="gap-2 border-b pr-12">
        <div className="flex flex-wrap items-center gap-2">
          <ProfileStatusBadge meta={meta} status={profile.status} />
          <SessionCell ok={profile.session_ok} checkedAt={profile.session_checked_at} />
        </div>
        <SheetTitle className="text-xl [overflow-wrap:anywhere]">{profile.label}</SheetTitle>
        <SheetDescription>Tài khoản: {profile.account_label} · 1688</SheetDescription>
        <ProfileSheetActions profile={profile} />
      </SheetHeader>
      <div className="space-y-6 px-4 pb-8">
        <SheetSection title="Thông tin"><FactList rows={facts} /></SheetSection>
        <SheetSection title="Giới hạn tốc độ">
          {isAdmin ? <LimitsForm key={profile.id} profile={profile} /> : <LimitsSummary limits={profile.limits} />}
        </SheetSection>
        <SheetSection title="Lịch sử kiểm phiên"><SessionHistory entries={profile.session_history} /></SheetSection>
        {isAdmin && <SheetSection title="Cookie"><CookieSummaryTable profileId={profile.id} /></SheetSection>}
      </div>
    </>
  );
}
