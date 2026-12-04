"use client";
import * as React from "react";
import { NativeSelect } from "./controls";
import { ADD_CHOICE, isAddChoice } from "./select-with-add-value";

/**
 * A dropdown of existing records (a project, a client, a vendor) with a last choice, "+ Add new…". Picking it does NOT change
 * the selection: it calls `onAdd`, which opens the form that creates the record; when the record is saved the caller selects it.
 * `canAdd` is false for people who may not create the record: they see the plain dropdown. Works with react-hook-form's
 * `register` (uncontrolled) and with `value`/`onChange` (controlled).
 */
export function SelectWithAdd({
  addLabel = "+ Add new…",
  onAdd,
  canAdd = true,
  children,
  onChange,
  ...props
}: React.ComponentProps<"select"> & { addLabel?: string; onAdd: () => void; canAdd?: boolean }) {
  // The last real choice, so an uncontrolled select can be put back after "+ Add new…" was picked.
  const last = React.useRef<string>(typeof props.value === "string" ? props.value : "");
  const shown = props.value;
  React.useEffect(() => {
    if (typeof shown === "string" && !isAddChoice(shown)) last.current = shown;
  }, [shown]);

  return (
    <NativeSelect
      {...props}
      onChange={(e) => {
        if (isAddChoice(e.target.value)) {
          e.target.value = last.current;
          onAdd();
          return;
        }
        last.current = e.target.value;
        onChange?.(e);
      }}
    >
      {children}
      {canAdd && <option value={ADD_CHOICE}>{addLabel}</option>}
    </NativeSelect>
  );
}
