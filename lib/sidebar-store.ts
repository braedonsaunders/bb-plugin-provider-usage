/**
 * Hands the dashboard snapshot the app overlay already loads to the sidebar
 * footer, so opening the card adds no request and no timer of its own.
 */
import type { DashboardSnapshot } from "./dashboard";

export interface SidebarReading {
  data: DashboardSnapshot | null;
  error: string | null;
  refreshing: boolean;
  /** Forces a fresh read; only ever called from the card's reload button. */
  reload: () => void;
}

const EMPTY: SidebarReading = { data: null, error: null, refreshing: false, reload: () => {} };
let current = EMPTY;
const listeners = new Set<() => void>();

export function publishSidebarReading(next: SidebarReading | null): void {
  current = next ?? EMPTY;
  for (const listener of listeners) listener();
}

export function subscribeSidebarReading(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function sidebarReading(): SidebarReading {
  return current;
}
