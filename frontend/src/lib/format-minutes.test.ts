import { describe, expect, it } from "vitest";
import { minutesLabel } from "./format";

describe("minutesLabel: minutes switch to hours after 59", () => {
  it("keeps minutes up to 59", () => {
    expect(minutesLabel(0)).toBe("0 min");
    expect(minutesLabel(45)).toBe("45 min");
    expect(minutesLabel(59)).toBe("59 min");
  });

  it("shows hours from 60 on", () => {
    expect(minutesLabel(60)).toBe("1 h");
    expect(minutesLabel(100)).toBe("1 h 40 min");
    expect(minutesLabel(120)).toBe("2 h");
    expect(minutesLabel(125)).toBe("2 h 5 min");
  });

  it("keeps the sign of a negative gap (first login before check-in)", () => {
    expect(minutesLabel(-5)).toBe("-5 min");
    expect(minutesLabel(-90)).toBe("-1 h 30 min");
  });
});
