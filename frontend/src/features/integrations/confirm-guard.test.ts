import { describe, expect, it } from "vitest";
import { createConfirmGuard } from "./confirm-guard";

const escape = () => {
  const e = { defaultPrevented: false, preventDefault: () => void (e.defaultPrevented = true) };
  return e;
};

/** A step-up whose answer the test gives later, like a person who has not pressed Confirm or Cancel yet. */
function pendingStepUp() {
  let answer!: (ok: boolean) => void;
  const promise = new Promise<boolean>((r) => (answer = r));
  return { stepUp: () => promise, answer };
}

describe("Module 16: the Add Apollo account form while its step-up is open", () => {
  it("lets Escape close the form when no step-up is open", () => {
    const guard = createConfirmGuard();
    const e = escape();
    guard.keepOpen(e);
    expect(e.defaultPrevented).toBe(false);
  });

  it("keeps the form open on Escape while the step-up is open, and lets it close again afterwards", async () => {
    const guard = createConfirmGuard();
    const s = pendingStepUp();
    const run = guard.confirm(s.stepUp);
    expect(guard.confirming).toBe(true);
    const during = escape();
    guard.keepOpen(during); // the Escape that reached the form underneath the step-up
    expect(during.defaultPrevented).toBe(true);
    s.answer(false); // Escape / Cancel on the step-up itself
    expect(await run).toBe(false);
    const after = escape();
    guard.keepOpen(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it("goes ahead only when the step-up is confirmed and the form is still open", async () => {
    const guard = createConfirmGuard();
    const yes = pendingStepUp();
    const run = guard.confirm(yes.stepUp);
    yes.answer(true);
    expect(await run).toBe(true);

    const closedMeanwhile = pendingStepUp();
    const run2 = guard.confirm(closedMeanwhile.stepUp);
    guard.setOpen(false); // the form went away while the step-up was open
    closedMeanwhile.answer(true);
    expect(await run2).toBe(false); // so nothing is created behind the person's back
  });

  it("starts one step-up at a time, and recovers when the step-up fails", async () => {
    const guard = createConfirmGuard();
    const first = pendingStepUp();
    const run = guard.confirm(first.stepUp);
    let secondAsked = false;
    expect(await guard.confirm(async () => ((secondAsked = true), true))).toBe(false);
    expect(secondAsked).toBe(false);
    first.answer(true);
    expect(await run).toBe(true);

    await expect(guard.confirm(() => Promise.reject(new Error("step-up failed")))).rejects.toThrow("step-up failed");
    expect(guard.confirming).toBe(false);
  });
});
