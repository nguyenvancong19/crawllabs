import { useId, useState } from "react";
import { toast } from "sonner";

import type { BrowserProfileDetail } from "@/api/types";
import { errorMessage } from "@/components/common/errors";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useMeta } from "@/meta/useMeta";

import { hostStatusLabel } from "./labels";
import { useBrowserHosts, usePatchProfile } from "./useBrowserProfiles";

/** The API only moves a profile to another host while its browser is stopped and it is not crawling. */
export function canChangeHost(profile: Pick<BrowserProfileDetail, "running" | "status">): boolean {
  return !profile.running && profile.status !== "busy";
}

/** Admin: move the profile to another browser host (only while stopped). */
export function HostField({ profile }: { profile: BrowserProfileDetail }) {
  const id = useId();
  const editable = canChangeHost(profile);
  const hosts = useBrowserHosts(editable);
  const { data: meta } = useMeta();
  const patch = usePatchProfile(profile.id);
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? profile.host_id;

  if (!editable) {
    return (
      <span>
        {profile.host_id}
        <span className="block text-xs text-muted-foreground">Dừng trình duyệt (và đợi hết lượt chạy) để đổi máy chủ.</span>
      </span>
    );
  }
  const save = () => patch.mutate({ host_id: value }, {
    onSuccess: (detail) => { setDraft(null); toast.success(`Đã chuyển profile sang ${detail.host_id}.`); },
    onError: (error) => toast.error(errorMessage(error)),
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="sr-only">Máy chủ trình duyệt của {profile.label}</label>
      <Select value={value} onValueChange={setDraft}>
        <SelectTrigger id={id} size="sm" className="w-56"><SelectValue /></SelectTrigger>
        <SelectContent>
          {hosts.data?.map((host) => (
            <SelectItem key={host.id} value={host.id}>{host.id} · {hostStatusLabel(meta, host.status)}</SelectItem>
          )) ?? <SelectItem value={profile.host_id}>{profile.host_id}</SelectItem>}
        </SelectContent>
      </Select>
      {value !== profile.host_id && (
        <Button size="sm" onClick={save} disabled={patch.isPending}>{patch.isPending && <Spinner />} Đổi máy chủ</Button>
      )}
    </div>
  );
}
