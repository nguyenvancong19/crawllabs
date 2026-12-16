import { useId, useState } from "react";
import { PlusIcon, Trash2Icon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FIELD_HINTS, fieldLabel } from "./config-labels";

type Path = (string | number)[];
interface Props {
  body: Record<string, unknown>;
  readOnly: boolean;
  onChange: (path: Path, value: unknown) => void;
}
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
function blank(value: unknown): unknown {
  if (Array.isArray(value)) return [];
  if (object(value))
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, blank(v)]),
    );
  return typeof value === "boolean"
    ? false
    : typeof value === "number"
      ? 0
      : value === null
        ? null
        : "";
}
function caption(key: string, value: unknown) {
  if (object(value)) {
    const name = value.name_vi ?? value.name_cn ?? value.label;
    if (typeof name === "string") return name;
  }
  return fieldLabel(key);
}

/** Edits values only: YAML keys and scalar types are not translated. */
export function ConfigForm({ body, readOnly, onChange }: Props) {
  const [search, setSearch] = useState("");
  const sections = Object.entries(body).filter(([key, value]) =>
    `${fieldLabel(key)} ${key} ${JSON.stringify(value)}`
      .toLocaleLowerCase()
      .includes(search.toLocaleLowerCase()),
  );
  return (
    <div className="space-y-4">
      <div className="relative">
        <SearchIcon
          aria-hidden
          className="absolute left-3 top-3 size-4 text-muted-foreground"
        />
        <Input
          aria-label="Tìm mục cấu hình"
          placeholder="Tìm tên mục, thương hiệu hoặc giá trị…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="pl-9"
        />
      </div>
      {sections.length === 0 && (
        <p className="p-4 text-sm text-muted-foreground">
          Không có mục phù hợp.
        </p>
      )}
      {sections.map(([key, value]) => (
        <section
          key={key}
          className="overflow-hidden rounded-xl border bg-card shadow-sm"
        >
          <div className="border-b bg-muted/40 px-5 py-3">
            <h3 className="font-semibold">{fieldLabel(key)}</h3>
            {FIELD_HINTS[key] && (
              <p className="mt-1 text-sm text-muted-foreground">
                {FIELD_HINTS[key]}
              </p>
            )}
          </div>
          <div className="p-4">
            <Field
              name={fieldLabel(key)}
              fieldKey={key}
              value={value}
              path={[key]}
              readOnly={readOnly || key === "schema_ver"}
              onChange={onChange}
            />
          </div>
        </section>
      ))}
    </div>
  );
}
interface FieldProps {
  name: string;
  fieldKey: string;
  value: unknown;
  path: Path;
  readOnly: boolean;
  onChange: Props["onChange"];
}
function Field({
  name,
  fieldKey,
  value,
  path,
  readOnly,
  onChange,
}: FieldProps) {
  const id = useId();
  if (object(value))
    return (
      <div className="space-y-3">
        {Object.entries(value).map(([key, item]) => {
          const nested = object(item) || Array.isArray(item);
          return nested ? (
            <details
              key={key}
              className="rounded-lg border bg-background"
              open={undefined}
            >
              <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
                {caption(key, item)}{" "}
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  {Array.isArray(item)
                    ? `${item.length} mục`
                    : `${Object.keys(item as object).length} thiết lập`}
                </span>
              </summary>
              <div className="border-t p-4">
                <Field
                  name={caption(key, item)}
                  fieldKey={key}
                  value={item}
                  path={[...path, key]}
                  readOnly={readOnly}
                  onChange={onChange}
                />
              </div>
            </details>
          ) : (
            <Field
              key={key}
              name={fieldLabel(key)}
              fieldKey={key}
              value={item}
              path={[...path, key]}
              readOnly={readOnly}
              onChange={onChange}
            />
          );
        })}
        {Object.keys(value).length === 0 && (
          <p className="text-sm text-muted-foreground">
            Chưa có thiết lập. Có thể bổ sung trường mới trong YAML nâng cao.
          </p>
        )}
      </div>
    );
  if (Array.isArray(value))
    return (
      <div className="space-y-3">
        {value.map((item, index) => (
          <div
            key={index}
            className="flex items-start gap-2 rounded-lg border bg-background p-3"
          >
            <div className="min-w-0 flex-1">
              <Field
                name={`${name} · ${index + 1}`}
                fieldKey={fieldKey}
                value={item}
                path={[...path, index]}
                readOnly={readOnly}
                onChange={onChange}
              />
            </div>
            {!readOnly && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Xóa ${name} ${index + 1}`}
                onClick={() =>
                  onChange(
                    path,
                    value.filter((_, i) => i !== index),
                  )
                }
              >
                <Trash2Icon aria-hidden className="size-4" />
              </Button>
            )}
          </div>
        ))}
        {value.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Danh sách trống. Với danh sách quy tắc phức tạp chưa có mẫu, hãy
            thêm mục đầu tiên bằng YAML nâng cao.
          </p>
        )}
        {!readOnly && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              onChange(path, [...value, value.length ? blank(value[0]) : ""])
            }
          >
            <PlusIcon aria-hidden /> Thêm mục
          </Button>
        )}
      </div>
    );
  return (
    <div className="grid items-start gap-2 py-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div>
        <label htmlFor={id} className="text-sm font-medium">
          {name}
        </label>
        {FIELD_HINTS[fieldKey] && (
          <p
            id={`${id}-hint`}
            className="mt-1 text-xs leading-relaxed text-muted-foreground"
          >
            {FIELD_HINTS[fieldKey]}
          </p>
        )}
      </div>
      {typeof value === "boolean" ? (
        <label className="inline-flex items-center gap-3 rounded-lg border px-3 py-2 text-sm">
          <input
            id={id}
            type="checkbox"
            role="switch"
            checked={value}
            disabled={readOnly}
            onChange={(e) => onChange(path, e.target.checked)}
            className="size-4 accent-primary"
          />
          <span>{value ? "Đang bật" : "Đang tắt"}</span>
        </label>
      ) : typeof value === "number" ? (
        <NumberField
          key={JSON.stringify(path)}
          id={id}
          value={value}
          readOnly={readOnly}
          onChange={(v) => onChange(path, v)}
        />
      ) : value === null ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">Chưa thiết lập</p>
          <p className="text-xs text-muted-foreground">
            Dùng YAML nâng cao để đặt giá trị và kiểu dữ liệu cho trường này.
          </p>
        </div>
      ) : (
        <Textarea
          id={id}
          aria-describedby={FIELD_HINTS[fieldKey] ? `${id}-hint` : undefined}
          value={String(value ?? "")}
          readOnly={readOnly}
          rows={String(value ?? "").includes("\n") ? 4 : 1}
          onChange={(e) => onChange(path, e.target.value)}
          className="min-h-9 resize-y"
        />
      )}
    </div>
  );
}
function NumberField({
  id,
  value,
  readOnly,
  onChange,
}: {
  id: string;
  value: number;
  readOnly: boolean;
  onChange: (v: number) => void;
}) {
  // Empty/partial numeric input stays local until blur: never coerce blank to zero.
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      id={id}
      type="number"
      step="any"
      value={draft ?? String(value)}
      readOnly={readOnly}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null && draft.trim() && Number.isFinite(Number(draft)))
          onChange(Number(draft));
        setDraft(null);
      }}
    />
  );
}
