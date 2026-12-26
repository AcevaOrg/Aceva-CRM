"use client";
import * as React from "react";
import { fitScale } from "@/lib/fit-text";
import { cn } from "@/lib/utils";

/**
 * A figure on one line at the full size of its parent, shrunk only as far as it must to fit the width it has (never below half
 * of it). It follows the width of its box, so it grows back when there is room again. Past half size it wraps instead of being
 * cut off.
 */
export function FitText({ children, min = 0.5, className }: { children: React.ReactNode; min?: number; className?: string }) {
  const box = React.useRef<HTMLSpanElement>(null);
  const text = React.useRef<HTMLSpanElement>(null);

  const fit = React.useCallback(() => {
    const b = box.current;
    const t = text.current;
    if (!b || !t) return;
    // Measure at the full size, on one line, then size it.
    t.style.whiteSpace = "nowrap";
    t.style.maxWidth = "none";
    t.style.fontSize = "100%";
    const { scale, wrap } = fitScale(b.clientWidth, t.getBoundingClientRect().width, min);
    t.style.fontSize = `${Math.round(scale * 100)}%`;
    if (wrap) {
      t.style.whiteSpace = "normal";
      t.style.maxWidth = "100%";
    }
  }, [min]);

  // After every render, because the figure itself may have changed.
  React.useLayoutEffect(fit);
  React.useLayoutEffect(() => {
    const b = box.current;
    if (!b || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => fit());
    watch.observe(b);
    // The web font arrives after the first paint and changes the width of the digits.
    void document.fonts?.ready.then(fit);
    return () => watch.disconnect();
  }, [fit]);

  return (
    <span ref={box} className={cn("flex min-h-[1.25em] min-w-0 items-center", className)}>
      <span ref={text} className="block">
        {children}
      </span>
    </span>
  );
}
