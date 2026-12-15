"use client";
/**
 * Session timers (plan §6, spec §4.6):
 *  - idle logout after 30 min (10 min on finance screens, and on Home while it shows the live finance cards)
 *  - "still here" heartbeat every 60 s
 *  - one screen event per page open
 *
 * Input timestamps live in refs that are only touched in event handlers and effects;
 * the visible countdown is recomputed by an interval and stored in state.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useSession } from "@/lib/auth/session";
import { useCan } from "@/lib/auth/viewer";
import { HOME_FINANCE_LIVE } from "@/features/home/live";
import { sendHeartbeat, trackScreen } from "@/lib/telemetry";
import { matchNav } from "@/lib/nav";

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

export function useSessionTimers() {
  const pathname = usePathname();
  const empId = useSession((s) => s.empId);
  const signOutIdle = useSession((s) => s.signOutIdle);
  const lastInput = useRef(0);
  const activeThisMinute = useRef(false);
  const seesInsights = useCan("insights.view");
  const onFinanceScreen = usesFinanceIdleLimit(pathname, { financeCardsLive: HOME_FINANCE_LIVE, seesInsights });
  const limitMin = onFinanceScreen ? 10 : 30;
  const [state, setState] = useState({ secondsLeft: limitMin * 60, isIdle: false });

  const compute = useCallback(() => {
    const idleMs = Date.now() - lastInput.current;
    const secondsLeft = coarseSeconds(Math.max(0, Math.round((limitMin * 60_000 - idleMs) / 1000)));
    const isIdle = idleMs > IDLE_AFTER_MS;
    // Nothing on screen changes between two readings of the same minute: keep the old state so the whole frame is not drawn again.
    setState((prev) => (prev.secondsLeft === secondsLeft && prev.isIdle === isIdle ? prev : { secondsLeft, isIdle }));
  }, [limitMin]);

  // Input listeners.
  useEffect(() => {
    lastInput.current = Date.now();
    const mark = () => {
      lastInput.current = Date.now();
      activeThisMinute.current = true;
    };
    const events = ["mousemove", "keydown", "pointerdown", "scroll", "touchstart"] as const;
    events.forEach((e) => window.addEventListener(e, mark, { passive: true }));
    return () => events.forEach((e) => window.removeEventListener(e, mark));
  }, []);

  // Countdown (every 5 s) + heartbeat (every 60 s).
  useEffect(() => {
    const tick = setInterval(compute, 5_000);
    const beat = setInterval(() => {
      if (empId) sendHeartbeat(empId, activeThisMinute.current, limitMin === 10);
      activeThisMinute.current = false;
    }, 60_000);
    return () => {
      clearInterval(tick);
      clearInterval(beat);
    };
  }, [empId, compute, limitMin]);

  // Screen view events.
  useEffect(() => {
    if (empId) trackScreen(empId, matchNav(pathname)?.label ?? pathname, pathname);
  }, [pathname, empId]);

  // Time's up: end the session (an external store, not React state). The server is told it was the idle timer, so the
  // logout is recorded as "timed out" (it believes this only if the session really was idle that long).
  useEffect(() => {
    if (state.secondsLeft === 0 && empId) signOutIdle(onFinanceScreen);
  }, [state.secondsLeft, empId, signOutIdle, onFinanceScreen]);

  const stay = useCallback(() => {
    lastInput.current = Date.now();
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
