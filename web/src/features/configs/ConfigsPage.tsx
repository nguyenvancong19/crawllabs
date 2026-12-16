import { getRouteApi } from "@tanstack/react-router";
import { InfoIcon, LockIcon } from "lucide-react";

import type { ConfigKind, ConfigVersionOut, Meta } from "@/api/types";
import { useAuth } from "@/auth/auth-context";
import { PageHeader } from "@/components/common/PageHeader";
import { ErrorState, LoadingRows } from "@/components/common/QueryState";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { labelOf, useMeta } from "@/meta/useMeta";

import { ADMIN_ONLY_KINDS, CONFIG_KINDS, canEditKind } from "./config-kinds";
import { ConfigEditor } from "./ConfigEditor";
import { ConfigVersions } from "./ConfigVersions";
import { useActiveConfigs, useConfigVersion } from "./useConfigs";

const routeApi = getRouteApi("/_auth/configs");

export function ConfigsPage() {
  const { data: meta } = useMeta();
  const active = useActiveConfigs();
  const search = routeApi.useSearch();
  const navigate = routeApi.useNavigate();
  const kind: ConfigKind = search.kind ?? "keywords";
  const select = (next: ConfigKind) => void navigate({ search: { kind: next } });

  return (
    <div className="space-y-6">
      <PageHeader title="Cấu hình" description="Mỗi lần lưu tạo một version mới, không ghi đè. Bạn có thể xem lại và kích hoạt version cũ bất cứ lúc nào." />
      <p className="flex gap-2 rounded-xl border border-[var(--tone-info-bg)] bg-[var(--tone-info-bg)]/60 p-3 text-sm text-[var(--tone-info-fg)]">
        <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span>
          Version mới được kích hoạt <strong>chỉ áp dụng cho lần chạy tạo sau đó</strong>. Muốn áp dụng cho lần chạy đã có, mở lần chạy đó và bấm
          “Tính lại”, rồi chọn version cần dùng.
        </span>
      </p>
      {active.isPending ? <LoadingRows /> : active.isError ? (
        <ErrorState message={active.error.message} onRetry={() => void active.refetch()} />
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[15rem_minmax(0,1fr)] xl:grid-cols-[15rem_minmax(0,1fr)_18rem]">
          <KindList meta={meta} active={active.data} selected={kind} onSelect={select} />
          <KindPanel kind={kind} activeVersion={active.data[kind]} meta={meta} />
        </div>
      )}
    </div>
  );
}

interface KindListProps {
  meta: Meta | undefined;
  active: Partial<Record<ConfigKind, ConfigVersionOut>>;
  selected: ConfigKind;
  onSelect: (kind: ConfigKind) => void;
}

function KindList({ meta, active, selected, onSelect }: KindListProps) {
  const { user } = useAuth();
  return (
    <nav aria-label="Loại cấu hình" className="lg:sticky lg:top-20">
      <ul className="flex gap-1.5 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible">
        {CONFIG_KINDS.map((kind) => {
          const current = kind === selected;
          return (
            <li key={kind} className="shrink-0">
              <button type="button" onClick={() => onSelect(kind)} aria-current={current ? "page" : undefined}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors hover:border-primary/50",
                  current ? "border-primary bg-accent text-accent-foreground" : "bg-card",
                )}>
                <span className="flex-1 font-medium whitespace-nowrap">{labelOf(meta, "config_kind", kind)}</span>
                {!canEditKind(user?.role, kind) && <LockIcon aria-label="Chỉ xem" className="size-3.5 text-muted-foreground" />}
                <span className="tabular text-xs text-muted-foreground">{active[kind] ? `v${active[kind].id}` : "—"}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function KindPanel({ kind, activeVersion, meta }: { kind: ConfigKind; activeVersion: ConfigVersionOut | undefined; meta: Meta | undefined }) {
  const { user } = useAuth();
  const search = routeApi.useSearch();
  const navigate = routeApi.useNavigate();
  const versionId = search.version ?? activeVersion?.id;
  const version = useConfigVersion(kind, versionId);
  const canEdit = canEditKind(user?.role, kind);
  const view = (id: number) => void navigate({ search: { kind, version: id } });
  const reason = ADMIN_ONLY_KINDS.has(kind) ? "Chỉ Quản trị viên được sửa loại cấu hình này." : "Cần vai trò Vận hành để sửa cấu hình.";

  return (
    <>
      <section aria-labelledby="kind-title" className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="kind-title" className="text-lg font-semibold">{labelOf(meta, "config_kind", kind)}</h2>
          {activeVersion && (
            <p className="text-xs text-muted-foreground">
              Đang kích hoạt v{activeVersion.id} · {activeVersion.created_by ?? "hệ thống"} · {formatDateTime(activeVersion.created_at)}
            </p>
          )}
        </div>
        {!canEdit && <p className="text-sm text-muted-foreground"><LockIcon aria-hidden className="mr-1 inline size-3.5" />{reason}</p>}
        <EditorSlot kind={kind} query={version} hasVersion={versionId !== undefined} readOnly={!canEdit} onSaved={view} />
      </section>
      <aside aria-labelledby="versions-title" className="space-y-2 lg:col-start-2 xl:col-start-auto">
        <h2 id="versions-title" className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Lịch sử version</h2>
        <ConfigVersions kind={kind} selectedId={versionId} canEdit={canEdit} onView={view} />
      </aside>
    </>
  );
}

interface EditorSlotProps {
  kind: ConfigKind;
  query: ReturnType<typeof useConfigVersion>;
  hasVersion: boolean;
  readOnly: boolean;
  onSaved: (versionId: number) => void;
}

function EditorSlot({ kind, query, hasVersion, readOnly, onSaved }: EditorSlotProps) {
  if (!hasVersion) return <p className="text-sm text-muted-foreground">Chưa có version nào.</p>;
  if (query.isPending) return <LoadingRows rows={4} />;
  if (query.isError) return <ErrorState message={query.error.message} onRetry={() => void query.refetch()} />;
  return <ConfigEditor key={`${kind}-${query.data.id}`} kind={kind} version={query.data} readOnly={readOnly} onSaved={onSaved} />;
}
