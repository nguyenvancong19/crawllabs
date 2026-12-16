import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  ArchiveIcon, LogInIcon, PlayIcon, PowerIcon, PowerOffIcon, ShieldCheckIcon, SquareIcon, type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import type { BrowserProfileListItem, ProfileAction } from "@/api/types";
import { useHasRole } from "@/auth/RequireRole";
import { errorMessage } from "@/components/common/errors";
import { stashClaim } from "@/features/human-tasks/claim-stash";
import { humanTaskKeys } from "@/features/human-tasks/useHumanTasks";

import { useProfileAction } from "./useBrowserProfiles";

export interface ProfileCommand {
  key: ProfileAction | "login";
  label: string;
  icon: LucideIcon;
  run: () => void;
  disabled?: boolean;
  /** Shown instead of running (e.g. backup is not implemented yet). */
  note?: string;
}

const ACTION_COPY: Record<ProfileAction, { label: string; icon: LucideIcon; done: string }> = {
  start: { label: "Khởi động", icon: PlayIcon, done: "Đã gửi lệnh khởi động trình duyệt." },
  stop: { label: "Dừng", icon: SquareIcon, done: "Đã gửi lệnh dừng trình duyệt." },
  "check-session": { label: "Kiểm phiên", icon: ShieldCheckIcon, done: "Đang kiểm tra phiên đăng nhập, kết quả sẽ cập nhật tự động." },
  enable: { label: "Bật", icon: PowerIcon, done: "Đã bật profile." },
  disable: { label: "Tắt", icon: PowerOffIcon, done: "Đã tắt profile." },
  backup: { label: "Sao lưu", icon: ArchiveIcon, done: "Đã gửi lệnh sao lưu." },
};

/**
 * "Đăng nhập": open (or take over) the profile's login task, then go to the shared VNC screen.
 * The claim's token is handed to the session page so its first connection does not re-claim.
 */
export function useOpenLoginSession(profileId: number) {
  const client = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: async () => {
      const claim = unwrap(await api.POST("/api/v1/browser-profiles/{profile_id}/login-session", { params: { path: { profile_id: profileId } } }));
      stashClaim(claim.task_id, claim);
      void client.invalidateQueries({ queryKey: humanTaskKeys.all });
      return claim.task_id;
    },
    onSuccess: (taskId) =>
      void navigate({ to: "/human-tasks/$taskId/session", params: { taskId: String(taskId) }, search: { from: "profiles" } }),
    onError: (error) => toast.error(errorMessage(error)),
  });
}

/** Commands for one profile, filtered by role (x-admin-actions) and current status. */
export function useProfileCommands(profile: BrowserProfileListItem): { commands: ProfileCommand[]; pending: boolean } {
  const isAdmin = useHasRole("admin");
  const action = useProfileAction(profile.id);
  const login = useOpenLoginSession(profile.id);
  const disabled = profile.status === "disabled";

  const runAction = (key: ProfileAction) => () =>
    action.mutate(key, {
      onSuccess: () => toast.success(ACTION_COPY[key].done, { description: profile.label }),
      onError: (error) => toast.error(errorMessage(error)),
    });
  const make = (key: ProfileAction): ProfileCommand => ({ key, label: ACTION_COPY[key].label, icon: ACTION_COPY[key].icon, run: runAction(key) });

  const commands: ProfileCommand[] = [];
  if (!disabled) {
    commands.push({ key: "login", label: "Đăng nhập", icon: LogInIcon, run: () => login.mutate() });
    commands.push(make("check-session"));
  }
  if (isAdmin) {
    if (disabled) commands.push(make("enable"));
    else commands.push(profile.running ? make("stop") : make("start"), make("disable"));
    commands.push({ ...make("backup"), disabled: true, note: "sắp có" });
  }
  return { commands, pending: action.isPending || login.isPending };
}
