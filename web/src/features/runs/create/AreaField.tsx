import { useEffect, useId, useState } from "react";
import { Controller, type Control } from "react-hook-form";

import type { Meta, RegionItem } from "@/api/types";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

import type { CreateRunValues } from "./create-run-schema";
import { regionLabel, useRegions } from "./useArea";

type Mode = "preset" | "region";
const WHOLE = "whole";

interface AreaFieldProps {
  control: Control<CreateRunValues>;
  meta: Meta;
  error?: string;
  /** Human-readable area for the summary (null while nothing is chosen). */
  onLabel: (label: string | null) => void;
}

/** Search area: a configured city, or any province / city / district of mainland China. */
export function AreaField({ control, meta, error, onLabel }: AreaFieldProps) {
  return (
    <Controller control={control} name="city_key" render={({ field }) => (
      <AreaPicker value={field.value} onChange={field.onChange} meta={meta} error={error} onLabel={onLabel} />
    )} />
  );
}

interface PickerProps {
  value: string;
  onChange: (value: string) => void;
  meta: Meta;
  error?: string;
  onLabel: (label: string | null) => void;
}

function AreaPicker({ value, onChange, meta, error, onLabel }: PickerProps) {
  const id = useId();
  const configured = meta.cities.some((c) => c.key === value);
  const [mode, setMode] = useState<Mode>(meta.cities.length === 0 || (value !== "" && !configured) ? "region" : "preset");
  const errorId = error ? `${id}-error` : undefined;

  const switchTo = (next: Mode) => {
    if (next === mode) return;
    setMode(next);
    onChange("");
    onLabel(null);
  };

  return (
    <div className="grid gap-3">
      <fieldset className="grid gap-1.5">
        <legend className="mb-1.5 text-sm font-medium">Khu vực tìm kiếm</legend>
        <div className="inline-flex w-fit rounded-lg border bg-muted/40 p-0.5" role="radiogroup" aria-label="Cách chọn khu vực">
          {([["preset", "Thành phố có sẵn"], ["region", "Theo tỉnh / thành / quận"]] as const).map(([key, label]) => (
            <label key={key} className={cn(
              "cursor-pointer rounded-md px-3 py-1.5 text-sm transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50",
              mode === key ? "bg-card font-medium shadow-sm" : "text-muted-foreground hover:text-foreground",
              key === "preset" && meta.cities.length === 0 && "hidden",
            )}>
              <input type="radio" name={`${id}-mode`} value={key} checked={mode === key} onChange={() => switchTo(key)} className="sr-only" />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      {mode === "preset" ? (
        <div className="grid max-w-xs gap-1.5">
          <Label htmlFor={`${id}-city`}>Thành phố</Label>
          <Select value={value || undefined} onValueChange={(key) => {
            onChange(key);
            onLabel(meta.cities.find((c) => c.key === key)?.label ?? key);
          }}>
            <SelectTrigger id={`${id}-city`} className="w-full" aria-invalid={!!error} aria-describedby={errorId}>
              <SelectValue placeholder="Chọn thành phố" />
            </SelectTrigger>
            <SelectContent>
              {meta.cities.map((c) => <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      ) : (
        <RegionCascade value={value} onChange={onChange} onLabel={onLabel} invalid={!!error} describedBy={errorId} />
      )}
      {error && <p id={errorId} className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

interface CascadeProps {
  value: string;
  onChange: (value: string) => void;
  onLabel: (label: string | null) => void;
  invalid: boolean;
  describedBy?: string;
}

/** Province → city → district (optional); the value is the most specific code chosen. */
function RegionCascade({ value, onChange, onLabel, invalid, describedBy }: CascadeProps) {
  const [province, setProvince] = useState(value.slice(0, 2));
  const [city, setCity] = useState(value.length >= 4 ? value.slice(0, 4) : "");
  const [district, setDistrict] = useState(value.length === 6 ? value : "");
  const provinces = useRegions(null);
  const provinceItem = provinces.data?.find((r) => r.code === province);
  const cities = useRegions(province || null, !!provinceItem?.has_children);
  const cityItem = cities.data?.find((r) => r.code === city);
  const districts = useRegions(city || null, !!cityItem?.has_children);
  const districtItem = districts.data?.find((r) => r.code === district);

  const chosen = [provinceItem, cityItem, districtItem].filter((r): r is RegionItem => !!r);
  const label = chosen.length > 0 ? chosen.map(regionLabel).join(" · ") : null;
  useEffect(() => onLabel(label), [label, onLabel]);

  // "Cả tỉnh" / "Cả thành phố" keep the parent's code as the area.
  const pick = (level: 1 | 2 | 3, code: string) => {
    const next = code === WHOLE ? "" : code;
    if (level === 1) {
      setProvince(next);
      setCity("");
      setDistrict("");
      onChange(next);
    } else if (level === 2) {
      setCity(next);
      setDistrict("");
      onChange(next || province);
    } else {
      setDistrict(next);
      onChange(next || city);
    }
  };

  return (
    <div className="flex flex-wrap gap-3">
      <RegionSelect label="Tỉnh / thành phố trực thuộc TW" items={provinces.data} loading={provinces.isPending}
        value={province} onValueChange={(code) => pick(1, code)} invalid={invalid && !province} describedBy={describedBy} />
      {provinceItem?.has_children && (
        <RegionSelect label="Thành phố" items={cities.data} loading={cities.isPending} value={city}
          onValueChange={(code) => pick(2, code)} wholeLabel="Cả tỉnh" />
      )}
      {cityItem?.has_children && (
        <RegionSelect label="Quận / huyện (tùy chọn)" items={districts.data} loading={districts.isPending} value={district}
          onValueChange={(code) => pick(3, code)} wholeLabel="Cả thành phố" />
      )}
      <p className="sr-only" aria-live="polite">{label ? `Đã chọn: ${label}` : ""}</p>
    </div>
  );
}

interface RegionSelectProps {
  label: string;
  items: RegionItem[] | undefined;
  loading: boolean;
  value: string;
  onValueChange: (code: string) => void;
  /** Offers "the whole parent area" instead of a sub-region. */
  wholeLabel?: string;
  invalid?: boolean;
  describedBy?: string;
}

function RegionSelect({ label, items, loading, value, onValueChange, wholeLabel, invalid, describedBy }: RegionSelectProps) {
  const id = useId();
  return (
    <div className="grid min-w-44 flex-1 gap-1.5 sm:max-w-64">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value || (wholeLabel ? WHOLE : undefined)} onValueChange={onValueChange} disabled={loading}>
        <SelectTrigger id={id} className="w-full" aria-invalid={invalid} aria-describedby={describedBy}>
          <SelectValue placeholder={loading ? "Đang tải…" : "Chọn"} />
        </SelectTrigger>
        <SelectContent>
          {wholeLabel && <SelectItem value={WHOLE}>{wholeLabel}</SelectItem>}
          {(items ?? []).map((r) => <SelectItem key={r.code} value={r.code}>{regionLabel(r)}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}
