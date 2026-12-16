import { getRouteApi } from "@tanstack/react-router";

import type { ProfileStatus } from "@/api/types";
import { useHasRole } from "@/auth/RequireRole";
import { FilterSelect } from "@/components/common/FilterSelect";
import { LiveIndicator } from "@/components/common/LiveIndicator";
import { PageHeader } from "@/components/common/PageHeader";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/QueryState";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useRunEvents } from "@/features/events/useRunEvents";
import { useMeta } from "@/meta/useMeta";

import { ConcurrencyTab } from "./ConcurrencyTab";
import { CreateProfileDialog } from "./CreateProfileDialog";
import { HostsTab } from "./HostsTab";
import { PROFILE_STATUS_OPTIONS } from "./labels";
import { ProfileSheet } from "./ProfileSheet";
import { ProfilesTable } from "./ProfilesTable";
import type { ProfileTab } from "./search";
import { SetupGuide } from "./SetupGuide";
import { useBrowserProfiles } from "./useBrowserProfiles";

const routeApi = getRouteApi("/_auth/browser-profiles");

export function BrowserProfilesPage() {
  const search = routeApi.useSearch();
  const navigate = routeApi.useNavigate();
  const isAdmin = useHasRole("admin");
  const live = useRunEvents(); // profile.* / host.* events keep these tables fresh
  const tab: ProfileTab = search.tab === "hosts" && !isAdmin ? "profiles" : search.tab ?? "profiles";

  const setTab = (next: string) => void navigate({ search: (prev) => ({ ...prev, tab: next as ProfileTab }), replace: true });
  const openProfile = (id: number | undefined) => void navigate({ search: (prev) => ({ ...prev, profile: id }) });

  return (
    <div className="space-y-6">
      <PageHeader title="Trình duyệt & tài khoản"
        description="Mỗi profile là một tài khoản 1688 của khách hàng chạy trong trình duyệt riêng. Người vận hành đăng nhập và giải xác minh qua trình duyệt từ xa."
        actions={isAdmin ? <CreateProfileDialog onCreated={(id) => openProfile(id)} /> : undefined} />
      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList className="max-w-full overflow-x-auto">
            <TabsTrigger value="profiles">Profile</TabsTrigger>
            <TabsTrigger value="running">Đang chạy</TabsTrigger>
            {isAdmin && <TabsTrigger value="hosts">Máy chủ trình duyệt</TabsTrigger>}
          </TabsList>
          <LiveIndicator status={live} />
        </div>
        <TabsContent value="profiles"><ProfilesPanel status={search.status} onStatus={(status) => void navigate({ search: (prev) => ({ ...prev, status }), replace: true })} onOpen={openProfile} isAdmin={isAdmin} /></TabsContent>
        <TabsContent value="running"><ConcurrencyTab /></TabsContent>
        {isAdmin && <TabsContent value="hosts"><HostsTab /></TabsContent>}
      </Tabs>
      <ProfileSheet profileId={search.profile} onClose={() => openProfile(undefined)} />
    </div>
  );
}

interface ProfilesPanelProps {
  status: ProfileStatus | undefined;
  onStatus: (status: ProfileStatus | undefined) => void;
  onOpen: (id: number) => void;
  isAdmin: boolean;
}

function ProfilesPanel({ status, onStatus, onOpen, isAdmin }: ProfilesPanelProps) {
  const { data: meta } = useMeta();
  const profiles = useBrowserProfiles(status ? { status } : {});
  if (profiles.isPending) return <LoadingRows rows={3} />;
  if (profiles.isError) return <ErrorState message={profiles.error.message} onRetry={() => void profiles.refetch()} />;
  if (profiles.data.length === 0 && !status) return <SetupGuide isAdmin={isAdmin} />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <FilterSelect label="Trạng thái" value={status} options={PROFILE_STATUS_OPTIONS(meta)}
          onChange={(v) => onStatus(v as ProfileStatus | undefined)} />
      </div>
      {profiles.data.length === 0
        ? <EmptyState title="Không có profile nào ở trạng thái này" />
        : <ProfilesTable profiles={profiles.data} meta={meta} onOpen={onOpen} />}
    </div>
  );
}
