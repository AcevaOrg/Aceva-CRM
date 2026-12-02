import { describe, expect, it } from "vitest";
import { cleanTyped, dropdownValue, isTypedValue, numberProblem, OTHER_CHOICE, type ChoiceOption } from "./select-or-type-value";

const lengths: ChoiceOption[] = [
  { value: "15", label: "15 min" },
  { value: "30", label: "30 min" },
  { value: "60", label: "1 h" },
];
const withForever: ChoiceOption[] = [{ value: "", label: "Forever" }, { value: "90", label: "90 days" }];

describe("a value is typed when it is not on the list", () => {
  it("knows a listed value from a typed one", () => {
    expect(isTypedValue("30", lengths)).toBe(false);
    expect(isTypedValue("45", lengths)).toBe(true);
    expect(isTypedValue("Narnia", [{ value: "Pakistan", label: "Pakistan" }])).toBe(true);
  });

  it("never calls an empty value typed: it means nothing is chosen", () => {
    expect(isTypedValue("", lengths)).toBe(false);
    expect(isTypedValue("", withForever)).toBe(false);
  });

  it("is exact: 3 is not 30 and the letter case counts", () => {
    expect(isTypedValue("3", lengths)).toBe(true);
    expect(isTypedValue("pakistan", [{ value: "Pakistan", label: "Pakistan" }])).toBe(true);
  });
});

describe("what the dropdown shows", () => {
  it("shows the chosen value normally", () => {
    expect(dropdownValue(false, "30")).toBe("30");
    expect(dropdownValue(false, "")).toBe("");
  });

  it("shows the type-your-own entry while typing, whatever has been typed", () => {
    expect(dropdownValue(true, "")).toBe(OTHER_CHOICE);
    expect(dropdownValue(true, "45")).toBe(OTHER_CHOICE);
    expect(dropdownValue(true, "30")).toBe(OTHER_CHOICE);
  });

  it("uses an entry value that no real choice can have", () => {
    expect([...lengths, ...withForever].some((o) => o.value === OTHER_CHOICE)).toBe(false);
  });
});

describe("what typing becomes", () => {
  it("keeps only digits in a number field", () => {
    expect(cleanTyped("number", "45")).toBe("45");
    expect(cleanTyped("number", "4 5")).toBe("45");
    expect(cleanTyped("number", "1o5")).toBe("15");
    expect(cleanTyped("number", "-3")).toBe("3");
    expect(cleanTyped("number", "2.5")).toBe("25");
    expect(cleanTyped("number", "abc")).toBe("");
    expect(cleanTyped("number", "")).toBe("");
  });

  it("keeps a text field as typed, spaces and symbols included", () => {
    expect(cleanTyped("text", "Côte d'Ivoire")).toBe("Côte d'Ivoire");
    expect(cleanTyped("text", "  Sri Lanka ")).toBe("  Sri Lanka ");
  });
});

describe("the range of a typed whole number", () => {
  it("accepts the ends and everything between", () => {
    expect(numberProblem("30", 30, 3650, "days")).toBeUndefined();
    expect(numberProblem("3650", 30, 3650, "days")).toBeUndefined();
    expect(numberProblem("365", 30, 3650, "days")).toBeUndefined();
  });

  it("refuses a number just outside the range and says the range in plain words", () => {
    expect(numberProblem("29", 30, 3650, "days")).toBe("Use 30 to 3650 days");
    expect(numberProblem("3651", 30, 3650, "days")).toBe("Use 30 to 3650 days");
    expect(numberProblem("0", 5, 480, "minutes")).toBe("Use 5 to 480 minutes");
  });

  it("says nothing before anything is typed", () => {
    expect(numberProblem("", 30, 3650, "days")).toBeUndefined();
  });
});
