import {
  ActivityIcon, BotIcon, InboxIcon, LayoutDashboardIcon, ListChecksIcon, MonitorSmartphoneIcon, NetworkIcon,
  PlayIcon, SlidersHorizontalIcon, UsersIcon, WalletIcon, type LucideIcon,
} from "lucide-react";

import type { Role } from "@/api/types";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  minRole: Role;
  badge?: "openHumanTasks" | "profilesNeedingLogin";
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Vận hành",
    items: [
      { to: "/", label: "Tổng quan", icon: LayoutDashboardIcon, minRole: "viewer" },
      { to: "/runs", label: "Lần chạy", icon: PlayIcon, minRole: "viewer" },
      { to: "/human-tasks", label: "Việc chờ người", icon: InboxIcon, minRole: "operator", badge: "openHumanTasks" },
    ],
  },
  {
    label: "Dữ liệu",
    items: [
      { to: "/reference-lists", label: "Danh sách đối chiếu", icon: ListChecksIcon, minRole: "operator" },
    ],
  },
  {
    label: "Hệ thống",
    items: [
      { to: "/configs", label: "Cấu hình", icon: SlidersHorizontalIcon, minRole: "admin" },
      { to: "/browser-profiles", label: "Trình duyệt & tài khoản", icon: MonitorSmartphoneIcon, minRole: "admin", badge: "profilesNeedingLogin" },
      { to: "/usage", label: "Chi phí LLM", icon: WalletIcon, minRole: "admin" },
      { to: "/settings/llm", label: "Nhà cung cấp LLM", icon: BotIcon, minRole: "admin" },
      { to: "/settings/sources", label: "Nguồn dữ liệu", icon: ActivityIcon, minRole: "admin" },
      { to: "/settings/proxies", label: "Proxy", icon: NetworkIcon, minRole: "admin" },
      { to: "/settings/users", label: "Người dùng", icon: UsersIcon, minRole: "admin" },
    ],
  },
];

export const adminPaths = new Set(NAV_GROUPS.flatMap(group =>
  group.items.filter(item => item.minRole === "admin").map(item => item.to)));
