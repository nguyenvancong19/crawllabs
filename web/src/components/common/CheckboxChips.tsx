import { useId, type ReactNode } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";

export interface ChipOption {
  value: string;
  label: string;
  hint?: ReactNode;
  /** What the option means: shown on hover and read by screen readers. */
  description?: string;
  disabled?: boolean;
}

interface CheckboxChipsProps {
  legend: string;
  description?: string;
  options: ChipOption[];
  value: string[];
  onChange: (next: string[]) => void;
  error?: string;
}

/** Multi-select as a fieldset of checkbox "chips"; the whole chip is the hit target. */
export function CheckboxChips({ legend, description, options, value, onChange, error }: CheckboxChipsProps) {
  const id = useId();
  const toggle = (key: string, checked: boolean) =>
    onChange(checked ? [...value, key] : value.filter((item) => item !== key));
  return (
    <fieldset aria-describedby={error ? `${id}-error` : description ? `${id}-desc` : undefined} aria-invalid={!!error}>
      <legend className="text-sm font-medium">{legend}</legend>
      {description && <p id={`${id}-desc`} className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {options.map((option) => {
          const checked = value.includes(option.value);
          return (
            <label
              key={option.value}
              title={option.description}
              className={cn(
                "group inline-flex cursor-pointer items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm transition-colors",
                "hover:border-primary/50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50",
                checked && "border-primary bg-accent text-accent-foreground",
                option.disabled && "cursor-not-allowed opacity-60",
              )}
            >
              <Checkbox checked={checked} disabled={option.disabled} onCheckedChange={(next) => toggle(option.value, next === true)} />
              <span className="font-medium">{option.label}</span>
              {option.description && <span className="sr-only">{option.description}</span>}
              {option.hint && <span className="text-xs text-muted-foreground">{option.hint}</span>}
            </label>
          );
        })}
      </div>
      {error && <p id={`${id}-error`} className="mt-1.5 text-sm text-destructive">{error}</p>}
    </fieldset>
  );
}
