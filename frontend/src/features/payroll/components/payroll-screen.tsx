"use client";
/**
 * /payroll. People with payroll.view (Finance prepares; the Director and the CEO / Founder / Owner view) get the three tabs.
 * Everybody else sees only their own payslips. The month and the tab stay in the address (?tab=salaries&month=2026-11).
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarDays, ChartColumn, Receipt, Wallet } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useUrlState } from "@/hooks/use-url-state";
import { useCan } from "@/lib/auth/viewer";
import { companyMonthKey } from "@/lib/dates";
import { isMonthKey } from "../logic";
import type { PayrollTab } from "../types";
import { MonthTab } from "./month-tab";
import { MyPayslipsScreen } from "./my-payslips";
import { PayrollGate } from "./payroll-bits";
import { ReportsTab } from "./reports-tab";
import { SalariesTab } from "./salaries-tab";

const TABS: PayrollTab[] = ["month", "salaries", "reports"];

export function PayrollScreen() {
  const canView = useCan("payroll.view");
  if (!canView) return <MyPayslipsScreen />;
  return (
    <PayrollGate title="Payroll">
      <PayrollDashboard />
    </PayrollGate>
  );
}

function PayrollDashboard() {
  const router = useRouter();
  const current = companyMonthKey();
  const [rawTab, setTab] = useUrlState<string>("tab", "month");
  const [rawMonth, setMonth] = useUrlState<string>("month", current);
  const tab = (TABS as string[]).includes(rawTab) ? (rawTab as PayrollTab) : "month";
  const month = isMonthKey(rawMonth) ? rawMonth : current;

  return (
    <>
      <PageHeader
        title="Payroll"
        description="One fixed monthly salary for each person. Net salary = fixed salary − advance salary − income tax − other deductions. Only the fixed salary is required."
        seal="highly"
        actions={
          <Button asChild variant="outline">
            <Link href="/payroll/payslips">
              <Receipt /> My payslips
            </Link>
          </Button>
        }
      />
      <Tabs value={tab} onValueChange={(v) => setTab(v as PayrollTab)}>
        <TabsList>
          <TabsTrigger value="month">
            <CalendarDays /> Monthly payroll
          </TabsTrigger>
          <TabsTrigger value="salaries">
            <Wallet /> Salary details
          </TabsTrigger>
          <TabsTrigger value="reports">
            <ChartColumn /> Reports
          </TabsTrigger>
        </TabsList>
        <TabsContent value="month">
          <MonthTab month={month} setMonth={setMonth} onOpenSalaries={() => setTab("salaries")} />
        </TabsContent>
        <TabsContent value="salaries">
          <SalariesTab />
        </TabsContent>
        <TabsContent value="reports">
          {/* One address change: the tab goes back to its default and the month is set. */}
          <ReportsTab onOpen={(m) => router.replace(m === current ? "/payroll" : `/payroll?month=${m}`, { scroll: false })} />
        </TabsContent>
      </Tabs>
    </>
  );
}
