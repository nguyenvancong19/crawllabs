import { EllipsisIcon } from "lucide-react";

import type { BrowserProfileListItem } from "@/api/types";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";

import { useProfileCommands, type ProfileCommand } from "./useProfileCommands";

function CommandLabel({ command }: { command: ProfileCommand }) {
  const Icon = command.icon;
  return (
    <>
      <Icon aria-hidden /> {command.label}
      {command.note && <span className="ml-auto text-xs text-muted-foreground">({command.note})</span>}
    </>
  );
}

/** Table row: "Đăng nhập" stands out when the profile needs it; everything else in a menu. */
export function ProfileRowActions({ profile, onOpen }: { profile: BrowserProfileListItem; onOpen: () => void }) {
  const { commands, pending } = useProfileCommands(profile);
  const login = commands.find((c) => c.key === "login");
  const rest = commands.filter((c) => c !== login || profile.status !== "needs_login");
  return (
    <div className="flex items-center justify-end gap-1">
      {pending && <Spinner aria-label="Đang gửi lệnh" />}
      {login && profile.status === "needs_login" && (
        <Button size="sm" onClick={login.run} disabled={pending}><CommandLabel command={login} /></Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={`Thao tác với ${profile.label}`}><EllipsisIcon aria-hidden /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel className="max-w-56 truncate">{profile.label}</DropdownMenuLabel>
          <DropdownMenuItem onSelect={onOpen}>Xem chi tiết</DropdownMenuItem>
          {rest.length > 0 && <DropdownMenuSeparator />}
          {rest.map((command) => (
            <DropdownMenuItem key={command.key} disabled={command.disabled || pending} onSelect={command.run}>
              <CommandLabel command={command} />
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Detail sheet: every allowed command as a visible button. */
export function ProfileSheetActions({ profile }: { profile: BrowserProfileListItem }) {
  const { commands, pending } = useProfileCommands(profile);
  if (commands.length === 0) return null;
  return (
    <div role="group" aria-label="Thao tác với profile" className="flex flex-wrap gap-2">
      {commands.map((command) => (
        <Button key={command.key} size="sm" variant={command.key === "login" ? "default" : "outline"}
          disabled={command.disabled || pending} onClick={command.run}>
          <CommandLabel command={command} />
        </Button>
      ))}
    </div>
  );
}
