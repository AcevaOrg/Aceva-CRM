"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import {
  Bell, CheckCheck, Keyboard, Lock, LogIn, LogOut, Monitor, Moon, Sun, UserRound, Users, Timer, CircleCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Avatar } from "@/components/ui/misc";
import { Popover, PopoverContent, PopoverTrigger, Tip } from "@/components/ui/overlays";
import { SegmentedControl } from "@/components/ui/controls";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LevelMark } from "@/components/shared/level-mark";
import { useQueryClient } from "@tanstack/react-query";
import { useMarkRead, useNotifications, useUnreadCount } from "@/features/system/hooks";
import { notificationHref } from "@/features/system/live-map";
import { NOTIFICATION_GROUP, type Notification } from "@/features/system/types";
import { useCheckInState } from "@/features/attendance/check-in-state";
import { hoursMinutes, sessionRangeLabel } from "@/features/attendance/logic";
import { API_MODE, isLive } from "@/lib/api/http";
import { ROLE_LABEL } from "@/lib/auth/permissions";
import { useSession } from "@/lib/auth/session";
import { useViewer } from "@/lib/auth/viewer";
import { formatRelative } from "@/lib/dates";
import { useUi } from "@/lib/ui-store";
import { cn } from "@/lib/utils";
import { EMPLOYEES } from "@/mocks/seed/people";

/* ---------------- Check-in pill ---------------- */

/**
 * The top bar's check-in: a Check in button whenever a check-in is possible (at any time, many times a day), the running time with a
 * Check out button while a session is open, and the reason when the server does not allow a check-in (office network, locked month).
 */
export function CheckInPill() {
  const { state, checkIn, checkOut, checkingIn, checkingOut } = useCheckInState(5_000);
  if (!state) return null;
  const { phase, message } = state;

  if (!state.openSession && state.canCheckIn) {
    const title = state.sessions.length ? `Checked out. Time at work today: ${hoursMinutes(state.workedMinutes)}. ${state.infoLine ?? ""}` : [message.detail, state.infoLine].filter(Boolean).join(" ");
    return (
      <Button size="sm" variant="signal" loading={checkingIn} title={title} onClick={() => void checkIn()}>
        <LogIn /> <span className="hidden sm:inline">{state.sessions.length ? "Check in again" : "Check in"}</span>
      </Button>
    );
  }

  // Check-in is not possible right now (office network, locked month, employment dates): say why.
  if (!state.openSession) {
    const short = phase === "office_only" ? "Office network only" : "Check-in unavailable";
    return (
      <Popover>
        <PopoverTrigger asChild>
          <button className="inline-flex h-8 items-center gap-2 rounded-full border border-border bg-card px-3 text-[12.5px] font-medium text-muted-foreground shadow-strata transition hover:bg-muted">
            <Lock className="size-3.5" aria-hidden />
            <span className="hidden sm:inline">{short}</span>
            <span className="sr-only sm:hidden">{short}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-72">
          <p className="text-[13.5px] font-semibold">{message.title}</p>
          <p className="mt-1 text-[12.5px] text-muted-foreground">{message.detail}</p>
          <Link href="/attendance" className="mt-3 block text-[12.5px] font-medium text-primary hover:underline">
            My attendance
          </Link>
        </PopoverContent>
      </Popover>
    );
  }

  // A session is open: the time at work today (live, all sessions) and the Check out button.
  const elapsed = hoursMinutes(state.workedMinutes);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button className="inline-flex h-8 items-center gap-2 rounded-full border border-border bg-card px-3 text-[12.5px] font-medium shadow-strata transition hover:bg-muted">
          <span className="size-2 rounded-full bg-signal animate-pulse-signal" aria-hidden />
          <span className="tabular">{elapsed}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Today</p>
        <ol className="mt-2 grid gap-0.5 text-[13px] tabular" aria-label="Today's sessions">
          {state.sessions.map((x) => (
            <li key={x.id} className="flex justify-between gap-2">
              <span>{sessionRangeLabel(x)}</span>
              {x.minutes !== null && <span className="text-muted-foreground">{hoursMinutes(x.minutes)}</span>}
            </li>
          ))}
        </ol>
        <dl className="mt-2 grid grid-cols-2 gap-y-1 border-t border-border pt-2 text-[13px]">
          <dt className="text-muted-foreground">Time at work (live)</dt>
          <dd className="text-right tabular">{elapsed}</dd>
        </dl>
        <Button className="mt-3 w-full" variant="outline" loading={checkingOut} disabled={!state.canCheckOut} onClick={() => void checkOut()}>
          <LogOut /> Check out
        </Button>
        <Link href="/attendance" className="mt-2 block text-center text-[12.5px] text-primary hover:underline">
          My attendance
        </Link>
      </PopoverContent>
    </Popover>
  );
}

/* ---------------- Session ring ---------------- */

export function SessionRing({ secondsLeft, limitMin, isIdle }: { secondsLeft: number; limitMin: number; isIdle: boolean }) {
  const pct = Math.max(0, Math.min(1, secondsLeft / (limitMin * 60)));
  const size = 26;
  const r = 10;
  const c = 2 * Math.PI * r;
  const low = secondsLeft <= 120;
  return (
    <Tip
      content={
        <span className="grid gap-0.5">
          <span className="font-semibold">{isIdle ? "Idle" : "Active"} · signs out in {Math.ceil(secondsLeft / 60)} min</span>
          <span className="opacity-80">After {limitMin} minutes without activity{limitMin === 10 ? " on finance screens" : ""}. Signed out after 12 hours in any case, and at 2:00 AM unless you are checked in.</span>
        </span>
      }
    >
      <span tabIndex={0} className="relative hidden size-8 place-content-center rounded-full outline-none sm:grid" aria-label={`Session: ${Math.ceil(secondsLeft / 60)} minutes until automatic sign-out`}>
        <svg width={size} height={size} className="-rotate-90">
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--muted)" strokeWidth={3} />
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={low ? "var(--danger)" : isIdle ? "var(--warning)" : "var(--zone-control)"} strokeWidth={3} strokeDasharray={`${c * pct} ${c}`} strokeLinecap="round" />
        </svg>
        <Timer className="absolute left-1/2 top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 text-muted-foreground" />
      </span>
    </Tip>
  );
}

/* ---------------- Notifications ---------------- */

function NotificationRow({ n, onOpen }: { n: Notification; onOpen: () => void }) {
  return (
    // only ever a path inside the app: anything else opens the notifications page
    <Link href={notificationHref(n)} onClick={onOpen} className={cn("flex gap-3 rounded-lg px-2.5 py-2 transition hover:bg-muted", !n.read && "bg-primary/5")}>
      <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", n.read ? "bg-transparent" : "bg-primary")} aria-hidden />
      <span className="grid min-w-0 gap-0.5">
        <span className="text-[13px] font-medium leading-snug">{n.title}</span>
        {n.body && <span className="line-clamp-2 text-[12px] text-muted-foreground">{n.body}</span>}
        <span className="text-[11px] text-muted-foreground">{formatRelative(n.at)}</span>
      </span>
    </Link>
  );
}

export function NotificationsPopover() {
  const [tab, setTab] = React.useState<"all" | "approvals" | "mentions">("all");
  const [open, setOpen] = React.useState(false);
  const { data = [], isLoading } = useNotifications({ enabled: open });
  const markRead = useMarkRead();
  // The badge is the SERVER's total (the list holds only the newest notices), read once a minute.
  const count = useUnreadCount().data;
  const unread = count ?? 0;
  // When that number changes, a notifications page that is open reads its list again.
  const qc = useQueryClient();
  const previous = React.useRef<number | undefined>(undefined);
  React.useEffect(() => {
    if (previous.current !== undefined && count !== undefined && count !== previous.current) void qc.invalidateQueries({ queryKey: ["system", "notifications"] });
    previous.current = count;
  }, [count, qc]);
  const list = data.filter((n) => tab === "all" || NOTIFICATION_GROUP[n.type] === tab).slice(0, 8);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="icon" variant="ghost" className="relative" aria-label={`Notifications, ${unread} unread`}>
          <Bell />
          {unread > 0 && (
            <span className="absolute right-1 top-1 grid h-4 min-w-4 place-content-center rounded-full bg-danger px-1 text-[9.5px] font-bold text-white tabular">
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(92vw,380px)] p-0">
        <div className="flex items-center justify-between px-4 pb-2 pt-3">
          <p className="font-semibold">Notifications</p>
          <Button size="sm" variant="ghost" onClick={() => markRead.mutate(undefined, { onError: (e) => toast.error(e.message) })} disabled={!unread}>
            <CheckCheck /> Mark all read
          </Button>
        </div>
        <div className="px-4 pb-2">
          <SegmentedControl
            size="sm"
            value={tab}
            onChange={setTab}
            className="w-full"
            options={[
              { value: "all", label: "All" },
              { value: "approvals", label: "Approvals" },
              { value: "mentions", label: "Mentions" },
            ]}
          />
        </div>
        <div className="max-h-[60vh] overflow-y-auto px-1.5 pb-1.5 scrollbar-thin">
          {list.length ? (
            list.map((n) => <NotificationRow key={n.id} n={n} onOpen={() => { setOpen(false); if (!n.read) markRead.mutate([n.id]); }} />)
          ) : isLoading ? (
            <p className="py-10 text-center text-[13px] text-muted-foreground">Loading…</p>
          ) : (
            <p className="flex items-center justify-center gap-2 py-10 text-[13px] text-muted-foreground">
              <CircleCheck className="size-4" /> {tab === "all" && !unread ? "You're all caught up" : "Nothing new here"}
            </p>
          )}
        </div>
        <Link href="/notifications" onClick={() => setOpen(false)} className="block border-t border-border py-2.5 text-center text-[12.5px] font-medium text-primary hover:bg-muted">
          See all notifications
        </Link>
      </PopoverContent>
    </Popover>
  );
}

/* ---------------- User menu (theme, View as, sign out) ---------------- */

export function UserMenu() {
  const viewer = useViewer();
  const { theme, setTheme } = useTheme();
  const viewAs = useSession((s) => s.viewAs);
  const signOut = useSession((s) => s.signOut);
  const setShortcuts = useUi((s) => s.setShortcuts);
  const router = useRouter();
  if (!viewer) return null;
  const e = viewer.employee;
  return (
    <DropdownMenu>
      <Button variant="ghost" className="h-9 gap-2 rounded-full pl-1 pr-2" asChild>
        <DropdownMenuTrigger aria-label="Account menu">
          <Avatar name={e.name} empId={e.empId} hue={e.avatarHue} size={28} />
          <span className="hidden max-w-28 truncate text-[13px] font-medium md:inline">{e.name.split(" ")[0]}</span>
        </DropdownMenuTrigger>
      </Button>
      <DropdownMenuContent align="end" className="w-64">
        <div className="flex items-center gap-3 px-2 py-2">
          <Avatar name={e.name} empId={e.empId} hue={e.avatarHue} size={36} />
          <div className="min-w-0">
            <p className="truncate text-[13px] font-semibold">{e.name}</p>
            <p className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
              <LevelMark level={e.level} /> {e.designation} · <span className="font-mono">{e.empId}</span>
            </p>
          </div>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => router.push("/account")}>
          <UserRound /> My account
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setShortcuts(true)}>
          <Keyboard /> Keyboard shortcuts
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            {theme === "dark" ? <Moon /> : theme === "light" ? <Sun /> : <Monitor />} Theme
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="min-w-40">
            <DropdownMenuRadioGroup value={theme} onValueChange={setTheme}>
              <DropdownMenuRadioItem value="light"><Sun /> Light</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="dark"><Moon /> Dark</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="system"><Monitor /> System</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {API_MODE === "mock" && !isLive("m2") && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Users /> View as… <span className="ml-auto text-[10px] font-semibold uppercase text-muted-foreground">Demo</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-72">
              <DropdownMenuLabel>Switch persona</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={e.empId}
                onValueChange={(id) => {
                  viewAs(id);
                  const p = EMPLOYEES.find((x) => x.empId === id);
                  toast(`Now viewing as ${p?.name}`, { description: `${ROLE_LABEL[p!.role]} · Level ${p?.level}` });
                  router.push("/");
                }}
              >
                {EMPLOYEES.map((p) => (
                  <DropdownMenuRadioItem key={p.empId} value={p.empId}>
                    <span className="grid min-w-0 leading-tight">
                      <span className="truncate">{p.name}</span>
                      <span className="text-[11px] text-muted-foreground">
                        L{p.level} · {ROLE_LABEL[p.role]}
                        {p.duties.includes("finance") ? " · Finance duty" : ""}
                      </span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          destructive
          onSelect={() => {
            signOut();
            router.push("/login");
          }}
        >
          <LogOut /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
