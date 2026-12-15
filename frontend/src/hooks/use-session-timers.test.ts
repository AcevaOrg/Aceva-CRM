import { describe, expect, it } from "vitest";
import { coarseSeconds } from "./use-session-timers";

describe("the idle countdown the screen is given", () => {
  it("moves by whole minutes while more than 2 minutes are left, so the frame is not drawn again every 5 seconds", () => {
    expect(coarseSeconds(1800)).toBe(1800);
    expect(coarseSeconds(1796)).toBe(1800);
    expect(coarseSeconds(1741)).toBe(1800);
    expect(coarseSeconds(1740)).toBe(1740);
    expect(coarseSeconds(121)).toBe(180);
  });

  it("is exact in the last 2 minutes, where the ring turns red and the 'Still there?' box counts down", () => {
    expect(coarseSeconds(120)).toBe(120);
    expect(coarseSeconds(61)).toBe(61);
    expect(coarseSeconds(60)).toBe(60);
    expect(coarseSeconds(1)).toBe(1);
    expect(coarseSeconds(0)).toBe(0);
  });

  it("never reaches 0 early: the sign-out waits for the real end", () => {
    for (let s = 1; s <= 3600; s += 1) expect(coarseSeconds(s)).toBeGreaterThanOrEqual(s);
    for (let s = 1; s <= 3600; s += 1) expect(coarseSeconds(s)).toBeGreaterThan(0);
  });
});
