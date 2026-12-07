"use client";
/**
 * Shown after sign-in when this browser does not have the Aceva browser companion yet: what the companion records, and one
 * button to add it. The bar goes away by itself once the companion answers (a newly added companion connects to the Aceva
 * tabs already open). Shown only when the store page is set (NEXT_PUBLIC_COMPANION_STORE_URL) and the browser can run it.
 */
import * as React from "react";
import Link from "next/link";
import { AppWindow } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useHydrated } from "@/hooks/use-hydrated";
import { useCompanion } from "@/lib/companion";
import { COMPANION_WAIT_MS, companionBrowser, companionStoreUrl } from "@/lib/companion-install";

const STORE_URL = companionStoreUrl(process.env.NEXT_PUBLIC_COMPANION_STORE_URL);

export function CompanionPrompt() {
  const hydrated = useHydrated();
  const { installed } = useCompanion();
  const [waited, setWaited] = React.useState(false);

  React.useEffect(() => {
    const timer = setTimeout(() => setWaited(true), COMPANION_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);

  const browser = hydrated ? companionBrowser(navigator.userAgent) : null;
  if (!STORE_URL || !browser || !waited || installed) return null;

  return (
    <section aria-label="Add the Aceva browser companion" className="mx-4 mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 sm:mx-6 lg:mx-8">
      <AppWindow className="size-5 shrink-0" aria-hidden />
      <div className="min-w-[240px] flex-1">
        <p className="text-[13.5px] font-medium">Add the Aceva browser companion to {browser}</p>
        <p className="text-[12.5px] text-muted-foreground">
          Between your check-in and check-out it records the name of the website in front (for example github.com), never the page or what you type. With the
          Windows helper it also records the program in front and its window title. Everything it sends is listed in{" "}
          <Link href="/activity" className="underline underline-offset-2">
            Activity
          </Link>
          .
        </p>
      </div>
      <Button asChild size="sm">
        <a href={STORE_URL} target="_blank" rel="noopener noreferrer">
          Add to {browser}
        </a>
      </Button>
    </section>
  );
}
