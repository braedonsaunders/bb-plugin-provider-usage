import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
registerHooks({ resolve(s, c, next) {
  try { return next(s, c); } catch (e) {
    if (s.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(s)) return next(`${s}.ts`, c);
    throw e;
  }
} });
const { assembleDashboard } = await import("../lib/dashboard.ts");
const { normalizeAccountPool } = await import("../lib/account-pool.ts");
const { normalizeProviderLimits } = await import("../lib/provider-limits.ts");
const { sidebarAccounts } = await import("../lib/sidebar.ts");
const { publishSidebarReading, sidebarReading, subscribeSidebarReading } =
  await import("../lib/sidebar-store.ts");

const window = (label, usedPercent, extra = {}) => ({ label, usedPercent, resetsAt: null, ...extra });
const cost = { cost: { usedUsdCents: 1234, limitUsdCents: 5000 } };
const rows = (limits, pool) => sidebarAccounts(assembleDashboard({
  limits: normalizeProviderLimits(limits), pool, hosts: [], catalog: [], hostId: null,
}));
const absent = { codex: { status: "not_installed" }, claudeCode: { status: "not_installed" },
  cursor: { status: "not_installed" }, muse: { status: "not_installed" } };
const account = (id, status, used, priority) => ({
  id, label: `${id}@example.com`, provider: "codex", status, priority,
  limitWindows: used === null ? [] : [{ slot: "primary", windowMinutes: 300, utilization: used / 100 }],
});
const pooled = (...accounts) =>
  normalizeAccountPool({ routing: { codex: true }, accounts });

test("shows remaining quota for each provider and skips uninstalled ones", () => {
  const result = rows({ ...absent,
    codex: { status: "ok", planLabel: "Pro", windows: [window("5-hour limit", 25), window("Weekly limit", 90)] },
    claudeCode: { status: "unauthenticated" },
  });
  assert.deepEqual(result.map((row) => row.id), ["codex", "claude-code"]);
  assert.equal(result[0].planLabel, "Pro");
  assert.equal(result[0].note, null);
  assert.deepEqual(result[0].windows.map((w) => w.remainingPercent), [75, 10]);
  assert.equal(result[1].note, "Not signed in");
  assert.deepEqual(result[1].windows, []);
});

test("lists the available pooled accounts in failover order, not only the serving one", () => {
  const result = rows({ ...absent, codex: { status: "ok", windows: [window("Weekly limit", 1)] } },
    pooled(account("second", "ready", 40, 2), account("spent", "exhausted", 100, 0), account("first", "ready", 90, 1)));
  assert.deepEqual(result.map((row) => row.accountLabel), ["first@example.com", "second@example.com"]);
  assert.deepEqual(result.map((row) => row.windows[0].remainingPercent), [10, 60]);
  assert.deepEqual(result.map((row) => row.note), [null, null]);
});

test("leaves out providers that are unavailable or have no quota window", () => {
  const result = rows({ ...absent,
    codex: { status: "ok", windows: [] },
    claudeCode: { status: "error" },
    cursor: { status: "ok", windows: [window("Plan usage", 30)] } });
  assert.deepEqual(result.map((row) => row.id), ["cursor"]);
});

test("tells accounts with the same label apart by email, without repeating it", () => {
  const result = rows(absent, pooled(
    { ...account("a", "ready", 10, 1), label: "Work", email: "a@example.com" },
    { ...account("b", "ready", 10, 2), label: "Work", email: "b@example.com" },
    { ...account("c", "ready", 10, 3), email: "c@example.com" }));
  assert.deepEqual(result.map((row) => row.accountEmail), ["a@example.com", "b@example.com", null]);
});

test("keeps an account that says what to do, and leaves out one with nothing to show", () => {
  const result = rows(absent, pooled(
    { ...account("broken", "error", 10, 1), error: "Sign in again." },
    account("unknown", "ready", null, 2)));
  assert.deepEqual(result.map((row) => row.note), ["Sign in again."]);
});

test("never carries caps or spend", () => {
  const result = rows({ ...absent, cursor: { status: "ok", windows: [
    window("Plan usage", 30), window("Pay as you go", 25, cost)] } });
  assert.deepEqual(result[0].windows, [{ label: "Plan usage", remainingPercent: 70, resetsAt: null }]);
  assert.doesNotMatch(JSON.stringify(result), /cost|usd|1234|5000/i);
});

test("a provider with only a cost-backed window keeps its percentage without dollars", () => {
  const result = rows({ ...absent, cursor: { status: "ok", windows: [window("Monthly", 20, cost)] } });
  assert.deepEqual(result[0].windows, [{ label: "Monthly", remainingPercent: 80, resetsAt: null }]);
});

test("the card receives published readings and errors, and resets when the feed unmounts", () => {
  let changes = 0;
  const unsubscribe = subscribeSidebarReading(() => { changes += 1; });
  publishSidebarReading({ data: null, error: "Could not load usage.", refreshing: false, reload() {} });
  assert.equal(sidebarReading().error, "Could not load usage.");
  publishSidebarReading(null);
  assert.equal(sidebarReading().error, null);
  unsubscribe();
  publishSidebarReading(null);
  assert.equal(changes, 2);
});
