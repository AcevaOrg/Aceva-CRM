"use client";
/**
 * The saved USD rates (PKR for 1 USD), one per day, in LIVE mode (m9). The Finance person adds them (finance.entry_create);
 * a saved rate is not changed, and every entry keeps the rate it used. Shown in Settings, and on the General ledger page, because
 * the Finance person has no access to Settings.
 */
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { rateSchema, type ExchangeRateView } from "@aceva/contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/misc";
import { ErrorState } from "@/components/shared/states";
import { http } from "@/lib/api/http";
import { useCan } from "@/lib/auth/viewer";
import { formatDate, pkCalendarDay } from "@/lib/dates";

const SHOWN = 12;

export function ExchangeRates() {
  const can = useCan("finance.entry_create");
  const qc = useQueryClient();
  // Under "ledger", so saving also refreshes the rates the entry screens use.
  const q = useQuery({ queryKey: ["ledger", "saved-rates"], queryFn: () => http.get<ExchangeRateView[]>("/exchange-rates") });
  const [date, setDate] = React.useState(() => pkCalendarDay());
  const [rate, setRate] = React.useState("");
  const taken = q.data?.some((r) => r.date === date) ?? false;
  const valid = !!date && !taken && rateSchema.safeParse(rate).success;
  const add = useMutation({
    mutationFn: () => http.post<ExchangeRateView>("/exchange-rates", { date, rate }),
    onSuccess: async () => {
      toast.success("Rate saved", { description: `1 USD = ${rate} PKR on ${formatDate(date)}.` });
      setRate("");
      await qc.invalidateQueries({ queryKey: ["ledger"] });
    },
    onError: (e) => toast.error(e.message),
  });

  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-40 rounded-lg" />;
  return (
    <div className="grid gap-3">
      <p className="text-[13px] font-medium">USD → PKR rates</p>
      {q.data.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-3 text-[13px] text-muted-foreground">No rates saved yet.</p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border text-[13px]">
          {q.data.slice(0, SHOWN).map((r, i) => (
            <li key={r.id} className="flex items-center justify-between gap-3 px-4 py-2">
              <span className="w-28 text-muted-foreground">{formatDate(r.date)}</span>
              <span className="font-mono font-semibold tabular">1 USD = {Number(r.rate).toFixed(2)} PKR</span>
              <span className="w-16 text-right">{i === 0 && <Badge tone="success">Latest</Badge>}</span>
            </li>
          ))}
        </ul>
      )}
      {can ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) add.mutate();
          }}
        >
          <Field label="Date" htmlFor="rate-date">
            <Input id="rate-date" type="date" value={date} max={pkCalendarDay()} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="PKR for 1 USD" htmlFor="rate-value">
            <Input id="rate-value" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ""))} placeholder="281.50" className="w-36 font-mono" />
          </Field>
          <Button type="submit" variant="outline" disabled={!valid} loading={add.isPending}>
            <Plus /> Add rate
          </Button>
          {taken && <p className="w-full text-[12.5px] text-muted-foreground">A rate is already saved for this day, and a saved rate is not changed.</p>}
        </form>
      ) : (
        <p className="text-[12.5px] text-muted-foreground">Your Finance person adds the rates, on the General ledger page (the “USD rates” button).</p>
      )}
    </div>
  );
}
