/** The rules of a dropdown that also lets people type their own value (used by select-or-type.tsx). */

export interface ChoiceOption {
  value: string;
  label: string;
}

/** The dropdown entry that means "I will type my own". It is never a value the form holds. */
export const OTHER_CHOICE = "__other__";

/** A value that is not one of the listed choices was typed by a person (an empty value is "nothing chosen", not typed). */
export function isTypedValue(value: string, options: ChoiceOption[]): boolean {
  return value !== "" && !options.some((o) => o.value === value);
}

/** What the dropdown shows: the typed-value entry while a person is typing their own, otherwise the chosen value. */
export function dropdownValue(typing: boolean, value: string): string {
  return typing ? OTHER_CHOICE : value;
}

/**
 * What a person's typing becomes. A "number" field keeps digits only (so a typed "1o5" or "-3" cannot reach the form);
 * a "text" field keeps what was typed.
 */
export function cleanTyped(kind: "text" | "number", text: string): string {
  return kind === "number" ? text.replace(/\D/g, "") : text;
}

/** The range check for a typed whole number: nothing typed yet is not an error (a required field says so on its own). */
export function numberProblem(value: string, min: number, max: number, unit: string): string | undefined {
  if (value === "") return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return `Use ${min} to ${max} ${unit}`;
  return undefined;
}
