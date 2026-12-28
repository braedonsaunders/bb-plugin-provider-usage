/**
 * What the sidebar footer card shows, derived from the same snapshot the rest
 * of the plugin loads. Quota only: dollar amounts, credit balances and spend
 * controls stay on the dashboard.
 */
import {
  providerAvailabilityLabel,
  type DashboardSnapshot,
  type ProviderUsage,
  type UsageWindow,
} from "./dashboard";

export interface SidebarWindow {
  label: string;
  remainingPercent: number;
  resetsAt: string | null;
}

export interface SidebarAccount {
  id: string;
  providerName: string;
  /** Null for a provider signed in directly, without the Account Pooler. */
  accountLabel: string | null;
  /** Tells accounts with the same label apart; null when the label is the email. */
  accountEmail: string | null;
  planLabel: string | null;
  /** What the account needs, such as signing in again. */
  note: string | null;
  windows: SidebarWindow[];
}

/**
 * Cost-backed windows are spending budgets, so they give way to subscription
 * windows. A provider with nothing else keeps its percentage, matching the
 * headline `heroWindow` picks everywhere else.
 */
function quotaWindows(windows: UsageWindow[]): SidebarWindow[] {
  const subscription = windows.filter((window) => !window.cost);
  return (subscription.length ? subscription : windows).map(
    ({ label, remainingPercent, resetsAt }) => ({ label, remainingPercent, resetsAt }),
  );
}

/**
 * Accounts that are unavailable or have no quota to show are left out, unless
 * they carry a message that says what to do. The dashboard lists them all.
 */
function providerAccounts(provider: ProviderUsage): SidebarAccount[] {
  const providerName = provider.displayName;
  if (provider.pooled) {
    // `provider.windows` is one representative account; list every one.
    return provider.accounts.flatMap((account) => {
      const windows = quotaWindows(account.windows);
      if (!account.message && (account.unavailable || !windows.length)) return [];
      return [{
        id: `${provider.id}:${account.id}`,
        providerName,
        accountLabel: account.label,
        accountEmail: account.email === account.label ? null : account.email,
        planLabel: null,
        note: account.message,
        windows,
      }];
    });
  }
  if (provider.status === "not_installed") return [];
  const windows = quotaWindows(provider.windows);
  if (!windows.length && (provider.status === "ok" || provider.status === "error")) return [];
  return [{
    id: provider.id,
    providerName,
    accountLabel: null,
    accountEmail: null,
    planLabel: provider.planLabel,
    note: windows.length ? null : providerAvailabilityLabel(provider),
    windows,
  }];
}

export function sidebarAccounts(snapshot: DashboardSnapshot): SidebarAccount[] {
  return snapshot.providers.flatMap(providerAccounts);
}
