import { getRouteApi } from "@tanstack/react-router";
import { SearchIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { FilterSelect } from "@/components/common/FilterSelect";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { labelOf, useMeta } from "@/meta/useMeta";

import type { RunDetailSearch } from "../detail/search";

const routeApi = getRouteApi("/_auth/runs/$runId");
const SEARCH_DEBOUNCE_MS = 350;

const SORTS = [
  { value: "-score", label: "Điểm cao → thấp" }, { value: "score", label: "Điểm thấp → cao" },
  { value: "rank", label: "Hạng shortlist" }, { value: "name", label: "Tên A → Z" },
];
const LEAD_SORTS = [...SORTS, { value: "group", label: "Nhóm ưu tiên" }];

/** Filters live in the URL so a filtered list can be shared or reloaded. `lead`: the snapshot has groups A–D. */
export function SupplierFilters({ lead = false }: { lead?: boolean }) {
  const search = routeApi.useSearch();
  const navigate = routeApi.useNavigate();
  const { data: meta } = useMeta();
  const [text, setText] = useState(search.q ?? "");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const update = (patch: Partial<RunDetailSearch>) =>
    void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });

  const onText = (value: string) => {
    setText(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => update({ q: value.trim() || undefined }), SEARCH_DEBOUNCE_MS);
  };

  const enumOptions = (group: string) => Object.keys(meta?.labels[group] ?? {}).map((key) => ({ value: key, label: labelOf(meta, group, key) }));

  return (
    <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-3">
      <div className="grid min-w-48 flex-1 gap-1">
        <Label htmlFor="supplier-q" className="text-xs text-muted-foreground">Tìm theo tên</Label>
        <div className="relative">
          <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input id="supplier-q" type="search" className="h-8 pl-8" value={text} maxLength={200} placeholder="Tên hoặc tên pháp lý"
            onChange={(event) => onText(event.target.value)} />
        </div>
      </div>
      <FilterSelect label="Loại hình" value={search.type} onChange={(type) => update({ type })} options={enumOptions("supplier_type")} />
      <FilterSelect label="Rủi ro" value={search.flag} onChange={(flag) => update({ flag: flag as RunDetailSearch["flag"] })} options={enumOptions("flag_level")} />
      <FilterSelect label="Xác minh" value={search.verification} options={enumOptions("verification_status")}
        onChange={(verification) => update({ verification: verification as RunDetailSearch["verification"] })} />
      <FilterSelect label="Mới" value={search.is_new === undefined ? undefined : String(search.is_new)}
        options={[{ value: "true", label: "Chỉ NCC mới" }, { value: "false", label: "Đã gặp trước đây" }]}
        onChange={(value) => update({ is_new: value === undefined ? undefined : value === "true" })} />
      {lead && <>
        <FilterSelect label="Nhóm" value={search.group} options={enumOptions("priority_group")}
          onChange={(group) => update({ group: group as RunDetailSearch["group"] })} />
        <FilterSelect label="Theo dõi" value={search.follow_up} options={enumOptions("follow_up")}
          onChange={(followUp) => update({ follow_up: followUp as RunDetailSearch["follow_up"] })} />
      </>}
      <FilterSelect label="Sắp xếp" value={search.sort} allLabel="Mặc định" options={lead ? LEAD_SORTS : SORTS}
        onChange={(sort) => update({ sort: sort as RunDetailSearch["sort"] })} />
    </div>
  );
}
