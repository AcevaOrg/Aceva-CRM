import { describe, expect, it } from "vitest";
import { ADD_CHOICE, isAddChoice } from "./select-with-add-value";

describe("the + Add new choice of a dropdown", () => {
  it("is recognised, and nothing else is", () => {
    expect(isAddChoice(ADD_CHOICE)).toBe(true);
    for (const v of ["", "0", "add", "__add", "3f0f8e1c-5b7a-4c1e-9a52-0a1b2c3d4e5f"]) expect(isAddChoice(v), v).toBe(false);
  });

  it("can never be the id of a real record or an empty choice", () => {
    expect(ADD_CHOICE).not.toBe("");
    expect(ADD_CHOICE).not.toMatch(/^[0-9a-f]{8}-/);
  });
});
