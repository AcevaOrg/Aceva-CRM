"use client";
/**
 * Session timers (plan §6, spec §4.6):
 *  - idle logout after 30 min (10 min on finance screens, and on Home while it shows the live finance cards). The 30 minutes
 *    count from the newest input of ANY Aceva tab of this browser (shared-activity.ts); the finance 10 minutes stay per screen
 *  - a sign-out in one tab sends the other tabs to the login screen
 *  - "still here" heartbeat every 60 s
 *  - one screen event per page open
 *
 * Input timestamps live in the shared-activity object (a ref) that is only touched in event handlers and effects;
 * the visible countdown is recomputed by an interval and stored in state.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useSession } from "@/lib/auth/session";
import { useCan } from "@/lib/auth/viewer";
import { HOME_FINANCE_LIVE } from "@/features/home/live";
import { sendHeartbeat, trackScreen } from "@/lib/telemetry";
import { WORKING_EVENT } from "@/lib/companion";
import { matchNav, navForViewer } from "@/lib/nav";
import { type InputScope, type SharedActivity, browserTransport, createSharedActivity, linkSignOut } from "./shared-activity";

export const FINANCE_PREFIXES = ["/finance", "/payroll", "/billing"];

export function isFinanceRoute(pathname: string) {
  return FINANCE_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

/**
 * Does this screen use the 10-minute finance idle limit? The finance routes, and Home ("/") while it shows this viewer the live
 * finance cards (Module 11 switched on, `insights.view`): profit and cash must not stay on an unattended screen for 30 minutes.
 */
export function usesFinanceIdleLimit(pathname: string, home: { financeCardsLive: boolean; seesInsights: boolean }) {
  return isFinanceRoute(pathname) || (pathname === "/" && home.financeCardsLive && home.seesInsights);
}

const IDLE_AFTER_MS = 5 * 60_000;

/**
 * The countdown as the screen needs it: to the whole minute while more than 2 minutes are left (the ring and its tip show
 * minutes), to the second in the last 2 minutes (the ring turns red, then the "Still there?" box counts down).
 */
export function coarseSeconds(secondsLeft: number): number {
  return secondsLeft > 120 ? Math.ceil(secondsLeft / 60) * 60 : secondsLeft;
}

/**
 * The countdown at `now` for a last input at `lastInput` (ms) and a limit in minutes: seconds left (coarse, see above) and
 * whether the person counts as away (no input for 5 minutes).
 */
export function idleCountdown({ now, lastInput, limitMin }: { now: number; lastInput: number; limitMin: number }) {
  const idleMs = now - lastInput;
  return {
    secondsLeft: coarseSeconds(Math.max(0, Math.round((limitMin * 60_000 - idleMs) / 1000))),
    isIdle: idleMs > IDLE_AFTER_MS,
  };
}

export function useSessionTimers() {
  const pathname = usePathname();
  const empId = useSession((s) => s.empId);
  const signOutIdle = useSession((s) => s.signOutIdle);
  // The input times shared with the other Aceva tabs of this browser (slice 0): created when the shell mounts.
  const shared = useRef<SharedActivity | null>(null);
  // When this tab last sent the "still here" heartbeat: "used this minute" means input after it.
  const lastBeat = useRef(0);
  const seesInsights = useCan("insights.view");
  const seesPayroll = useCan("payroll.view");
  const onFinanceScreen = usesFinanceIdleLimit(pathname, { financeCardsLive: HOME_FINANCE_LIVE, seesInsights });
  const limitMin = onFinanceScreen ? 10 : 30;
  // The 30-minute limit follows the newest input of ANY tab, so a tab nobody touches no longer signs out a person working in
  // another tab. The finance 10-minute limit stays per screen: a finance screen left alone for 10 minutes still ends the session.
  const scope: InputScope = onFinanceScreen ? "own" : "any";
  const [state, setState] = useState({ secondsLeft: limitMin * 60, isIdle: false });

  const compute = useCallback(() => {
    const next = idleCountdown({ now: Date.now(), lastInput: shared.current?.lastInput(scope) ?? Date.now(), limitMin });
    // Nothing on screen changes between two readings of the same minute: keep the old state so the whole frame is not drawn again.
    setState((prev) => (prev.secondsLeft === next.secondsLeft && prev.isIdle === next.isIdle ? prev : next));
  }, [limitMin, scope]);

  // Input listeners, the link to the other tabs, and the sign-out shared between tabs (S2).
  useEffect(() => {
    const activity = createSharedActivity(browserTransport());
    shared.current = activity;
    activity.markInput(); // opening the page counts as input, as before
    lastBeat.current = Date.now();
    const mark = () => activity.markInput();
    const events = ["mousemove", "keydown", "pointerdown", "scroll", "touchstart"] as const;
    events.forEach((e) => window.addEventListener(e, mark, { passive: true }));

    // S2: this tab's sign-out is told to the others; another tab's sign-out forgets the login here too (the app shell then sends
    // this tab to the login screen; the session is already ended on the server, so nothing is sent from here).
    const stopSignOut = linkSignOut(activity, {
      stage: () => useSession.getState().stage,
      signOutLocal: () => useSession.getState().signOutLocal(),
      subscribe: (listener) => useSession.subscribe((now, before) => listener(now.stage, before.stage)),
    });

    return () => {
      events.forEach((e) => window.removeEventListener(e, mark));
      stopSignOut();
      activity.close();
      shared.current = null;
    };
  }, []);

  // Countdown (every 5 s) + heartbeat (every 60 s). The heartbeat says "used this minute" when there was input since the last
  // beat: in any tab, or (finance screen) in this one.
  useEffect(() => {
    const tick = setInterval(compute, 5_000);
    const beat = setInterval(() => {
      const active = shared.current?.inputSince(lastBeat.current, scope) ?? false;
      lastBeat.current = Date.now();
      if (empId) sendHeartbeat(empId, active, limitMin === 10);
    }, 60_000);
    return () => {
      clearInterval(tick);
      clearInterval(beat);
    };
  }, [empId, compute, limitMin, scope]);

  // The companion says the person is working in one of the work tools (Salesforce, HubSpot, VS Code, ...). It counts as
  // using Aceva, so neither the sign-out nor the automatic check-out runs. The heartbeat goes at once: a background tab's
  // own timers can be slowed down by the browser.
  useEffect(() => {
    const working = () => {
      shared.current?.markInput();
      lastBeat.current = Date.now();
      if (empId) sendHeartbeat(empId, true, limitMin === 10);
      compute();
    };
    window.addEventListener(WORKING_EVENT, working);
    return () => window.removeEventListener(WORKING_EVENT, working);
  }, [empId, compute, limitMin]);

  // Screen view events.
  useEffect(() => {
    if (empId) trackScreen(empId, navForViewer(matchNav(pathname), () => seesPayroll)?.label ?? pathname, pathname);
  }, [pathname, empId, seesPayroll]);

  // Time's up: end the session (an external store, not React state). The server is told it was the idle timer, so the
  // logout is recorded as "timed out" (it believes this only if the session really was idle that long).
  useEffect(() => {
    if (state.secondsLeft === 0 && empId) signOutIdle(onFinanceScreen);
  }, [state.secondsLeft, empId, signOutIdle, onFinanceScreen]);

  const stay = useCallback(() => {
    shared.current?.markInput();
    compute();
  }, [compute]);

  return {
    secondsLeft: state.secondsLeft,
    limitMin,
    isIdle: state.isIdle,
    stay,
    warn: state.secondsLeft > 0 && state.secondsLeft <= 60,
  };
}
