import { useId } from "react";
import { Controller, useFormContext, useWatch } from "react-hook-form";

import { FormRow } from "@/components/common/FormRow";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

import type { LimitsFormValues } from "./schemas";

/** Any form that nests the limits under `limits` (create dialog and detail sheet). */
interface LimitsHost {
  limits: LimitsFormValues;
}

/** Crawl-pace limits of one 1688 account. Must sit inside a react-hook-form FormProvider. */
export function LimitsFields({ hideLegend = false }: { hideLegend?: boolean }) {
  const id = useId();
  const { register, control, formState: { errors } } = useFormContext<LimitsHost>();
  const e = errors.limits;
  const hoursOn = useWatch({ control, name: "limits.active_hours_on" });
  const num = { valueAsNumber: true } as const;

  return (
    <fieldset className="grid gap-4">
      <legend className={hideLegend ? "sr-only" : "mb-2 text-sm font-semibold"}>Giới hạn tốc độ</legend>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormRow id={`${id}-pph`} label="Số trang mỗi giờ" error={e?.pages_per_hour?.message} description="1–600. Càng thấp càng an toàn cho tài khoản.">
          <Input id={`${id}-pph`} type="number" inputMode="numeric" min={1} max={600} {...register("limits.pages_per_hour", num)} />
        </FormRow>
        <FormRow id={`${id}-shops`} label="Số shop tối đa mỗi truy vấn" error={e?.max_shops_per_query?.message} description="1–200.">
          <Input id={`${id}-shops`} type="number" inputMode="numeric" min={1} max={200} {...register("limits.max_shops_per_query", num)} />
        </FormRow>
        <FormRow id={`${id}-dmin`} label="Nghỉ giữa hai trang: tối thiểu (giây)" error={e?.delay_min?.message}>
          <Input id={`${id}-dmin`} type="number" inputMode="decimal" min={0} step="0.5" {...register("limits.delay_min", num)} />
        </FormRow>
        <FormRow id={`${id}-dmax`} label="Nghỉ giữa hai trang: tối đa (giây)" error={e?.delay_max?.message}>
          <Input id={`${id}-dmax`} type="number" inputMode="decimal" min={0} step="0.5" {...register("limits.delay_max", num)} />
        </FormRow>
      </div>
      <div className="grid gap-3 rounded-lg border p-3">
        <div className="flex items-center gap-3">
          <Controller control={control} name="limits.active_hours_on" render={({ field }) => (
            <Switch id={`${id}-hours`} checked={field.value} onCheckedChange={field.onChange} />
          )} />
          <Label htmlFor={`${id}-hours`}>Chỉ chạy trong khung giờ</Label>
        </div>
        {hoursOn && (
          <div className="grid gap-4 sm:grid-cols-3">
            <FormRow id={`${id}-start`} label="Từ (HH:MM)" error={e?.active_start?.message}>
              <Input id={`${id}-start`} type="time" {...register("limits.active_start")} />
            </FormRow>
            <FormRow id={`${id}-end`} label="Đến (HH:MM)" error={e?.active_end?.message}>
              <Input id={`${id}-end`} type="time" {...register("limits.active_end")} />
            </FormRow>
            <FormRow id={`${id}-tz`} label="Múi giờ" error={e?.active_tz?.message}>
              <Input id={`${id}-tz`} autoComplete="off" {...register("limits.active_tz")} />
            </FormRow>
          </div>
        )}
      </div>
    </fieldset>
  );
}
