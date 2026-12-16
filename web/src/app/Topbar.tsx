import { useNavigate } from "@tanstack/react-router";
import { LogOutIcon, UserIcon } from "lucide-react";

import { useAuth } from "@/auth/auth-context";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarTrigger } from "@/components/ui/sidebar";

const ROLE_LABEL = { admin: "Quản trị", operator: "Người dùng", viewer: "Chỉ xem" } as const;

export function Topbar() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const signOut = async () => {
    await logout();
    await navigate({ to: "/login" });
  };
  return (
    <header className="sticky top-0 z-10 flex h-14 items-center gap-3 border-b bg-card/95 px-4 backdrop-blur">
      <SidebarTrigger aria-label="Ẩn/hiện thanh điều hướng" />
      <div className="flex-1" />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="gap-2" title={user?.email}>
            <UserIcon aria-hidden className="size-4" />
            <span className="max-w-48 truncate">{user?.email}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel className="font-normal">
            <span className="block truncate text-sm">{user?.email}</span>
            <span className="text-xs text-muted-foreground">{user ? ROLE_LABEL[user.role] : ""}</span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void signOut()}>
            <LogOutIcon aria-hidden /> Đăng xuất
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}
