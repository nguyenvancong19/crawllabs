import {
  ActivityIcon, BotIcon, CalendarClockIcon, InboxIcon, LayoutDashboardIcon, ListChecksIcon, MonitorSmartphoneIcon, NetworkIcon,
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
      { to: "/human-tasks", label: "Việc chờ người", icon: InboxIcon, minRole: "admin", badge: "openHumanTasks" },
    ],
  },
  {
    label: "Dữ liệu",
    items: [
      { to: "/reference-lists", label: "Danh sách đối chiếu", icon: ListChecksIcon, minRole: "admin" },
      { to: "/configs", label: "Cấu hình", icon: SlidersHorizontalIcon, minRole: "admin" },
    ],
  },
  {
    label: "Hệ thống",
    items: [
      { to: "/browser-profiles", label: "Trình duyệt & tài khoản", icon: MonitorSmartphoneIcon, minRole: "admin", badge: "profilesNeedingLogin" },
      { to: "/usage", label: "Chi phí", icon: WalletIcon, minRole: "admin" },
      { to: "/schedules", label: "Lịch chạy", icon: CalendarClockIcon, minRole: "admin" },
      { to: "/settings/llm", label: "Nhà cung cấp LLM", icon: BotIcon, minRole: "admin" },
      { to: "/settings/sources", label: "Nguồn dữ liệu", icon: ActivityIcon, minRole: "admin" },
      { to: "/settings/proxies", label: "Proxy", icon: NetworkIcon, minRole: "admin" },
      { to: "/settings/users", label: "Người dùng", icon: UsersIcon, minRole: "admin" },
    ],
  },
];
