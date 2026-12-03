/** The dropdown entry that means "add a new one" (used by select-with-add.tsx). It is never a value a form holds. */
export const ADD_CHOICE = "__add__";

export function isAddChoice(value: string): boolean {
  return value === ADD_CHOICE;
}
