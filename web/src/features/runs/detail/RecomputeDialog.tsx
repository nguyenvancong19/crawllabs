import { RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import type { ConfigKind, Role, RunDetail } from "@/api/types";
import { useAuth } from "@/auth/auth-context";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { canEditKind, CONFIG_KINDS } from "@/features/configs/config-kinds";
import { useActiveConfigs } from "@/features/configs/useConfigs";
import { labelOf, useMeta } from "@/meta/useMeta";

import { useRecompute } from "./useRunDetail";

interface Candidate {
  kind: ConfigKind;
  runVersion: number | undefined;
  activeVersion: number;
}

/** Config kinds whose active version differs from what this run used and that this role may pin. */
export function recomputeCandidates(run: RunDetail, active: Partial<Record<ConfigKind, { id: number }>> | undefined, role?: Role): Candidate[] {
  if (!active) return [];
  return CONFIG_KINDS.filter((kind) => role === undefined || canEditKind(role, kind)).flatMap((kind) => {
    const current = active[kind];
    const runVersion = run.config_versions[kind];
    return current && current.id !== runVersion ? [{ kind, runVersion, activeVersion: current.id }] : [];
  });
}

export function RecomputeDialog({ run }: { run: RunDetail }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<ConfigKind>>(new Set());
  const { data: meta } = useMeta();
  const active = useActiveConfigs();
  const recompute = useRecompute(run.id);
  const { user } = useAuth();
  const candidates = recomputeCandidates(run, active.data, user?.role);

  const toggle = (kind: ConfigKind, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(kind);
      else next.delete(kind);
      return next;
    });

  const submit = () => {
    const overrides = Object.fromEntries(candidates.filter((c) => picked.has(c.kind)).map((c) => [c.kind, c.activeVersion]));
    recompute.mutate(overrides, { onSuccess: () => { setOpen(false); setPicked(new Set()); } });
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm"><RefreshCwIcon aria-hidden /> Tính lại</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Tính lại kết quả</DialogTitle>
          <DialogDescription>
            Chấm điểm và phân loại lại từ dữ liệu đã thu thập — không chạy thêm truy vấn tìm kiếm, nên không tốn phí SERP.
            Cấu hình mới chỉ tự áp dụng cho lần chạy tạo sau đó; với lần chạy này, hãy chọn version muốn áp dụng bên dưới.
          </DialogDescription>
        </DialogHeader>
        {active.isPending ? <Spinner /> : candidates.length === 0 ? (
          <p className="text-sm text-muted-foreground">Lần chạy đang dùng đúng các version đang kích hoạt. Tính lại sẽ dùng cấu hình hiện có.</p>
        ) : (
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium">Áp dụng version mới (không bắt buộc)</legend>
            {candidates.map((c) => (
              <label key={c.kind} className="flex items-center gap-3 rounded-lg border p-2.5 text-sm">
                <Checkbox checked={picked.has(c.kind)} onCheckedChange={(on) => toggle(c.kind, on === true)} />
                <span className="flex-1 font-medium">{labelOf(meta, "config_kind", c.kind)}</span>
                <span className="tabular text-xs text-muted-foreground">v{c.runVersion ?? "?"} → v{c.activeVersion}</span>
              </label>
            ))}
          </fieldset>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Đóng</Button>
          <Button onClick={submit} disabled={recompute.isPending}>{recompute.isPending && <Spinner />} Tính lại</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
