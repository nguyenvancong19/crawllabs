import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";

import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

interface FormRowProps {
  id: string;
  label: ReactNode;
  description?: ReactNode;
  error?: string;
  className?: string;
  /** A single input-like element; it receives aria-invalid / aria-describedby. */
  children: ReactElement<{ "aria-invalid"?: boolean; "aria-describedby"?: string }>;
}

/** Label + control + help text + error, wired for screen readers. */
export function FormRow({ id, label, description, error, className, children }: FormRowProps) {
  const describedBy = [description ? `${id}-desc` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
  const control = isValidElement(children)
    ? cloneElement(children, { "aria-invalid": error ? true : undefined, "aria-describedby": describedBy })
    : children;
  return (
    <div className={cn("grid content-start gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {control}
      {description && <p id={`${id}-desc`} className="text-xs text-muted-foreground">{description}</p>}
      {error && <p id={`${id}-error`} className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
