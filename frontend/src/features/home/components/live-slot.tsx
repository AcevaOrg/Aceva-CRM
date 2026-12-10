"use client";
/**
 * The states every live Home widget shares (loading, nothing to show, module not switched on, failed), so each widget only draws its
 * data. Used only when the Home page is live.
 */
import * as React from "react";
import type { HomeWidgetKey } from "@aceva/contracts";
import { ErrorState } from "@/components/shared/states";
import { isLive } from "@/lib/api/http";
import { useHomeSlice, type HomeDataOf } from "../home-data";
import { Widget, WidgetEmpty, WidgetSkeleton } from "./widget";

export type FrameStatus = "loading" | "empty" | "unavailable" | "error";

/** Draws the card of a widget around a body that is not its data. */
export type Frame = (body: React.ReactNode, status: FrameStatus) => React.ReactElement;

/** The usual frame: the widget's card. A module that is not switched on gets no link to its screen. */
export function cardFrame(card: Omit<React.ComponentProps<typeof Widget>, "children">): Frame {
  return function frame(body, status) {
    return (
      <Widget {...card} href={status === "unavailable" ? undefined : card.href}>
        {body}
      </Widget>
    );
  };
}

export function LiveSlot<K extends HomeWidgetKey>({
  widgetKey,
  frame,
  emptyText,
  skeleton,
  children,
}: {
  widgetKey: K;
  frame: Frame;
  emptyText: string;
  /** Replaces the whole loading card (for the widgets that are a row of cards). */
  skeleton?: React.ReactNode;
  children: (data: HomeDataOf<K>) => React.ReactNode;
}) {
  const slice = useHomeSlice(widgetKey);
  switch (slice.status) {
    case "hidden":
    case "failed":
      return null;
    case "loading":
      return skeleton ? <>{skeleton}</> : frame(<WidgetSkeleton />, "loading");
    case "empty":
      return frame(<WidgetEmpty>{emptyText}</WidgetEmpty>, "empty");
    case "unavailable":
      return frame(<WidgetEmpty>{slice.message}</WidgetEmpty>, "unavailable");
    case "error":
      return frame(<ErrorState error={new Error(slice.message)} onRetry={slice.retry} />, "error");
    case "ok":
      return <>{children(slice.data)}</>;
  }
}

/**
 * A widget whose figures the home data does not carry: the server answers only a placeholder ("unavailable", or "ok" once the module
 * adds its own server widget) for the people who get this card. The server still decides who gets it: a card it leaves out is not shown,
 * whatever is switched on here. When the module is live in this website, the module's own widget is shown, with its own calls (the
 * module's server routes check every request). When it is not live, a note says so: demo figures are never shown in place of live ones.
 */
export function LaterModuleSlot({
  widgetKey,
  moduleNumber,
  frame,
  emptyText,
  moduleWidget,
}: {
  widgetKey: "announcements" | "meetings" | "billing" | "my_sales_day" | "pipeline";
  moduleNumber: number;
  frame: Frame;
  emptyText: string;
  moduleWidget: React.ReactNode;
}) {
  const slice = useHomeSlice(widgetKey);
  if (isLive(`m${moduleNumber}`) && (slice.status === "ok" || slice.status === "unavailable")) return <>{moduleWidget}</>;
  return (
    <LiveSlot widgetKey={widgetKey} frame={frame} emptyText={emptyText}>
      {() => frame(<WidgetEmpty>{`Available when Module ${moduleNumber} is switched on`}</WidgetEmpty>, "unavailable")}
    </LiveSlot>
  );
}
