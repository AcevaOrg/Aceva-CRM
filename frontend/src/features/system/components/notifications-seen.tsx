"use client";
/**
 * Marks a notification read once the person opens the page it is about, so its red number in the side bar goes away
 * (the rules are in ../nav-alerts.ts). Reads the page's query, so it sits inside a Suspense boundary.
 *
 * Only while the person is really here: marking read counts as activity on the server, so doing it on an unattended screen
 * would keep an idle session signed in.
 */
import * as React from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { whenPersonIsHere } from "@/features/comms/realtime";
import { useMarkRead } from "../hooks";
import { seenHere } from "../nav-alerts";
import type { Notification } from "../types";

export function NotificationsSeen({ list }: { list: Notification[] | undefined }) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const { mutate: markRead } = useMarkRead();
  /** Ids already sent, so one look is one request. A refused request is forgotten and tried at the next look. */
  const sent = React.useRef(new Set<string>());

  // Start watching for clicks and key presses now, so the click that opens a page later counts as being here.
  React.useEffect(() => whenPersonIsHere(() => undefined), []);

  React.useEffect(() => {
    const ids = (list ?? []).filter((n) => !n.read && !sent.current.has(n.id) && seenHere(n.link, pathname, search)).map((n) => n.id);
    if (!ids.length) return;
    return whenPersonIsHere(() => {
      ids.forEach((id) => sent.current.add(id));
      markRead(ids, { onError: () => ids.forEach((id) => sent.current.delete(id)) });
    });
  }, [list, pathname, search, markRead]);

  return null;
}
