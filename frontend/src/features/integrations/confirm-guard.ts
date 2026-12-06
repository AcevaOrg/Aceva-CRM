/**
 * Keeps a dialog open while the "Confirm it's you" step-up it opened is on screen, and stops the action if the
 * dialog was closed anyway.
 *
 * Why: the step-up is a separate Radix dialog stacked on top. Radix gives the Escape key to the top layer, but it
 * moves its key listener from the lower dialog to the new one in effects that run after the new dialog is already
 * shown. An Escape pressed in that short gap reaches the lower dialog: it closed the Add Apollo account form while
 * the step-up stayed open, and confirming then added the account with no message and no next step.
 *
 * The state lives in a plain object (not React state) so a handler Radix still holds from an earlier render reads
 * the current value at the moment of the key press.
 */
export interface ConfirmGuard {
  /** True while the step-up is open. */
  readonly confirming: boolean;
  /** For DialogContent onEscapeKeyDown / onInteractOutside: the dialog stays open while the step-up is open. */
  keepOpen(event: { preventDefault(): void }): void;
  /** Follows the dialog: true while it is open, false once it is closed or unmounted. */
  setOpen(open: boolean): void;
  /** Runs the step-up. True only if it was confirmed and the dialog is still open, so nothing runs for a closed form. */
  confirm(stepUp: () => Promise<boolean>): Promise<boolean>;
}

export function createConfirmGuard(): ConfirmGuard {
  let confirming = false;
  let open = true;
  return {
    get confirming() {
      return confirming;
    },
    keepOpen(event) {
      if (confirming) event.preventDefault();
    },
    setOpen(value) {
      open = value;
    },
    async confirm(stepUp) {
      if (confirming) return false; // one step-up at a time: no second submission
      confirming = true;
      try {
        return (await stepUp()) && open;
      } finally {
        confirming = false;
      }
    },
  };
}
