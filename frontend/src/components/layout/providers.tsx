"use client";
import * as React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { Toaster } from "sonner";
import { TooltipProvider } from "@/components/ui/overlays";
import { makeQueryClient } from "@/lib/api/query-client";
import { useSession } from "@/lib/auth/session";

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = React.useState(makeQueryClient);
  // Whatever way a person leaves (button, idle timeout, a refused session), the next person on this browser must not find the figures
  // of the last one in the query cache (balances, statements, saved versions): drop every cached answer when the stage becomes signed_out.
  React.useEffect(() => useSession.subscribe((state, previous) => state.stage === "signed_out" && previous.stage !== "signed_out" && client.clear()), [client]);
  return (
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem disableTransitionOnChange>
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={250}>
          {children}
          <Toaster
            position="bottom-right"
            // Every pop-up goes away after 3 seconds (none of the app's toasts sets its own length). It waits while the pointer is on it.
            duration={3000}
            toastOptions={{
              classNames: {
                toast: "!rounded-xl !border-border !bg-popover !text-popover-foreground !shadow-float",
                description: "!text-muted-foreground",
              },
            }}
          />
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
