import { Skeleton } from "@/components/ui/misc";
import { AcevaLogo, AcevaMark } from "./logo";

/** Widths of the grey bars standing in for the sidebar's menu names (they differ, as real names do). */
const MENU_WIDTHS = ["w-14", "w-20", "w-24", "w-16", "w-24", "w-20", "w-16", "w-28", "w-24"];

/**
 * Shown while the app starts and asks the server who is signed in: the real frame (sidebar, top bar, page area) drawn
 * as grey shapes, so the screen does not jump when the page opens. Keep its sizes in step with Sidebar and Topbar.
 */
export function AppShellSkeleton() {
  return (
    <div className="flex min-h-dvh" role="status" aria-busy aria-label="Loading Aceva">
      <span className="sr-only">Loading…</span>
      <aside className="sticky top-0 hidden h-dvh w-[72px] shrink-0 flex-col bg-sidebar p-3 lg:flex xl:w-[264px] xl:p-4" aria-hidden>
        <div className="mb-4 flex h-12 items-center">
          <span className="xl:hidden">
            <AcevaMark size={32} />
          </span>
          <span className="hidden xl:inline">
            <AcevaLogo />
          </span>
        </div>
        {MENU_WIDTHS.map((width, i) => (
          <div key={i} className="flex h-10 items-center gap-3 px-2.5">
            <Skeleton className="size-5 shrink-0 bg-white/10" />
            <Skeleton className={`hidden h-3 bg-white/10 xl:block ${width}`} />
          </div>
        ))}
        <div className="mt-auto flex items-center gap-3 px-1">
          <Skeleton className="size-9 shrink-0 rounded-full bg-white/10" />
          <div className="hidden gap-1.5 xl:grid">
            <Skeleton className="h-3 w-24 bg-white/10" />
            <Skeleton className="h-2.5 w-32 bg-white/10" />
          </div>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col" aria-hidden>
        <header className="flex h-16 items-center gap-3 border-b border-border px-4 sm:px-6 lg:px-8">
          <Skeleton className="size-9 rounded-lg lg:hidden" />
          <Skeleton className="hidden h-4 w-24 md:block" />
          <Skeleton className="mx-auto h-9 w-full max-w-md rounded-lg md:mx-4" />
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <Skeleton className="hidden h-8 w-28 rounded-full sm:block" />
            <Skeleton className="size-8 rounded-full" />
            <Skeleton className="size-8 rounded-full" />
          </div>
        </header>
        <main className="flex-1 px-4 py-8 sm:px-6 lg:px-8">
          <Skeleton className="h-3 w-32" />
          <Skeleton className="mt-3 h-8 w-64 max-w-full" />
          <Skeleton className="mt-2.5 h-4 w-80 max-w-full" />
          <div className="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-28 rounded-xl" />
            ))}
          </div>
          <div className="mt-6 grid gap-4 lg:grid-cols-2">
            <Skeleton className="h-64 rounded-xl" />
            <Skeleton className="h-64 rounded-xl" />
          </div>
        </main>
      </div>
    </div>
  );
}
