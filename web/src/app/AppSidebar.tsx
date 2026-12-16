import { Link } from "@tanstack/react-router";
import { BoxesIcon } from "lucide-react";

import { useAuth } from "@/auth/auth-context";
import { hasRole } from "@/auth/roles";
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader,
  SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarRail,
} from "@/components/ui/sidebar";

import { NAV_GROUPS, type NavItem } from "./navigation";
import { useOpenHumanTaskCount, useProfilesNeedingLoginCount } from "./useOpenHumanTasks";

const BADGE_LABEL: Record<NonNullable<NavItem["badge"]>, (n: number) => string> = {
  openHumanTasks: (n) => `${n} việc đang chờ`,
  profilesNeedingLogin: (n) => `${n} profile cần đăng nhập`,
};

function NavLink({ item, badge }: { item: NavItem; badge?: number }) {
  const Icon = item.icon;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild tooltip={item.label}>
        <Link to={item.to} activeOptions={{ exact: item.to === "/" }} activeProps={{ "data-active": true, "aria-current": "page" }}>
          <Icon aria-hidden />
          <span>{item.label}</span>
        </Link>
      </SidebarMenuButton>
      {badge && item.badge ? <SidebarMenuBadge aria-label={BADGE_LABEL[item.badge](badge)}>{badge}</SidebarMenuBadge> : null}
    </SidebarMenuItem>
  );
}

export function AppSidebar() {
  const { user } = useAuth();
  const badges: Record<NonNullable<NavItem["badge"]>, number | undefined> = {
    openHumanTasks: useOpenHumanTaskCount(),
    profilesNeedingLogin: useProfilesNeedingLoginCount(),
  };
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <Link to={user?.role === "admin" ? "/configs" : "/runs"} aria-label="SourcingHub — trang chủ" className="flex items-center gap-2.5 rounded-md px-2 py-1.5">
          <span className="grid size-8 place-items-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
            <BoxesIcon aria-hidden className="size-4" />
          </span>
          <span className="grid leading-tight group-data-[collapsible=icon]:hidden">
            <span className="text-sm font-semibold text-sidebar-accent-foreground">SourcingHub</span>
            <span className="text-xs text-sidebar-muted">Tìm nguồn hàng và xưởng gia công</span>
          </span>
        </Link>
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label="Điều hướng chính" className="contents">
        {NAV_GROUPS.map((group) => {
          const items = group.items.filter((item) => user?.role === "admin" ? item.minRole === "admin" : hasRole(user?.role, item.minRole));
          if (items.length === 0) return null;
          return (
            <SidebarGroup key={group.label}>
              <SidebarGroupLabel className="text-sidebar-muted">{group.label}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {items.map((item) => (
                    <NavLink key={item.to} item={item} badge={item.badge ? badges[item.badge] : undefined} />
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          );
        })}
        </nav>
      </SidebarContent>
      <SidebarFooter className="text-xs text-sidebar-muted group-data-[collapsible=icon]:hidden">v0.1.0</SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
