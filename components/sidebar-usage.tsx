// The sidebar footer card. Laid out like bb's built-in provider usage card, but
// counting down like every other meter in this plugin.
import { useSyncExternalStore } from "react";
import {
  experimental_Icon as HostIcon,
  type ExperimentalSidebarFooterDisclosureProps,
} from "@get-bb/plugin-sdk/app";
import { toneFill, toneText, toneTrack } from "@/components/provider-limits";
import { formatPercent, formatResetRelative, remainingTone } from "@/lib/dashboard";
import { sidebarAccounts, type SidebarWindow } from "@/lib/sidebar";
import { sidebarReading, subscribeSidebarReading } from "@/lib/sidebar-store";
import { cn } from "@/lib/utils";

const HEADER_BUTTON =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:opacity-50";

/** bb's card shortens the common window names so the meter keeps its width. */
function shortWindowLabel(label: string): string {
  return label
    .replace(/^5-hour limit(?= · |$)/u, "5h")
    .replace(/^Weekly limit(?= · |$)/u, "7d")
    .replace(/^Daily limit(?= · |$)/u, "1d");
}

function WindowRow({ window }: { window: SidebarWindow }) {
  const tone = remainingTone(window.remainingPercent);
  const reset = window.resetsAt ? formatResetRelative(window.resetsAt) : null;
  const value = `${formatPercent(window.remainingPercent)} left`;
  return (
    <div
      className="col-span-full grid h-5 grid-cols-subgrid items-center text-2xs"
      title={`${window.label} · ${value}${reset ? ` · resets ${reset === "now" ? "now" : `in ${reset}`}` : ""}`}
    >
      <span className="max-w-20 truncate text-subtle-foreground">{shortWindowLabel(window.label)}</span>
      <span
        className={cn("h-1 min-w-0 overflow-hidden rounded-full", toneTrack(tone))}
        role="meter"
        aria-valuenow={Math.round(window.remainingPercent)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${window.label} remaining`}
      >
        <span
          className={cn("block h-full rounded-full", toneFill(tone))}
          style={{ width: `${window.remainingPercent}%` }}
        />
      </span>
      <span
        className={cn(
          "text-right tabular-nums",
          tone === "ok" ? "text-sidebar-foreground" : toneText(tone),
        )}
      >
        {formatPercent(window.remainingPercent)}
      </span>
      <span className="min-w-9 text-right tabular-nums text-subtle-foreground">
        {reset ?? "—"}
      </span>
    </div>
  );
}

export function SidebarUsage({ dismiss }: ExperimentalSidebarFooterDisclosureProps) {
  const { data, error, refreshing, reload } = useSyncExternalStore(
    subscribeSidebarReading,
    sidebarReading,
    sidebarReading,
  );
  const accounts = data ? sidebarAccounts(data) : [];

  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-sidebar-border px-1.5">
        <span className="min-w-0 flex-1 px-1.5 text-2xs font-medium text-sidebar-foreground">
          Usage
        </span>
        <button
          type="button"
          aria-label="Reload provider usage"
          disabled={refreshing}
          className={HEADER_BUTTON}
          onClick={reload}
        >
          <HostIcon name="RotateCcw" className="size-3.5" aria-hidden />
        </button>
        <button
          type="button"
          aria-label="Collapse provider usage"
          className={HEADER_BUTTON}
          onClick={dismiss}
        >
          <HostIcon name="ChevronDown" className="size-4" aria-hidden />
        </button>
      </div>
      <div className="min-h-0 overflow-y-auto p-2.5">
        {error ? (
          <p role="status" className="mb-2 text-2xs text-subtle-foreground">
            {data ? "Refresh failed: " : ""}
            {error}
          </p>
        ) : null}
        {accounts.length === 0 ? (
          error ? null : (
            <p role="status" className="text-2xs text-subtle-foreground">
              {data ? "No providers to show." : "Loading usage…"}
            </p>
          )
        ) : (
          <>
            <p className="mb-2 text-2xs font-medium text-subtle-foreground">Quota left</p>
            <div className="grid grid-cols-[max-content_minmax(0,1fr)_max-content_max-content] gap-x-3 gap-y-2.5">
              {accounts.map((account) => {
                const title = account.accountLabel
                  ? `${account.providerName} · ${account.accountLabel}`
                  : account.providerName;
                return (
                  <section
                    key={account.id}
                    aria-label={account.accountEmail ? `${title} ${account.accountEmail}` : title}
                    className="col-span-full grid grid-cols-subgrid border-t border-sidebar-border pt-2.5 first:border-t-0 first:pt-0"
                  >
                    <div className="col-span-full flex h-5 min-w-0 items-center gap-1.5">
                      <h3
                        title={title}
                        className="min-w-0 flex-1 truncate text-2xs font-medium text-sidebar-foreground"
                      >
                        {title}
                      </h3>
                      {account.planLabel ? (
                        <span className="shrink-0 rounded-sm bg-sidebar-border/60 px-1 py-0.5 text-2xs leading-none text-subtle-foreground">
                          {account.planLabel}
                        </span>
                      ) : null}
                    </div>
                    {account.accountEmail ? (
                      <p
                        title={account.accountEmail}
                        className="col-span-full truncate text-2xs text-subtle-foreground"
                      >
                        {account.accountEmail}
                      </p>
                    ) : null}
                    {account.note ? (
                      <p className="col-span-full text-2xs text-subtle-foreground">{account.note}</p>
                    ) : null}
                    {account.windows.map((window, index) => (
                      <WindowRow key={`${index}:${window.label}`} window={window} />
                    ))}
                  </section>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
