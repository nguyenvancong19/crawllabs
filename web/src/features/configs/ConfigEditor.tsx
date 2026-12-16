import { SaveIcon, ShieldCheckIcon, Undo2Icon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { parseDocument, stringify } from "yaml";
import { ConfigForm } from "./ConfigForm";

import type { ConfigKind, ConfigVersionBody } from "@/api/types";
import { errorMessage } from "@/components/common/errors";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

import { ValidationPanel } from "./ConfigDiff";
import { useSaveConfig, useValidateConfig } from "./useConfigs";

export function toYaml(body: Record<string, unknown>): string {
  return stringify(body, { lineWidth: 0 });
}

interface ConfigEditorProps {
  kind: ConfigKind;
  version: ConfigVersionBody;
  readOnly: boolean;
  onSaved: (versionId: number) => void;
}

/** Remount with `key` per version: the loaded YAML is the initial editor text. */
export function ConfigEditor({ kind, version, readOnly, onSaved }: ConfigEditorProps) {
  const original = toYaml(version.body);
  const [text, setText] = useState(original);
  const [mode, setMode] = useState<"form" | "yaml">("form");
  const doc = parseDocument(text, { uniqueKeys: true });
  let body: Record<string, unknown> | null = null;
  let parseError = "";
  try {
    if (doc.errors.length) throw doc.errors[0];
    const data: unknown = doc.toJS({ maxAliasCount: 50 });
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Cấu hình phải là một đối tượng YAML.");
    body = data as Record<string, unknown>;
  } catch (error) { parseError = errorMessage(error); }
  const [activate, setActivate] = useState(true);
  const validate = useValidateConfig(kind);
  const save = useSaveConfig(kind);
  const dirty = text !== original;

  const onValidate = () => validate.mutate(text, { onError: (error) => toast.error(errorMessage(error)) });
  const onSave = async () => {
    try {
      const result = await validate.mutateAsync(text);
      if (!result.valid) return;
      const created = await save.mutateAsync({ yamlText: text, activate });
      toast.success(`Đã lưu version v${created.id}${created.is_active ? " và kích hoạt" : ""}`, {
        description: created.is_active ? "Áp dụng cho lần chạy tạo từ bây giờ. Lần chạy cũ: dùng “Tính lại”." : undefined,
      });
      onSaved(created.id);
    } catch (error) { toast.error(errorMessage(error)); }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/30 p-3">
        <div role="group" aria-label="Chế độ chỉnh sửa" className="flex gap-1">
          <Button variant={mode === "form" ? "default" : "ghost"} onClick={() => setMode("form")} aria-pressed={mode === "form"}>Biểu mẫu</Button>
          <Button variant={mode === "yaml" ? "default" : "ghost"} onClick={() => setMode("yaml")} aria-pressed={mode === "yaml"}>YAML nâng cao</Button>
        </div>
        <span className="text-xs text-muted-foreground">{readOnly ? "Chỉ xem" : dirty ? "Có thay đổi chưa lưu" : "Đã tải phiên bản"} · v{version.id}</span>
      </div>
      {mode === "form" && (body ? <ConfigForm body={body} readOnly={readOnly} onChange={(path, value) => {
        doc.setIn(path, value); setText(doc.toString({ lineWidth: 0 })); validate.reset();
      }} /> : <p role="alert" className="rounded-lg border border-destructive p-4 text-sm text-destructive">{parseError} Chuyển sang YAML nâng cao để sửa cú pháp.</p>)}
      {mode === "yaml" && <div className="grid gap-1.5">
        <Label htmlFor={`yaml-${kind}`}>
          YAML · v{version.id}{readOnly && <span className="ml-2 font-normal text-muted-foreground">(chỉ xem)</span>}
        </Label>
        <Textarea id={`yaml-${kind}`} value={text} readOnly={readOnly} spellCheck={false} rows={18}
          onChange={(event) => { setText(event.target.value); validate.reset(); }}
          className="min-h-80 resize-y bg-[#0f1a2b] font-mono text-[0.8125rem] leading-relaxed text-[#e0fff7] [tab-size:2] read-only:opacity-90" />
      </div>}
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" onClick={onValidate} disabled={validate.isPending}>
            {validate.isPending ? <Spinner /> : <ShieldCheckIcon aria-hidden />} Kiểm tra
          </Button>
          <Button type="button" onClick={onSave} disabled={!dirty || !body || save.isPending || validate.isPending}>
            {save.isPending ? <Spinner /> : <SaveIcon aria-hidden />} Lưu version mới
          </Button>
          <Label className="ml-1 inline-flex items-center gap-2 text-sm font-normal">
            <Checkbox checked={activate} onCheckedChange={(on) => setActivate(on === true)} /> Kích hoạt ngay
          </Label>
          {dirty && (
            <Button type="button" variant="ghost" size="sm" onClick={() => { setText(original); validate.reset(); }}>
              <Undo2Icon aria-hidden /> Hoàn tác
            </Button>
          )}
        </div>
      )}
      {validate.data && <ValidationPanel result={validate.data} />}
    </div>
  );
}
