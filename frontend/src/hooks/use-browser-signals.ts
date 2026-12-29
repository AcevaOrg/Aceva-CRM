"use client";
/**
 * Browser-tab signals (Module 4 add-on). Tells the server what the browser tab does inside Aceva:
 *  - "away": the Aceva tab went to the background for more than a few seconds (another browser tab came up, the window was
 *    minimised, or another window or app has the keyboard focus)
 *  - "back": it is in front again, and how long it was away
 *  - "section": the person opened another tab inside the current screen (for example "Alerts" on Activity)
 *  - "site": which website is in front, ONLY when the Aceva browser companion (an extension the person installed) says so
 *  - "app": which program is in front (its name only), ONLY when the companion's Windows helper says so
 *
 * A web page itself can say that the tab is not in front, never WHICH tab or app is: it cannot see that. So the first three
 * carry only interface labels and a duration. The companion (see lib/companion.ts) reports just the host name of the front
 * website; this hook forwards it over the person's own session while they are signed in. No page address, title or content,
 * and no keystrokes, ever leave this hook.
 */
import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { useSession } from "@/lib/auth/session";
import { readCompanionMessage, resetCompanion, setCompanion, WORKING_EVENT } from "@/lib/companion";
import { trackBrowser } from "@/lib/telemetry";
import { matchNav, navForViewer } from "@/lib/nav";
import { useCan } from "@/lib/auth/viewer";

/** A quick glance at another tab or window is not recorded: the tab must stay away this long. */
export const AWAY_AFTER_MS = 10_000;
const MAX_AWAY_SECONDS = 86_400;

/** The label of a tab element the way people read it ("Alerts"; a trailing count badge like "Alerts3" is dropped). Null when there is none. */
export function tabLabel(el: Element | null | undefined): string | null {
  const raw = el?.getAttribute("aria-label") ?? el?.textContent ?? "";
  // No regex look-behind here: older Safari versions cannot even load a script that contains one.
  const label = raw.replace(/\s+/g, " ").trim().replace(/([A-Za-z])\s*\d+$/, "$1").trim().slice(0, 60);
  return label || null;
}

/** The tab currently open inside the screen, if the screen has tabs. */
const openTab = () => tabLabel(document.querySelector('[role="tab"][aria-selected="true"]'));

export function useBrowserSignals() {
  const pathname = usePathname();
  const empId = useSession((s) => s.empId);
  const seesPayroll = useCan("payroll.view");
  const place = useRef({ screen: pathname, path: pathname });
  // The last tab the person opened on this screen (to ignore a click on the tab that is already open).
  const lastSection = useRef<string | null>(null);

  useEffect(() => {
    place.current = { screen: navForViewer(matchNav(pathname), () => seesPayroll)?.label ?? pathname, path: pathname };
    lastSection.current = null;
  }, [pathname, seesPayroll]);

  useEffect(() => {
    if (!empId) return;
    let awayAt: number | null = null; // when the tab left the front (null: in front)
    let reported = false; // was "away" sent for this stretch?
    let timer: ReturnType<typeof setTimeout> | null = null;

    const where = () => {
      const section = openTab();
      return { screen: place.current.screen, path: place.current.path, ...(section ? { section } : {}) };
    };
    const inFront = () => document.visibilityState === "visible" && document.hasFocus();

    const leave = () => {
      if (awayAt !== null) return;
      awayAt = Date.now();
      timer = setTimeout(() => {
        timer = null;
        if (awayAt === null) return;
        reported = true;
        trackBrowser(empId, { kind: "away", how: document.visibilityState === "hidden" ? "tab" : "window", ...where() });
      }, AWAY_AFTER_MS);
    };
    const enter = () => {
      if (awayAt === null) return;
      if (timer) clearTimeout(timer);
      timer = null;
      if (reported) trackBrowser(empId, { kind: "back", awaySeconds: Math.min(MAX_AWAY_SECONDS, Math.max(0, Math.round((Date.now() - awayAt) / 1000))), ...where() });
      awayAt = null;
      reported = false;
    };
    const sync = () => (inFront() ? enter() : leave());

    const opened = (el: Element | null) => {
      const tab = el?.closest?.('[role="tab"]') ?? null;
      const section = tabLabel(tab);
      if (!tab || !section || section === lastSection.current) return;
      lastSection.current = section;
      trackBrowser(empId, { kind: "section", section, screen: place.current.screen, path: place.current.path });
    };
    const onClick = (e: MouseEvent) => opened(e.target instanceof Element ? e.target : null);
    // Arrow keys move between tabs (and open them) without a click.
    const onKeyUp = (e: KeyboardEvent) => {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) opened(document.activeElement);
    };

    // The browser companion (if installed) says which website is in front. Only this window and this origin are heard.
    let lastHost: string | null | undefined;
    let lastApp: string | undefined; // the program and window title last sent, so the same thing is not sent twice
    const ack = (id: string) => window.postMessage({ source: "aceva-app", type: "ack", id }, window.location.origin);
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const msg = readCompanionMessage(event.data);
      if (!msg) return;
      if (msg.type === "hello") {
        setCompanion({ installed: true, version: msg.version });
        return;
      }
      if (msg.type === "working") {
        window.dispatchEvent(new Event(WORKING_EVENT));
        return;
      }
      if (msg.type === "site") {
        setCompanion({ installed: true, host: msg.host, at: Date.now() });
        if (msg.host !== lastHost) {
          lastHost = msg.host;
          trackBrowser(empId, msg.host === null ? { kind: "site", host: null } : { kind: "site", host: msg.host, ...(msg.host === window.location.hostname.toLowerCase() ? { own: true } : {}) });
        }
      }
      if (msg.type === "helper") {
        setCompanion({ installed: true, helper: msg.on });
        return;
      }
      if (msg.type === "app") {
        setCompanion({ installed: true, helper: true, app: msg.app, appTitle: msg.title ?? null, appAt: Date.now() });
        const key = `${msg.app ?? ""}\u0000${msg.title ?? ""}`;
        if (key !== lastApp) {
          lastApp = key;
          trackBrowser(empId, { kind: "app", app: msg.app, ...(msg.title ? { title: msg.title } : {}) });
        }
      }
      if ("id" in msg && msg.id) ack(msg.id); // tells the companion this tab is signed in and took the report
    };

    document.addEventListener("visibilitychange", sync);
    window.addEventListener("blur", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("message", onMessage);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keyup", onKeyUp, true);
    sync(); // a page opened in a background tab starts away
    window.postMessage({ source: "aceva-app", type: "ready" }, window.location.origin); // the companion answers with "hello" and the site in front now
    return () => {
      resetCompanion();
      window.removeEventListener("message", onMessage);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("blur", sync);
      window.removeEventListener("focus", sync);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keyup", onKeyUp, true);
      if (timer) clearTimeout(timer);
    };
  }, [empId]);
}
