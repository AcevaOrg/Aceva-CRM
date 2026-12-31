import { cn } from "@/lib/utils";

/*
 * The Aceva logo. The pictures live in public/brand and are made from the master file Logo/aceva_logo.svg by
 * frontend/scripts/build-brand-assets.mjs (run it again when the logo changes). The master is a picture, so the small
 * mark shows the AV monogram alone: the word under it cannot be read at this size.
 */

/** The AV monogram on the logo's own dark tile. Sits next to the name in the sidebar, headers and documents. */
export function AcevaMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    // A fixed-size picture from /public: next/image would add nothing here.
    // eslint-disable-next-line @next/next/no-img-element
    <img src="/brand/aceva-mark.png" alt="" width={size} height={size} decoding="async" draggable={false} className={cn("shrink-0 select-none rounded-[22%]", className)} />
  );
}

/** The full logo (monogram and ACEVA TECHNOLOGY) on its own dark tile, for places with room: the sign-in panel. */
export function AcevaLockup({ size = 120, className }: { size?: number; className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src="/brand/aceva-logo.png" alt="Aceva Technology" width={size} height={size} decoding="async" draggable={false} className={cn("shrink-0 select-none rounded-[12%]", className)} />
  );
}

/** The logo on white, for the head of a document (statement, invoice): it sits at the side of the page. */
export function AcevaLetterhead({ className }: { className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src="/brand/aceva-logo-light.png" alt="Aceva Technology" draggable={false} className={cn("w-36 shrink-0 select-none rounded-md bg-white p-2 [print-color-adjust:exact]", className)} />
  );
}

export function AcevaLogo({ collapsed, className, tone = "light" }: { collapsed?: boolean; className?: string; tone?: "light" | "dark" }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <AcevaMark size={32} />
      {!collapsed && (
        <span className="grid leading-none">
          <span className={cn("text-[15px] font-semibold tracking-tight", tone === "light" ? "text-white" : "text-foreground")}>Aceva</span>
          <span className={cn("mt-0.5 text-[10.5px] font-medium uppercase tracking-[0.14em]", tone === "light" ? "text-sidebar-muted" : "text-muted-foreground")}>
            Digital System
          </span>
        </span>
      )}
    </span>
  );
}
