import { zodResolver } from "@hookform/resolvers/zod";
import { KeyRoundIcon, PlayIcon } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";

import type { LlmProviderOut, LlmTestResult } from "@/api/types";
import { errorMessage } from "@/components/common/errors";
import { PageHeader } from "@/components/common/PageHeader";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { formatDateTime, formatInt } from "@/lib/format";

import { apiKeySchema, llmTestSchema, type ApiKeyValues } from "./schemas";
import { useLlmProviders, useSetLlmSecret, useTestLlm } from "./useSettings";

const PROVIDER_NAME: Record<string, string> = { anthropic: "Anthropic", openai: "OpenAI", deepseek: "DeepSeek", google: "Google" };

export function LlmSettingsPage() {
  const providers = useLlmProviders();
  return (
    <div className="space-y-6">
      <PageHeader title="Nhà cung cấp LLM" description="API key được mã hóa phía máy chủ và không bao giờ hiển thị lại. Chọn model cho từng bước trong cấu hình “Mô hình LLM”." />
      {providers.isPending ? <LoadingRows rows={3} /> : providers.isError ? (
        <ErrorState message={providers.error.message} onRetry={() => void providers.refetch()} />
      ) : providers.data.length === 0 ? <EmptyState title="Chưa khai báo nhà cung cấp nào" /> : (
        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {providers.data.map((p) => <ProviderCard key={p.name} provider={p} />)}
        </ul>
      )}
    </div>
  );
}

function ProviderCard({ provider }: { provider: LlmProviderOut }) {
  return (
    <li className="flex flex-col gap-4 rounded-xl border bg-card p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">{PROVIDER_NAME[provider.name] ?? provider.name}</h2>
          <p className="truncate text-xs text-muted-foreground" title={provider.api_base ?? undefined}>{provider.api_base ?? "Endpoint mặc định"}</p>
        </div>
        <StatusBadge tone={provider.has_secret ? "success" : "warning"}>{provider.has_secret ? "Đã có key" : "Chưa có key"}</StatusBadge>
      </div>
      <p className="text-xs text-muted-foreground">Cập nhật key: {formatDateTime(provider.updated_at)}</p>
      <SetKeyDialog provider={provider.name} replacing={provider.has_secret} />
      <TestModelForm provider={provider.name} />
    </li>
  );
}

function SetKeyDialog({ provider, replacing }: { provider: string; replacing: boolean }) {
  const [open, setOpen] = useState(false);
  const save = useSetLlmSecret();
  const { register, handleSubmit, reset, formState: { errors } } = useForm<ApiKeyValues>({ resolver: zodResolver(apiKeySchema), defaultValues: { apiKey: "" } });
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) reset({ apiKey: "" }); // never keep the secret around after closing
  };
  const submit = handleSubmit(({ apiKey }) =>
    save.mutate({ name: provider, apiKey }, {
      onSuccess: () => { toast.success(`Đã lưu API key cho ${provider}`); onOpenChange(false); },
      onError: (error) => toast.error(errorMessage(error)),
    }));
  const inputId = `key-${provider}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="self-start"><KeyRoundIcon aria-hidden /> {replacing ? "Thay key" : "Đặt key"}</Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>API key · {provider}</DialogTitle>
            <DialogDescription>{replacing ? "Key mới sẽ thay thế key hiện tại ngay lập tức." : "Dán API key lấy từ trang quản trị của nhà cung cấp."}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor={inputId}>API key</Label>
            <Input id={inputId} type="password" autoComplete="off" spellCheck={false} aria-invalid={!!errors.apiKey}
              aria-describedby={errors.apiKey ? `${inputId}-error` : undefined} {...register("apiKey")} />
            {errors.apiKey && <p id={`${inputId}-error`} className="text-sm text-destructive">{errors.apiKey.message}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Hủy</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending && <Spinner />} Lưu key</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TestResult({ result }: { result: LlmTestResult }) {
  return result.ok ? (
    <p className="text-sm text-[var(--tone-success-fg)]">Kết nối tốt · {result.latency_ms === null ? "—" : `${formatInt(result.latency_ms)} ms`}</p>
  ) : (
    <p className="text-sm text-destructive">Lỗi: {result.error ?? "không rõ"}</p>
  );
}

function TestModelForm({ provider }: { provider: string }) {
  const test = useTestLlm();
  const { register, handleSubmit, formState: { errors } } = useForm<z.infer<typeof llmTestSchema>>({ resolver: zodResolver(llmTestSchema), defaultValues: { model: "" } });
  const inputId = `model-${provider}`;
  const submit = handleSubmit(({ model }) => test.mutate({ provider, model }, { onError: (error) => toast.error(errorMessage(error)) }));

  return (
    <form onSubmit={submit} noValidate className="mt-auto space-y-2 border-t pt-4">
      <Label htmlFor={inputId} className="text-sm">Thử gọi model</Label>
      <div className="flex gap-2">
        <Input id={inputId} placeholder="vd. claude-haiku-4-5" className="h-8" aria-invalid={!!errors.model}
          aria-describedby={errors.model ? `${inputId}-error` : undefined} {...register("model")} />
        <Button type="submit" size="sm" variant="secondary" disabled={test.isPending}>
          {test.isPending ? <Spinner /> : <PlayIcon aria-hidden />} Thử
        </Button>
      </div>
      {errors.model && <p id={`${inputId}-error`} className="text-sm text-destructive">{errors.model.message}</p>}
      <div aria-live="polite">{test.data && <TestResult result={test.data} />}</div>
    </form>
  );
}
