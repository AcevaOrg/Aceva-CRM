"use client";
import * as React from "react";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/input";

/** The most characters a finance note may hold (the server and the database refuse more). */
export const NOTES_MAX = 2000;

/** A Notes box for a form: the example in the empty box, and a count of the characters written. */
export function NotesField({
  id,
  value,
  onChange,
  placeholder,
  label = "Notes",
  hint = "Optional.",
  rows = 3,
  className,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** An example, for instance "For example: Pays on the 10th of every month." */
  placeholder: string;
  label?: string;
  hint?: string;
  rows?: number;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <Field label={label} htmlFor={id} hint={`${hint} ${value.length} of ${NOTES_MAX} characters.`} className={className}>
      <Textarea id={id} aria-label={label || "Notes"} value={value} onChange={(e) => onChange(e.target.value)} maxLength={NOTES_MAX} rows={rows} placeholder={placeholder} disabled={disabled} />
    </Field>
  );
}
