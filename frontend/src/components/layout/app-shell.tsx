"use client";
/**
 * The signed-in frame: ink spine + topbar + page (spec §4.1).
 * Also hosts the command palette, promise dialogs, idle warning and shortcuts sheet.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/misc";
import { DialogsHost } from "@/components/shared/dialogs";
import { FileViewerHost } from "@/components/shared/file-viewer";
import { useHotkeys } from "@/hooks/use-hotkeys";
import { ApiError } from "@/lib/api/mock";
import { useHydrated } from "@/hooks/use-hydrated";
import { useBrowserSignals } from "@/hooks/use-browser-signals";
import { useSessionTimers } from "@/hooks/use-session-timers";
import { useDirectory } from "@/hooks/use-directory";
import { API_MODE, isLive } from "@/lib/api/http";
import { authApi } from "@/features/auth/api";
import { useCommsRealtime } from "@/features/comms/hooks";
import { useSession } from "@/lib/auth/session";
import { useViewer } from "@/lib/auth/viewer";
import { useUi } from "@/lib/ui-store";
import { EMPLOYEES } from "@/mocks/seed/people";
import { AppShellSkeleton } from "./app-skeleton";
import { AcevaMark } from "./logo";
import { CommandPalette } from "./command-palette";
import { CompanionPrompt } from "./companion-prompt";
import { NotificationPopups } from "@/features/system/components/notification-popups";
import { MobileSidebar, Sidebar } from "./sidebar";
import { Topbar } from "./topbar";

const SHORTCUTS: [string[], string][] = [
  [["Ctrl", "K"], "Open the command palette"],
  [["g", "h"], "Go to Home"],
  [["g", "t"], "Go to Tasks"],
  [["g", "a"], "Go to Approvals"],
  [["g", "m"], "Go to Messages"],
  [["g", "l"], "Go to Leave"],
  [["?"], "Show this list"],
  [["Esc"], "Close any dialog or sheet"],
];

/**
 * The frame does not depend on the page. AppShell is drawn again whenever the page's address changes (a view switch, a
 * filter) or the idle countdown moves; without memo every link of both side bars (about 100) was drawn again each time.
 */
const FrameSidebar = React.memo(Sidebar);
const FrameMobileSidebar = React.memo(MobileSidebar);
const FrameTopbar = React.memo(Topbar);
const FrameCompanionPrompt = React.memo(CompanionPrompt);
const FrameCommandPalette = React.memo(CommandPalette);
const FrameNotificationPopups = React.memo(NotificationPopups);

function ShortcutsDialog() {
  const open = useUi((s) => s.shortcutsOpen);
  const setOpen = useUi((s) => s.setShortcuts);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent size="sm" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
        </DialogHeader>
        <ul className="grid gap-2">
          {SHORTCUTS.map(([keys, label]) => (
            <li key={label} className="flex items-center justify-between text-[13px]">
              {label}
              <span className="flex gap-1">
                {keys.map((k) => (
                  <Kbd key={k}>{k}</Kbd>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

function IdleDialog({ secondsLeft, onStay }: { secondsLeft: number; onStay: () => void }) {
  const signOut = useSession((s) => s.signOut);
  return (
    <Dialog open onOpenChange={(o) => !o && onStay()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Still there?</DialogTitle>
          <DialogDescription>
            You&apos;ll be signed out in <span className="font-mono font-semibold text-foreground tabular">0:{String(secondsLeft).padStart(2, "0")}</span> because there
            was no activity.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={signOut}>
            Sign out
          </Button>
          <Button onClick={onStay}>Stay signed in</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const hydrated = useHydrated();
  const stage = useSession((s) => s.stage);
  const router = useRouter();
  const setPalette = useUi((s) => s.setPalette);
  const setShortcuts = useUi((s) => s.setShortcuts);
  const timers = useSessionTimers();
  useBrowserSignals(); // the Aceva tab in front or in the background, and which tab of a screen is open
  const directory = useDirectory(); // warm the directory cache for EmpChips
  useCommsRealtime(); // Module 14 live: messages, receipts and presence over the WebSocket
  const viewer = useViewer();
  const [unreachable, setUnreachable] = React.useState(false);

  const viewAs = useSession((s) => s.viewAs);
  React.useEffect(() => {
    if (!hydrated) return;
    // Mock mode only: ?as=ACV-0007 opens the page as that persona (demos, screenshots).
    const as = API_MODE === "mock" && !isLive("m2") ? new URLSearchParams(window.location.search).get("as") : null;
    if (as && EMPLOYEES.some((e) => e.empId === as)) {
      if (useSession.getState().empId !== as) viewAs(as);
      return;
    }
    if (stage !== "signed_in") router.replace("/login");
  }, [hydrated, stage, router, viewAs]);

  // Live login: ask the server who this really is (the cookie, not this screen's memory, is the truth).
  const applyServerStage = useSession((s) => s.applyServerStage);
  const signOutLocal = useSession((s) => s.signOutLocal);
  React.useEffect(() => {
    if (!hydrated || !isLive("m2") || stage !== "signed_in") return;
    authApi
      .me()
      .then((me) => {
        useSession.getState().setLiveMe({ empId: me.empId, name: me.name, level: me.level, roleKey: me.roleKey, duties: me.duties, permissions: me.permissions });
        if (me.stage !== "ok") {
          applyServerStage(me.empId, me.stage);
          router.replace(me.stage === "password_change_required" ? "/first-login" : me.stage === "2fa_required" ? "/login/verify" : "/login/setup");
        } else if (useSession.getState().empId !== me.empId) {
          applyServerStage(me.empId, "ok");
        }
      })
      .catch((error) => {
        // Only a real "not signed in" answer ends the login on this screen. A network problem or a request cut off because the
        // page was left or reloaded must NOT sign anyone out (that used to log people out on a fast navigation).
        if (!(error instanceof ApiError) || error.status !== 401) return setUnreachable(true);
        signOutLocal();
        router.replace("/login?expired=1");
      });
  }, [hydrated, stage, router, applyServerStage, signOutLocal]);

  useHotkeys({
    "mod+k": () => setPalette(true),
    "?": () => setShortcuts(true),
    "g h": () => router.push("/"),
    "g t": () => router.push("/tasks"),
    "g a": () => router.push("/approvals"),
    "g m": () => router.push("/messages"),
    "g l": () => router.push("/leave"),
  });

  // Real login: no screen is drawn until the server has said who this is (and, with Module 3, who the people are), so
  // nothing is built from a guess.
  const waitingForServer = (isLive("m2") && !viewer) || (isLive("m3") && directory.isPending);
  if (!hydrated || stage !== "signed_in" || waitingForServer) {
    // Someone who is not signed in is about to be sent to the sign-in page: no app frame for them, just the logo.
    if (hydrated && stage !== "signed_in") {
      return (
        <div className="grid min-h-dvh place-content-center">
          <AcevaMark size={40} className="animate-pulse motion-reduce:animate-none" />
        </div>
      );
    }
    // Starting up, or waiting for the server to say who this is: the page's frame as grey shapes.
    return (
      <div className="relative">
        <AppShellSkeleton />
        {hydrated && unreachable && !viewer && (
          <div className="fixed inset-0 z-50 grid place-content-center justify-items-center gap-3 bg-background/85 backdrop-blur-[2px]">
            <p className="text-[13px] text-muted-foreground">Can&apos;t reach the server.</p>
            <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
              Try again
            </Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-lg focus:bg-card focus:px-3 focus:py-2 focus:shadow-float">
        Skip to content
      </a>
      {/* The menu and the top bar are for the screen: a printed page holds only the page itself. */}
      <div className="contents print:hidden">
        <FrameSidebar />
        <FrameMobileSidebar />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="contents print:hidden">
          <FrameTopbar secondsLeft={timers.secondsLeft} limitMin={timers.limitMin} isIdle={timers.isIdle} />
          <FrameCompanionPrompt />
        </div>
        <main id="main" className="flex-1 px-4 pb-16 sm:px-6 lg:px-8 print:p-0">
          <React.Suspense fallback={null}>{children}</React.Suspense>
        </main>
      </div>
      <FrameCommandPalette />
      <DialogsHost />
      <FileViewerHost />
      <FrameNotificationPopups />
      <ShortcutsDialog />
      {timers.warn && <IdleDialog secondsLeft={timers.secondsLeft} onStay={timers.stay} />}
    </div>
  );
}
