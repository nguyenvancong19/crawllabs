import type { HostStatus, Meta, ProfileStatus, SlotState } from "@/api/types";

/** Fallbacks for when /meta has no label (older API); /meta always wins. */
const PROFILE_STATUS: Record<ProfileStatus, string> = {
  draft: "Mới tạo", needs_login: "Cần đăng nhập", ready: "Sẵn sàng", busy: "Đang chạy", cooling_down: "Đang nghỉ",
  disabled: "Đã tắt", error: "Lỗi",
};
const HOST_STATUS: Record<HostStatus, string> = { online: "Trực tuyến", degraded: "Chập chờn", offline: "Mất kết nối" };
const SLOT_STATE: Record<SlotState, string> = {
  crawling: "Đang thu thập", idle: "Rảnh", login_needed: "Chờ đăng nhập", cooling_down: "Đang nghỉ", disabled: "Đã tắt", error: "Lỗi",
};

export const profileStatusLabel = (meta: Meta | undefined, status: ProfileStatus) =>
  meta?.labels.profile_status?.[status] ?? PROFILE_STATUS[status] ?? status;

export const hostStatusLabel = (meta: Meta | undefined, status: HostStatus) =>
  meta?.labels.host_status?.[status] ?? HOST_STATUS[status] ?? status;

export const slotStateLabel = (meta: Meta | undefined, state: SlotState) =>
  meta?.labels.slot_state?.[state] ?? SLOT_STATE[state] ?? state;

export const PROFILE_STATUS_OPTIONS = (meta: Meta | undefined) =>
  (Object.keys(PROFILE_STATUS) as ProfileStatus[]).map((value) => ({ value, label: profileStatusLabel(meta, value) }));
