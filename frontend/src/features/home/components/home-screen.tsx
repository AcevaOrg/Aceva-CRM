"use client";
/**
 * Home dashboards by level (plan §17, spec §9.12).
 * Each persona gets the widgets for their day. Live (m12 or m12d) the page makes one call, GET /dashboard/home, and hands each widget
 * its part; in the demo each widget reads its own module's hooks. The finance cards always come from Module 11 (see finance-widgets).
 */
import { PartyPopper } from "lucide-react";
import { useNow } from "@/hooks/use-now";
import { PageHeader } from "@/components/layout/page-header";
import { LevelMark } from "@/components/shared/level-mark";
import { useHolidayList } from "@/features/attendance/hooks";
import { ErrorState } from "@/components/shared/states";
import { useViewer, type Viewer } from "@/lib/auth/viewer";
import { companyDayDate, companyToday, formatWeekdayLong, greeting } from "@/lib/dates";
import { HomeDataProvider, useHomeData, useHomeSlice } from "../home-data";
import { HOME_LIVE } from "../live";
import { HomeLayout } from "./home-layouts";

/** One home layout per role in the structure: CEO / Founder / Owner, Director, CTO, Sales, Finance, Development. */
export type HomeVariant = "executive" | "director" | "cto" | "sales" | "finance" | "employee";

export function homeVariant(v: Viewer): HomeVariant {
  switch (v.employee.role) {
    case "owner":
      return "executive";
    case "director":
      return "director";
    case "cto":
      return "cto";
    case "sales":
      return "sales";
    case "finance":
      return "finance";
    default:
      return "employee";
  }
}

const SUBTITLE: Record<HomeVariant, string> = {
  executive: "The whole company at a glance. You see every activity; the Director approves.",
  director: "Everything waiting for your approval, plus finance, payroll and the sales team.",
  cto: "Development today: who's in, workload, reviews and security alerts.",
  sales: "Your sales day: targets, follow-ups and new replies.",
  finance: "Entries to finish, payroll to prepare, bills and invoices. The Director approves what you prepare.",
  employee: "Your tasks, attendance and leave for today.",
};

export function HomeScreen() {
  if (!HOME_LIVE) return <HomePage holiday={<DemoHoliday />} />;
  return (
    <HomeDataProvider>
      <HomePage holiday={<LiveHoliday />} notice={<LiveProblem />} />
    </HomeDataProvider>
  );
}

/**
 * `notice` sits above the layout and may come and go; the layout itself stays mounted, so the finance cards are not read again when a
 * refresh of the home data fails or recovers.
 */
function HomePage({ holiday, notice }: { holiday: React.ReactNode; notice?: React.ReactNode }) {
  const viewer = useViewer();
  const nowMs = useNow(60_000);
  const now = nowMs ? new Date(nowMs) : null;
  if (!viewer) return null;
  const variant = homeVariant(viewer);
  const e = viewer.employee;

  return (
    <>
      <PageHeader
        eyebrow={now ? formatWeekdayLong(companyDayDate(now)) : "Today"}
        title={`${now ? greeting(now) : "Hello"}, ${e.name.split(" ")[0]}`}
        description={SUBTITLE[variant]}
        meta={
          <>
            <span className="inline-flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
              <LevelMark level={e.level} /> {e.designation} · <span className="font-mono">{e.empId}</span>
            </span>
            {holiday}
          </>
        }
      />
      {notice}
      <HomeLayout variant={variant} />
    </>
  );
}

function HolidayBadge({ name }: { name: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-signal/60 bg-signal/30 px-2.5 py-0.5 text-[12px] font-medium text-signal-foreground">
      <PartyPopper className="size-3.5" /> Today is {name}, a public holiday
    </span>
  );
}

/** Without the one home call: the holiday list (the server's when attendance is connected). */
function DemoHoliday() {
  const nowMs = useNow(60_000);
  const holidays = useHolidayList();
  const holiday = nowMs ? holidays.find((h) => h.date === companyToday(nowMs)) : undefined; // until 2:00 AM, the evening's holiday
  return holiday ? <HolidayBadge name={holiday.name} /> : null;
}

/** Live: the server's holiday, as the check-in part of the home data names it (a layout without check-in shows no badge). */
function LiveHoliday() {
  const slice = useHomeSlice("check_in");
  return slice.status === "ok" && slice.data.holiday ? <HolidayBadge name={slice.data.holiday} /> : null;
}

/** The whole call failed and there is nothing to show: said once, here, instead of in every card. */
function LiveProblem() {
  const query = useHomeData();
  if (!query.isError || query.data) return null;
  return <ErrorState className="mb-5" error={query.error} onRetry={() => void query.refetch()} />;
}
