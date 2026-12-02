"use client";
import * as React from "react";
import { cn } from "@/lib/utils";
import { NativeSelect } from "./controls";
import { Input } from "./input";
import { cleanTyped, dropdownValue, isTypedValue, OTHER_CHOICE, type ChoiceOption } from "./select-or-type-value";

/**
 * A dropdown with an extra last choice, "Other (type your own)", for when the list does not fit. Picking it shows a box to
 * write the value in; picking a listed choice again hides the box. The form holds one string: the listed value, or what
 * was typed. Use it only where the server accepts a value that is not on the list.
 */
export function SelectOrType({
  id,
  value,
  onChange,
  options,
  otherLabel = "Other (type your own)",
  kind = "text",
  unit,
  typedPlaceholder,
  maxLength,
  invalid,
  disabled,
  ariaLabel,
  onBlur,
  onTypingChange,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: ChoiceOption[];
  otherLabel?: string;
  /** "number" keeps digits only. */
  kind?: "text" | "number";
  /** Shown after the box, for example "days". */
  unit?: string;
  typedPlaceholder?: string;
  maxLength?: number;
  invalid?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  onBlur?: () => void;
  /** Called when a person starts or stops typing their own value (an empty box then means "not typed yet"). */
  onTypingChange?: (typing: boolean) => void;
}) {
  // True while a person has chosen "type your own" (and for a value that is not on the list when the form opens).
  const [typing, setTyping] = React.useState(() => isTypedValue(value, options));
  const typedRef = React.useRef<HTMLInputElement>(null);
  const focusTyped = React.useRef(false);

  React.useEffect(() => {
    if (typing && focusTyped.current) {
      focusTyped.current = false;
      typedRef.current?.focus();
    }
  }, [typing]);

  return (
    <div className="grid gap-2">
      <NativeSelect
        id={id}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        disabled={disabled}
        value={dropdownValue(typing, value)}
        onBlur={onBlur}
        onChange={(e) => {
          if (e.target.value === OTHER_CHOICE) {
            focusTyped.current = true;
            setTyping(true);
            onTypingChange?.(true);
            onChange("");
          } else {
            setTyping(false);
            onTypingChange?.(false);
            onChange(e.target.value);
          }
        }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
        <option value={OTHER_CHOICE}>{otherLabel}</option>
      </NativeSelect>
      {typing && (
        <div className="flex items-center gap-2">
          <Input
            ref={typedRef}
            inputMode={kind === "number" ? "numeric" : undefined}
            value={value}
            maxLength={maxLength}
            disabled={disabled}
            placeholder={typedPlaceholder}
            aria-label={ariaLabel ? `${ariaLabel}: type your own` : "Type your own"}
            aria-invalid={invalid || undefined}
            className={cn(kind === "number" && "font-mono")}
            onBlur={onBlur}
            onChange={(e) => onChange(cleanTyped(kind, e.target.value))}
          />
          {unit && <span className="shrink-0 text-[13px] text-muted-foreground">{unit}</span>}
        </div>
      )}
    </div>
  );
}
