import { zodResolver } from "@hookform/resolvers/zod";
import { PlusIcon } from "lucide-react";
import { useId, useState } from "react";
import { Controller, FormProvider, useForm, type Path } from "react-hook-form";
import { toast } from "sonner";

import { ApiError } from "@/api/problem";
import { errorMessage } from "@/components/common/errors";
import { FormRow } from "@/components/common/FormRow";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { labelOf, useMeta } from "@/meta/useMeta";

import { LimitsFields } from "./LimitsFields";
import { createProfileSchema, DEFAULT_LIMITS, DEFAULT_TZ, toCreateBody, type CreateProfileValues } from "./schemas";
import { useBrowserHosts, useCreateProfile } from "./useBrowserProfiles";

const DEFAULTS: CreateProfileValues = {
  label: "", account_label: "", host_id: "", locale: "zh-CN", timezone: DEFAULT_TZ, limits: DEFAULT_LIMITS,
};
const FORM_FIELDS = new Set<string>(["label", "account_label", "host_id", "locale", "timezone"]);

/** Admin: register one 1688 account as a browser profile pinned to a browser host. */
export function CreateProfileDialog({ onCreated }: { onCreated: (id: number) => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const hosts = useBrowserHosts(open);
  const { data: meta } = useMeta();
  const create = useCreateProfile();
  const form = useForm<CreateProfileValues>({ resolver: zodResolver(createProfileSchema), defaultValues: DEFAULTS });
  const { register, control, handleSubmit, reset, setError, formState: { errors } } = form;

  const close = (next: boolean) => { setOpen(next); if (!next) reset(DEFAULTS); };
  const submit = handleSubmit((values) =>
    create.mutate(toCreateBody(values), {
      onSuccess: (profile) => {
        toast.success(`Đã tạo profile ${profile.label}`, { description: "Bước tiếp theo: Khởi động rồi Đăng nhập." });
        close(false);
        onCreated(profile.id);
      },
      onError: (error) => {
        const fields = error instanceof ApiError ? Object.entries(error.fieldErrors).filter(([key]) => FORM_FIELDS.has(key)) : [];
        fields.forEach(([key, message]) => setError(key as Path<CreateProfileValues>, { message }));
        if (fields.length === 0) toast.error(errorMessage(error));
      },
    }));

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogTrigger asChild><Button><PlusIcon aria-hidden /> Thêm profile</Button></DialogTrigger>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <FormProvider {...form}>
          <form onSubmit={submit} noValidate className="grid gap-5">
            <DialogHeader>
              <DialogTitle>Thêm profile trình duyệt 1688</DialogTitle>
              <DialogDescription>Mỗi profile là một tài khoản 1688 của khách hàng, chạy trong một trình duyệt riêng trên máy chủ trình duyệt.</DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormRow id={`${id}-label`} label="Tên profile" error={errors.label?.message} description="Ví dụ: 1688 · tài khoản chính.">
                <Input id={`${id}-label`} autoComplete="off" {...register("label")} />
              </FormRow>
              <FormRow id={`${id}-account`} label="Nhãn tài khoản" error={errors.account_label?.message}
                description="Chỉ để nhận biết (ví dụ: tên gợi nhớ, SĐT che bớt). Không nhập mật khẩu: mật khẩu chỉ gõ trong trình duyệt từ xa khi đăng nhập.">
                <Input id={`${id}-account`} autoComplete="off" spellCheck={false} {...register("account_label")} />
              </FormRow>
              <FormRow id={`${id}-host`} label="Máy chủ trình duyệt" error={errors.host_id?.message}
                description={hosts.data?.length === 0 ? "Chưa có máy chủ nào. Khởi động container browser-host và đăng ký trước." : undefined}>
                <Controller control={control} name="host_id" render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange} disabled={!hosts.data?.length}>
                    <SelectTrigger id={`${id}-host`} className="w-full">
                      <SelectValue placeholder={hosts.isPending ? "Đang tải…" : "Chọn máy chủ"} />
                    </SelectTrigger>
                    <SelectContent>
                      {hosts.data?.map((host) => (
                        <SelectItem key={host.id} value={host.id}>
                          {host.id} · {labelOf(meta, "host_status", host.status)} · {host.running}/{host.capacity}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )} />
              </FormRow>
              <FormRow id={`${id}-proxy`} label="Proxy" description="Proxy sẽ có ở giai đoạn sau; hiện profile đi thẳng từ máy chủ trình duyệt.">
                <Input id={`${id}-proxy`} value="Chưa bật" readOnly disabled />
              </FormRow>
              <FormRow id={`${id}-locale`} label="Ngôn ngữ trình duyệt" error={errors.locale?.message}>
                <Input id={`${id}-locale`} autoComplete="off" {...register("locale")} />
              </FormRow>
              <FormRow id={`${id}-tz`} label="Múi giờ trình duyệt" error={errors.timezone?.message}>
                <Input id={`${id}-tz`} autoComplete="off" {...register("timezone")} />
              </FormRow>
            </div>
            <LimitsFields />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => close(false)}>Hủy</Button>
              <Button type="submit" disabled={create.isPending}>{create.isPending && <Spinner />} Tạo profile</Button>
            </DialogFooter>
          </form>
        </FormProvider>
      </DialogContent>
    </Dialog>
  );
}
