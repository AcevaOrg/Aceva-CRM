"use client";
/** Currencies and exchange rates in LIVE mode (m9): the two currencies the books use and the saved USD rates. */
import * as React from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ExchangeRates } from "@/features/ledger/components/exchange-rates";
import { SettingRow } from "./settings-sections-work";

export function LiveCurrenciesSection() {
  return (
    <Card>
      <CardContent className="grid gap-5 pt-5">
        <SettingRow label="Main currency" hint="All statements are kept in PKR.">
          <Badge tone="finance" className="text-[13px]">PKR · Pakistani rupee</Badge>
        </SettingRow>
        <SettingRow label="Second currency" hint="Each USD entry saves the rate used.">
          <Badge tone="neutral" className="text-[13px]">USD · US dollar</Badge>
        </SettingRow>
        <SettingRow label="USD balances at month end" hint="The gain or loss is posted as a step of month close.">
          <Button variant="outline" size="sm" asChild>
            <Link href="/finance/close">
              Month close <ArrowRight />
            </Link>
          </Button>
        </SettingRow>
        <ExchangeRates />
      </CardContent>
    </Card>
  );
}
