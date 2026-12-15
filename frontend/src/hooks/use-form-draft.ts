"use client";
/**
 * Keeps an unfinished react-hook-form form as a draft (see lib/drafts.ts), so leaving it by mistake costs nothing.
 *
 *   const { finish, discard } = useAutoSaveDraft({ draftKey, form, baseline, contentKeys, onKept });
 *   const draft = useDraft<FormValues>(draftKey);        // what is saved right now (null: nothing)
 *
 * Saving: half a second after the last change, when the browser tab goes to the background, when the page is left, and
 * when the form closes or the person goes to another screen. A form still at its starting values keeps no draft.
 */
import * as React from "react";
import type { FieldValues, UseFormReturn } from "react-hook-form";
import { clearDraft, isUntouched, parseDraft, pruneDrafts, readDraftRaw, subscribeDrafts, writeDraft, type Draft } from "@/lib/drafts";

const SAVE_AFTER_MS = 500;

/** The draft saved under `key` (null: none). Updates when it changes here or in another browser tab. */
export function useDraft<T>(key: string | null): Draft<T> | null {
  const raw = React.useSyncExternalStore(
    subscribeDrafts,
    () => (key ? readDraftRaw(key) : null),
    () => null,
  );
  return React.useMemo(() => parseDraft<T>(raw), [raw]);
}

export function useAutoSaveDraft<T extends FieldValues>({
  draftKey,
  form,
  baseline,
  contentKeys,
  onKept,
}: {
  draftKey: string | null;
  form: UseFormReturn<T>;
  /** The form's normal starting values (not the restored ones). */
  baseline: T;
  /** The fields that count as the person's own work: the draft is kept only when one of them differs from `baseline`. Keep it stable (a module constant). */
  contentKeys: readonly (keyof T)[];
  /** Runs once when the form closes or is left with unsent work, which is now kept as a draft. */
  onKept?: () => void;
}) {
  const finished = React.useRef(false);
  const cancelPending = React.useRef<() => void>(() => undefined);
  const onKeptRef = React.useRef(onKept);
  React.useEffect(() => {
    onKeptRef.current = onKept;
  });

  React.useEffect(() => {
    if (!draftKey) return;
    finished.current = false;
    pruneDrafts();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pending = false; // changed since the last save
    let changed = false; // the person changed something while this form was open

    const save = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = false;
      if (finished.current) return;
      const values = form.getValues();
      if (isUntouched(values as Record<string, unknown>, baseline as Record<string, unknown>, contentKeys as readonly string[])) clearDraft(draftKey);
      else writeDraft(draftKey, values);
    };
    cancelPending.current = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = false;
    };

    const subscription = form.watch(() => {
      if (finished.current) return;
      pending = true;
      changed = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, SAVE_AFTER_MS);
    });
    const flush = () => {
      if (pending) save();
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flush);

    return () => {
      subscription.unsubscribe();
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flush);
      flush();
      const values = form.getValues();
      const kept = changed && !finished.current && !isUntouched(values as Record<string, unknown>, baseline as Record<string, unknown>, contentKeys as readonly string[]);
      cancelPending.current();
      if (kept) onKeptRef.current?.();
    };
  }, [draftKey, form, baseline, contentKeys]);

  return {
    /** The form was sent: remove the draft, and stop saving. */
    finish: React.useCallback(() => {
      finished.current = true;
      cancelPending.current();
      if (draftKey) clearDraft(draftKey);
    }, [draftKey]),
    /** Throw the draft away; the form stays open and keeps saving whatever is typed next. */
    discard: React.useCallback(() => {
      cancelPending.current();
      if (draftKey) clearDraft(draftKey);
    }, [draftKey]),
  };
}
