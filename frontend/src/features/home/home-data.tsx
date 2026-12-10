"use client";
/**
 * Live Home: one answer of GET /dashboard/home, shared by the widgets through a small context. Each widget takes its own slice.
 */
import * as React from "react";
import type { HomeWidgetKey, HomeWidgetView } from "@aceva/contracts";
import { useHomeDashboard } from "./hooks";

/** The `data` the server sends for one widget key. */
export type HomeDataOf<K extends HomeWidgetKey> = Extract<HomeWidgetView, { key: K; state: "ok" }>["data"];

export type HomeSlice<K extends HomeWidgetKey> =
  | { status: "loading" }
  /** The whole call failed and there is nothing to show yet. The page says so once; the widgets stay out of the way. */
  | { status: "failed" }
  /** The server left the widget out: this person does not get it. */
  | { status: "hidden" }
  | { status: "ok"; data: HomeDataOf<K> }
  | { status: "empty" }
  | { status: "unavailable"; message: string }
  | { status: "error"; message: string; retry: () => void };

type DashboardQuery = ReturnType<typeof useHomeDashboard>;

const HomeDataContext = React.createContext<DashboardQuery | null>(null);

export function HomeDataProvider({ children }: { children: React.ReactNode }) {
  const query = useHomeDashboard();
  return <HomeDataContext.Provider value={query}>{children}</HomeDataContext.Provider>;
}

export function useHomeData(): DashboardQuery {
  const query = React.useContext(HomeDataContext);
  if (!query) throw new Error("A live Home widget needs HomeDataProvider");
  return query;
}

export function useHomeSlice<K extends HomeWidgetKey>(key: K): HomeSlice<K> {
  const query = useHomeData();
  // The last good answer stays on screen when a later refresh fails.
  if (!query.data) return query.isError ? { status: "failed" } : { status: "loading" };
  const widget = query.data.widgets.find((w) => w.key === key);
  if (!widget) return { status: "hidden" };
  switch (widget.state) {
    case "ok":
      return { status: "ok", data: widget.data as HomeDataOf<K> };
    case "empty":
      return { status: "empty" };
    case "unavailable":
      return { status: "unavailable", message: widget.message ?? "Not available yet" };
    case "error":
      return { status: "error", message: widget.message ?? "This part couldn't be loaded.", retry: () => void query.refetch() };
  }
}
