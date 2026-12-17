"use client";
/**
 * Shows a pop-up when a new notification arrives (mounted once, in the app shell). The bell looks for new ones every 30
 * seconds (see useNotifications); this only decides which of them deserve a pop-up. Nothing is shown for what was already
 * there when the page opened.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useSession } from "@/lib/auth/session";
import { useMarkRead, useNotifications } from "../hooks";
import { newArrivals, popupPlan } from "../notification-popups";
import { NotificationsSeen } from "./notifications-seen";

export function NotificationPopups() {
  const router = useRouter();
  const empId = useSession((s) => s.empId);
  const { data } = useNotifications({ poll: true });
  const { mutate: markRead } = useMarkRead();
  /** The ids seen at the last look, for this person. A different person (sign-out, sign-in) starts again, silently. */
  const known = React.useRef<{ empId: string; ids: Set<string> } | null>(null);

  React.useEffect(() => {
    if (!empId || !data) return;
    if (known.current?.empId !== empId) {
      known.current = { empId, ids: new Set(data.map((n) => n.id)) };
      return;
    }
    const ids = known.current.ids;
    const arrivals = newArrivals(ids, data);
    data.forEach((n) => ids.add(n.id));
    const plan = popupPlan(arrivals, window.location.pathname + window.location.search);
    if (plan.kind === "each") {
      for (const n of plan.items) {
        toast(n.title, {
          id: `notification-${n.id}`,
          description: n.body,
          action: {
            label: "View",
            onClick: () => {
              markRead([n.id]);
              router.push(n.link ?? "/notifications");
            },
          },
        });
      }
    } else if (plan.kind === "summary") {
      toast(`${plan.count} new notifications`, {
        id: "notifications-summary",
        description: "Open the bell to read them.",
        action: { label: "View all", onClick: () => router.push("/notifications") },
      });
    }
  }, [data, empId, markRead, router]);

  // The same list also clears the side bar's numbers as the person opens the pages they point to.
  return (
    <React.Suspense fallback={null}>
      <NotificationsSeen key={empId} list={data} />
    </React.Suspense>
  );
}
