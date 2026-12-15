import { existsSync } from "node:fs";
import { abortableDelay } from "./lib/abort-delay";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  PROVIDER_KEYS,
  assembleDashboard,
  formatDashboardText,
  type DashboardSnapshot,
  type UsageHost,
} from "./lib/dashboard";
import {
  scanTokenFiles,
  seedDailyFromCache,
  type FileCacheEntry,
  type FileScanResult,
} from "./lib/token-scan";
import {
  mergeDaily,
  scanBbThreadUsage,
  readAllUsageEvents,
  type BbUsageEvent,
  type BbUsageTotal,
} from "./lib/bb-usage-scan";
import {
  TOKEN_WINDOWS,
  createTokenRangeStore,
  dayKey,
  formatTokenText,
  type TokenBucket,
  type TokenSnapshot,
  type TokenWindowDays,
} from "./lib/tokens";
import {
  createThroughputRecorder,
  formatThroughputText,
  type ThroughputSnapshot,
} from "./lib/throughput";
import {
  createThroughputScanner,
  type ThroughputScanThread,
} from "./lib/throughput-scan";
import { createLocalThroughputScanner } from "./lib/local-throughput-scan";
import { createOpencodeLiveThroughputSource } from "./lib/opencode-scan";
import { createCursorLiveThroughputSource } from "./lib/cursor-scan";
import { readAccountPool } from "./lib/account-pool";
import { readClaudeUsageSupplement } from "./lib/claude-usage";
import { readCodexUsageSupplement } from "./lib/codex-usage";
import { readAntigravityUsage } from "./lib/antigravity-usage";
import { createLimitsStore, type LimitsSnapshot } from "./lib/limit-store";

const usageWindowSchema = z.object({
  label: z.string(),
  usedPercent: z.number(),
  remainingPercent: z.number(),
  resetsAt: z.string().nullable(),
  cost: z
    .object({
      usedUsdCents: z.number(),
      limitUsdCents: z.number(),
      remainingUsdCents: z.number(),
    })
    .nullable(),
});

const providerUsageSchema = z.object({
  key: z.enum(PROVIDER_KEYS),
  id: z.string(),
  displayName: z.string(),
  logoUrl: z.string().nullable(),
  status: z.enum([
    "ok",
    "not_installed",
    "unauthenticated",
    "expired",
    "error",
  ]),
  accountEmail: z.string().nullable(),
  planLabel: z.string().nullable(),
  message: z.string().nullable(),
  windows: z.array(usageWindowSchema),
  credits: z
    .object({
      hasCredits: z.boolean(),
      unlimited: z.boolean(),
      balance: z.string().nullable(),
    })
    .nullable(),
  spendControl: z
    .object({
      used: z.string(),
      limit: z.string(),
      remainingPercent: z.number(),
      resetsAt: z.string().nullable(),
      reached: z.boolean().nullable(),
    })
    .nullable(),
  resetCredits: z
    .object({
      availableCount: z.number().int(),
      nextExpiresAt: z.string().nullable(),
      title: z.string().nullable(),
      description: z.string().nullable(),
    })
    .nullable(),
  pooled: z.boolean(),
  accounts: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      email: z.string().nullable(),
      priority: z.number(),
      status: z.string(),
      unavailable: z.boolean(),
      local: z.boolean(),
      windows: z.array(usageWindowSchema),
      message: z.string().nullable(),
    }),
  ),
  localUsage: z.object({
    status: z.enum(["ok", "not_installed", "unauthenticated", "expired", "error"]),
    accountEmail: z.string().nullable(),
    planLabel: z.string().nullable(),
    message: z.string().nullable(),
    windows: z.array(usageWindowSchema),
    credits: z.object({ hasCredits: z.boolean(), unlimited: z.boolean(), balance: z.string().nullable() }).nullable(),
    spendControl: z.object({ used: z.string(), limit: z.string(), remainingPercent: z.number(), resetsAt: z.string().nullable(), reached: z.boolean().nullable() }).nullable(),
    resetCredits: z.object({ availableCount: z.number().int(), nextExpiresAt: z.string().nullable(), title: z.string().nullable(), description: z.string().nullable() }).nullable(),
  }).nullable().optional(),
});

const dashboardSchema = z.object({
  fetchedAt: z.string(),
  hostId: z.string().nullable(),
  hosts: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      status: z.enum(["connected", "disconnected"]),
    }),
  ),
  providers: z.array(providerUsageSchema),
  totals: z.object({
    trackedProviders: z.number().int(),
    okProviders: z.number().int(),
    windowCount: z.number().int(),
    averageUsedPercent: z.number().nullable(),
    averageRemainingPercent: z.number().nullable(),
    cumulativeRemainingPercent: z.number().nullable(),
    tightest: z
      .object({
        providerId: z.string(),
        providerName: z.string(),
        windowLabel: z.string(),
        usedPercent: z.number(),
        remainingPercent: z.number(),
      })
      .nullable(),
    nextResetAt: z.string().nullable(),
    spend: z
      .object({
        usedUsdCents: z.number(),
        limitUsdCents: z.number(),
        remainingUsdCents: z.number(),
      })
      .nullable(),
  }),
});

const tokenBucketSchema = z.object({
  tokens: z.number(),
  input: z.number(),
  output: z.number(),
  cached: z.number(),
  reasoning: z.number(),
  turns: z.number(),
});

const tokenSnapshotSchema = z.object({
  days: z.union([z.literal(7), z.literal(30), z.literal(90)]),
  scannedAt: z.string(),
  fileCount: z.number().int(),
  changedFiles: z.number().int(),
  retainedFiles: z.number().int(),
  sources: z.array(z.string()),
  totals: tokenBucketSchema,
  providers: z.array(
    tokenBucketSchema.extend({
      id: z.string(),
      displayName: z.string(),
      percent: z.number(),
    }),
  ),
  series: z.array(
    z.object({
      day: z.string(),
      label: z.string(),
      total: z.number(),
      byProvider: z.record(z.string(), z.number()),
    }),
  ),
});

const throughputSnapshotSchema = z.object({
  sampledAt: z.string(),
  nowMs: z.number(),
  windowMs: z.number(),
  binMs: z.number(),
  rateWindowMs: z.number(),
  tokensPerMinute: z.number(),
  peakTokensPerMinute: z.number(),
  peakAtMs: z.number().nullable(),
  windowTotals: tokenBucketSchema,
  activeThreads: z.number().int(),
  trackedThreads: z.number().int(),
  live: z.boolean(),
  providers: z.array(
    z.object({
      id: z.string(),
      displayName: z.string(),
      tokens: z.number(),
      tokensPerMinute: z.number(),
      sharePercent: z.number(),
      lastAtMs: z.number().nullable(),
    }),
  ),
  series: z.array(
    z.object({
      atMs: z.number(),
      total: z.number(),
      byProvider: z.record(z.string(), z.number()),
    }),
  ),
  threads: z.array(
    z.object({
      threadId: z.string(),
      title: z.string(),
      providerId: z.string(),
      providerName: z.string(),
      status: z.string(),
      tokens: z.number(),
      tokensPerMinute: z.number(),
      lastAtMs: z.number(),
    }),
  ),
});

export const rpcContract = defineRpcContract({
  getDashboard: {
    input: z
      .object({
        hostId: z.string().nullable(),
        force: z.boolean().optional(),
      })
      .strict(),
    output: dashboardSchema,
  },
  getTokens: {
    input: z
      .object({
        days: z.union([z.literal(7), z.literal(30), z.literal(90)]),
        force: z.boolean().optional(),
      })
      .strict(),
    output: tokenSnapshotSchema,
  },
  getThroughput: {
    input: z.null(),
    output: throughputSnapshotSchema,
  },
});

function createLimitStore(bb: BbPluginApi) {
  const db = bb.storage.database();
  const read = db.prepare("SELECT value FROM limits_cache WHERE key = ?");
  const write = db.prepare(
    `INSERT INTO limits_cache (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  );
  return createLimitsStore({
    read: (key) => {
      const row = read.get(key) as { value?: string } | undefined;
      try { return row?.value ? JSON.parse(row.value) : null; }
      catch { return null; }
    },
    write: (key, value) => { write.run(key, JSON.stringify(value)); },
    fetchLimits: async (hostId) => {
      const [raw, catalog] = await Promise.all([
        bb.sdk.system.usageLimits(hostId ? { hostId } : {}),
        bb.sdk.providers.list(hostId ? { hostId } : {}),
      ]);
      if (!catalog.some((provider) => provider.id === "acp-antigravity")) return raw;
      return { ...raw, "acp-antigravity": hostId === null
        ? await readAntigravityUsage()
        : raw["acp-antigravity"] ?? { status: "error", message: "Antigravity quota collection is available on the primary machine only." } };
    },
    fetchClaude: readClaudeUsageSupplement,
    onRateLimit: () => bb.log.warn("usage limits: a provider was rate-limited; serving last good windows"),
  });
}

async function loadDashboard(
  bb: BbPluginApi,
  hostId: string | null,
  limitsStore: {
    get: (hostId: string | null, force?: boolean) => Promise<LimitsSnapshot>;
  },
  force = false,
): Promise<DashboardSnapshot> {
  const hosts = (await bb.sdk.hosts.list()).map(
    (host): UsageHost => ({
      id: host.id,
      name: host.name,
      status: host.status,
    }),
  );
  if (hostId && !hosts.some((host) => host.id === hostId)) {
    throw new Error(`Unknown machine: ${hostId}`);
  }
  const info = await bb.sdk.system.config();
  const resolvedHostId = hostId === info.primaryHostId ? null : hostId;
  const [snapshot, catalog] = await Promise.all([
    limitsStore.get(resolvedHostId, force),
    bb.sdk.providers.list(resolvedHostId ? { hostId: resolvedHostId } : {}),
  ]);
  const slices = snapshot.limits;

  // Both reads describe processes on the machine bb runs on, so neither is
  // meaningful once the user is inspecting a remote host's meters.
  const [codexSupplement, pool] = await Promise.all([
    resolvedHostId === null && slices.codex.status === "ok"
      ? readCodexUsageSupplement()
      : Promise.resolve(null),
    resolvedHostId === null ? readAccountPool() : Promise.resolve({}),
  ]);
  const claudeSupplement =
    resolvedHostId === null && slices.claudeCode.status === "ok"
      ? snapshot.claudeSupplement
      : null;
  const supplements = {
    ...(codexSupplement ? { codex: codexSupplement } : {}),
    ...(claudeSupplement ? { claudeCode: claudeSupplement } : {}),
  };

  return assembleDashboard({
    limits: slices,
    supplements: Object.keys(supplements).length > 0 ? supplements : undefined,
    pool,
    hosts,
    catalog,
    hostId: resolvedHostId,
  });
}

function isTokenWindow(value: number): value is TokenWindowDays {
  return (TOKEN_WINDOWS as readonly number[]).includes(value);
}

function parseCliArgs(argv: string[]): {
  json: boolean;
  hostId: string | null;
  help: boolean;
  tokens: boolean;
  live: boolean;
  days: TokenWindowDays;
  force: boolean;
} {
  let json = false;
  let help = false;
  let tokens = false;
  let live = false;
  let force = false;
  let days: TokenWindowDays = 30;
  let hostId: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--json") json = true;
    else if (arg === "-h" || arg === "--help") help = true;
    else if (arg === "--force") force = true;
    else if (arg === "tokens") tokens = true;
    else if (arg === "live") live = true;
    else if (arg === "--days") {
      const next = Number(argv[i + 1]);
      if (isTokenWindow(next)) days = next;
      i += 1;
    } else if (arg === "--machine" || arg === "--host") {
      hostId = argv[i + 1] ?? null;
      i += 1;
    }
  }
  return { json, hostId, help, tokens, live, days, force };
}

type TokenCacheRow = {
  path: string;
  mtime_ms: number;
  size: number;
  daily_json: string;
};

type PersistedTokenFile = {
  version: 2;
  provider?: string;
  daily: Record<string, TokenBucket>;
  keyedEvents?: FileScanResult["keyedEvents"];
  blobCount?: number;
  maxRowid?: number;
};

function isPersistedTokenFile(value: unknown): value is PersistedTokenFile {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return row.version === 2 && !!row.daily && typeof row.daily === "object";
}

function createTokenStore(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [
    `CREATE TABLE IF NOT EXISTS token_file_cache (
      path TEXT PRIMARY KEY,
      mtime_ms INTEGER NOT NULL,
      size INTEGER NOT NULL,
      daily_json TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS token_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`,
    `DELETE FROM token_file_cache`,
    // Token accounting v2: Total now follows each provider's canonical total
    // (cache included, reasoning not double-counted). Reparse persisted files.
    `DELETE FROM token_file_cache`,
    // Identity-aware transcript parsing stores Claude message ids so the same
    // response is deduplicated across fragments and copied subagent files.
    `DELETE FROM token_file_cache`,
    `CREATE TABLE IF NOT EXISTS limits_cache (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`,
  ]);

  const loadCache = new Map<string, FileCacheEntry>();
  for (const row of db
    .prepare(
      "SELECT path, mtime_ms, size, daily_json FROM token_file_cache",
    )
    .all() as TokenCacheRow[]) {
    try {
      const parsed = JSON.parse(row.daily_json) as
        | PersistedTokenFile
        | Record<string, TokenBucket>;
      const persisted: PersistedTokenFile = isPersistedTokenFile(parsed)
        ? parsed
        : { version: 2, daily: parsed as Record<string, TokenBucket> };
      loadCache.set(row.path, {
        mtimeMs: row.mtime_ms,
        size: row.size,
        ...(persisted.provider ? { provider: persisted.provider } : {}),
        daily: persisted.daily,
        ...(persisted.keyedEvents
          ? { keyedEvents: persisted.keyedEvents }
          : {}),
        ...(persisted.blobCount != null
          ? { blobCount: persisted.blobCount, maxRowid: persisted.maxRowid }
          : {}),
      });
    } catch {
      continue;
    }
  }

  const upsert = db.prepare(
    `INSERT INTO token_file_cache (path, mtime_ms, size, daily_json)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET
       mtime_ms = excluded.mtime_ms,
       size = excluded.size,
       daily_json = excluded.daily_json`,
  );
  const writeMeta = db.prepare(
    `INSERT INTO token_meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  );
  const readMeta = db.prepare("SELECT value FROM token_meta WHERE key = ?");

  let inflight: Promise<TokenSnapshot> | null = null;
  let lastSnapshot: TokenSnapshot | null = null;
  const ranges = createTokenRangeStore();
  let lastBbUsage: Awaited<ReturnType<typeof scanBbThreadUsage>> = { daily: {}, providers: [], threadsScanned: 0 };

  const publish = () => {
    bb.realtime.publish("tokens", { at: Date.now() });
  };

  const persistFiles = (files: FileScanResult[]) => {
    const tx = db.transaction((rows: FileScanResult[]) => {
      for (const file of rows) {
        upsert.run(
          file.path,
          file.mtimeMs,
          file.size,
          JSON.stringify({
            version: 2,
            ...(file.provider ? { provider: file.provider } : {}),
            daily: file.daily,
            ...(file.keyedEvents ? { keyedEvents: file.keyedEvents } : {}),
            ...(file.blobCount != null
              ? { blobCount: file.blobCount, maxRowid: file.maxRowid }
              : {}),
          } satisfies PersistedTokenFile),
        );
        loadCache.set(file.path, {
          mtimeMs: file.mtimeMs,
          size: file.size,
          ...(file.provider ? { provider: file.provider } : {}),
          daily: file.daily,
          ...(file.keyedEvents ? { keyedEvents: file.keyedEvents } : {}),
          ...(file.blobCount != null
            ? { blobCount: file.blobCount, maxRowid: file.maxRowid }
            : {}),
        });
      }
    });
    tx(files);
  };

  const snapshotFrom = (
    days: TokenWindowDays,
    scanned: {
      files: FileScanResult[];
      changedFiles: number;
      retainedFiles?: number;
      sources: string[];
      daily: Record<string, Record<string, TokenBucket>>;
    },
  ) => {
    ranges.update({
      fileCount: scanned.files.length,
      changedFiles: scanned.changedFiles,
      retainedFiles: scanned.retainedFiles,
      sources: scanned.sources,
      daily: scanned.daily,
    });
    const snapshot = ranges.get(days)!;
    lastSnapshot = snapshot;
    writeMeta.run("last-scan", snapshot.scannedAt);
    return snapshot;
  };

  const deleteRow = db.prepare("DELETE FROM token_file_cache WHERE path = ?");

  /**
   * Retained rows are only worth keeping while their days are still inside the
   * reporting window. Once a deleted file's newest day ages out, drop it so the
   * ledger does not grow without bound.
   */
  const pruneLedger = (nowMs: number) => {
    const cutoffDay = dayKey(nowMs - 90 * 24 * 60 * 60 * 1000);
    const dead: string[] = [];
    for (const [path, entry] of loadCache) {
      if (existsSync(path)) continue;
      let newest = "";
      for (const day of Object.keys(entry.daily ?? {})) {
        if (day > newest) newest = day;
      }
      for (const event of Object.values(entry.keyedEvents ?? {})) {
        const day = dayKey(event.atMs);
        if (day > newest) newest = day;
      }
      if (newest >= cutoffDay) continue;
      dead.push(path);
    }
    if (dead.length === 0) return;
    const tx = db.transaction((paths: string[]) => {
      for (const path of paths) {
        deleteRow.run(path);
        loadCache.delete(path);
      }
    });
    tx(dead);
    bb.log.info(`token ledger pruned ${dead.length} aged-out deleted files`);
  };

  const paintCachedStores = (
    scanned: {
      sources: string[];
      daily: Record<string, Record<string, TokenBucket>>;
    },
  ) => {
    seedDailyFromCache(scanned.daily, scanned.sources, loadCache, "cursor");
    seedDailyFromCache(scanned.daily, scanned.sources, loadCache, "opencode");
  };

  /**
   * Every provider bb can drive, without a scanner per vendor: bb's own
   * `thread/tokenUsage/updated` is part of the provider-bridge contract, so an
   * agent the plugin has never heard of still lands in the chart as soon as it
   * reports usage. Providers with a dedicated transcript scanner are skipped
   * inside scanBbThreadUsage so they are not counted twice.
   */
  const scanBbThreads = async (nowMs: number, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const info = await bb.sdk.system.config();
    return scanBbThreadUsage({
      nowMs,
      signal,
      localHostId: info.primaryHostId,
      onError: (error) =>
        bb.log.warn(
          `bb thread usage scan: ${error instanceof Error ? error.message : String(error)}`,
        ),
      listThreads: async () => {
        const rows = await bb.sdk.threads.list({ includeHidden: true, signal });
        return rows.map((row) => ({
          id: row.id,
          providerId: row.providerId,
          updatedAt: row.updatedAt,
          hostId: row.environmentHostId,
        }));
      },
      listEvents: async (threadId) => {
        const rows = await readAllUsageEvents((page) => bb.sdk.threads.events.list({
          threadId,
          types: ["thread/tokenUsage/updated"],
          order: page.order,
          limit: String(page.limit),
          signal,
          ...(page.afterSeq === undefined ? {} : { afterSeq: String(page.afterSeq) }),
        }), signal);
        const events: BbUsageEvent[] = [];
        for (const row of rows) {
          if (row.type !== "thread/tokenUsage/updated") continue;
          const total = row.data.tokenUsage?.total as BbUsageTotal | undefined;
          if (!total) continue;
          events.push({ seq: row.seq, createdAt: row.createdAt, total });
        }
        return events;
      },
    });
  };

  const sync = async (days: TokenWindowDays, force = false, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (inflight) {
      await inflight;
      return ranges.get(days)!;
    }
    inflight = (async () => {
      const nowMs = Date.now();
      const cached = force ? new Map() : loadCache;
      const phase1Started = Date.now();
      // jsonl (Codex/Claude) is the cheap first paint. Seed cursor/opencode
      // from the last persisted totals so those series never vanish while
      // the heavier stores refresh.
      const jsonl = await scanTokenFiles({
        cached,
        retained: loadCache,
        signal,
        includeCursor: false,
        includeOpencode: false,
      });
      signal?.throwIfAborted();
      persistFiles(jsonl.files);
      paintCachedStores(jsonl);
      mergeDaily(jsonl.daily, lastBbUsage.daily);
      jsonl.sources.push(...lastBbUsage.providers);
      snapshotFrom(days, jsonl);
      publish();
      bb.log.info(
        `token scan phase1 ${Date.now() - phase1Started}ms sources=[${jsonl.sources.join(", ")}]`,
      );

      const phase2Started = Date.now();
      const full = await scanTokenFiles({
        cached: force ? new Map() : loadCache,
        retained: loadCache,
        signal,
        includeCursor: true,
        includeOpencode: true,
      });
      signal?.throwIfAborted();
      persistFiles(full.files);
      const bbUsage = await scanBbThreads(nowMs, signal);
      signal?.throwIfAborted();
      lastBbUsage = bbUsage;
      mergeDaily(full.daily, bbUsage.daily);
      full.sources.push(...bbUsage.providers);
      bb.log.info(
        `token scan phase2 ${Date.now() - phase2Started}ms ` +
          `changed=${full.changedFiles} ` +
          `retained=${full.retainedFiles} ` +
          `bbThreads=${bbUsage.threadsScanned} ` +
          `providers [${bbUsage.providers.join(", ") || "none"}]`,
      );
      pruneLedger(nowMs);
      const snapshot = snapshotFrom(days, full);
      publish();
      return snapshot;
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  };

  const get = async (days: TokenWindowDays, force = false) => {
    if (force) return sync(days, true);
    if (lastSnapshot) {
      if (!inflight) {
        const lastScan = (
          readMeta.get("last-scan") as { value?: string } | undefined
        )?.value;
        const stale =
          !lastScan || Date.now() - Date.parse(lastScan) >= 120_000;
        if (stale) void sync(days).catch((error) => bb.log.warn(`token scan failed: ${String(error)}`));
      }
      return ranges.get(days)!;
    }
    const jsonl = await scanTokenFiles({
      cached: loadCache,
      retained: loadCache,
      includeCursor: false,
      includeOpencode: false,
    });
    persistFiles(jsonl.files);
    paintCachedStores(jsonl);
    const snapshot = snapshotFrom(days, jsonl);
    void sync(days).catch((error) => bb.log.warn(`token scan failed: ${String(error)}`));
    return snapshot;
  };

  return { get, sync };
}

/** Poll cadence while at least one thread is working, and while none are. */
const THROUGHPUT_BUSY_MS = 2_000;
const THROUGHPUT_QUIET_MS = 10_000;
const THROUGHPUT_THREAD_REFRESH_MS = 15_000;

function createThroughputStore(bb: BbPluginApi) {
  const recorder = createThroughputRecorder();
  let tracked = 0;
  let working = 0;
  let sharedThreads: Promise<ThroughputScanThread[]> | null = null;
  let refreshInflight: Promise<ThroughputSnapshot> | null = null;
  let cachedThreads: ThroughputScanThread[] | null = null;
  let refreshThreadsAt = 0;
  let threadListRevision = 0;
  let scanSignal: AbortSignal | undefined;

  const readThreads = async (): Promise<ThroughputScanThread[]> => {
    scanSignal?.throwIfAborted();
    if (cachedThreads && Date.now() < refreshThreadsAt) return cachedThreads;
    const revision = threadListRevision;
    const rows = await bb.sdk.threads.list({
      archived: false,
      includeHidden: true,
      signal: scanSignal,
    });
    cachedThreads = rows
      .filter((row) => !row.archivedAt && !row.deletedAt)
      .map(
        (row): ThroughputScanThread => ({
          id: row.id,
          providerId: row.providerId,
          title: row.title ?? row.titleFallback ?? null,
          status: row.status,
          updatedAt: row.updatedAt,
          createdAt: row.createdAt,
          archivedAt: row.archivedAt ?? null,
          deletedAt: row.deletedAt ?? null,
        }),
      );
    if (revision === threadListRevision) {
      refreshThreadsAt = Date.now() + THROUGHPUT_THREAD_REFRESH_MS;
    }
    return cachedThreads;
  };
  const listThreads = () => sharedThreads ?? readThreads();

  const scanner = createThroughputScanner(recorder, {
    onError: (error) =>
      bb.log.warn(
        `throughput scan: ${error instanceof Error ? error.message : String(error)}`,
      ),
    listThreads,
    listEvents: async ({ threadId, afterSeq, beforeSeq, order, limit }) => {
      scanSignal?.throwIfAborted();
      const rows = await bb.sdk.threads.events.list({
        threadId,
        types: ["thread/tokenUsage/updated"],
        order,
        limit: String(limit),
        signal: scanSignal,
        ...(afterSeq === undefined ? {} : { afterSeq: String(afterSeq) }),
        ...(beforeSeq === undefined ? {} : { beforeSeq: String(beforeSeq) }),
      });
      const events: BbUsageEvent[] = [];
      for (const row of rows) {
        if (row.type !== "thread/tokenUsage/updated") continue;
        const usage = row.data.tokenUsage;
        const total = usage?.total as BbUsageTotal | undefined;
        if (!total) continue;
        const last = usage?.last as BbUsageTotal | undefined;
        events.push({
          seq: row.seq,
          createdAt: row.createdAt,
          total,
          ...(last ? { last } : {}),
        });
      }
      return events;
    },
  });

  const localScanner = createLocalThroughputScanner(recorder, {
    listThreads,
    sources: [
      createOpencodeLiveThroughputSource(),
      createCursorLiveThroughputSource(),
    ],
    onError: (error) =>
      bb.log.warn(
        `local throughput scan: ${error instanceof Error ? error.message : String(error)}`,
      ),
    listThreadSessionInfo: async (threadId) => {
      scanSignal?.throwIfAborted();
      const [identityRows, usageRows] = await Promise.all([
        bb.sdk.threads.events.list({
          threadId,
          types: ["thread/identity"],
          order: "desc",
          limit: "100",
          signal: scanSignal,
        }),
        bb.sdk.threads.events.list({
          threadId,
          types: ["thread/tokenUsage/updated"],
          order: "desc",
          limit: "1",
          signal: scanSignal,
        }),
      ]);
      const sessionIds = new Set<string>();
      for (const row of identityRows) {
        if (row.type === "thread/identity" && row.data.providerThreadId) {
          sessionIds.add(row.data.providerThreadId);
        }
      }
      return {
        sessionIds: [...sessionIds],
        hasNativeUsage: usageRows.some(
          (row) => row.type === "thread/tokenUsage/updated",
        ),
      };
    },
  });

  const snapshot = (nowMs = Date.now()): ThroughputSnapshot =>
    recorder.snapshot(nowMs, tracked);

  const refresh = async (signal?: AbortSignal): Promise<ThroughputSnapshot> => {
    if (refreshInflight) return refreshInflight;
    const run = (async () => {
      scanSignal = signal;
      const nowMs = Date.now();
      sharedThreads = readThreads();
      try {
        const result = await scanner.refresh(nowMs, signal);
        await localScanner.refresh(nowMs, signal);
        tracked = result.tracked;
        working = result.working;
        return snapshot(nowMs);
      } finally {
        sharedThreads = null;
        scanSignal = undefined;
      }
    })();
    refreshInflight = run;
    try {
      return await run;
    } finally {
      if (refreshInflight === run) refreshInflight = null;
    }
  };

  return {
    snapshot,
    refresh,
    invalidateThreads: () => {
      threadListRevision++;
      refreshThreadsAt = 0;
    },
    markDirty: (threadId: string) => {
      scanner.markDirty(threadId);
      localScanner.markDirty(threadId);
    },
    /** Poll fast while work is in flight, slowly when the machine is quiet. */
    intervalMs: () => (working > 0 ? THROUGHPUT_BUSY_MS : THROUGHPUT_QUIET_MS),
  };
}

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("loaded");
  const tokens = createTokenStore(bb);
  const limits = createLimitStore(bb);
  const throughput = createThroughputStore(bb);

  bb.rpc.register(rpcContract, {
    async getDashboard({ hostId, force }) {
      return loadDashboard(bb, hostId, limits, force === true);
    },
    async getTokens({ days, force }) {
      return tokens.get(days, force === true);
    },
    async getThroughput() {
      return throughput.snapshot();
    },
  });

  bb.background.service("token-scan", {
    async start(signal) {
      try {
        await tokens.sync(30, false, signal);
        if (signal.aborted) return;
        bb.realtime.publish("tokens", { at: Date.now() });
      } catch (error) {
        if (signal.aborted) return;
        bb.log.warn(
          `initial token scan failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      while (!signal.aborted) {
        await abortableDelay(signal, 15 * 60_000);
        if (signal.aborted) break;
        try {
          await tokens.sync(30, false, signal);
          if (signal.aborted) break;
          bb.realtime.publish("tokens", { at: Date.now() });
        } catch (error) {
          if (signal.aborted) break;
          bb.log.warn(
            `token scan failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    },
  });

  bb.background.service("throughput-scan", {
    async start(signal) {
      // A thread row changes the moment its turn moves, which is the earliest
      // signal available that new usage events may exist — well before the
      // next poll would have come round.
      let unsubscribe: (() => void) | null = null;
      try {
        unsubscribe = bb.sdk.subscribe({
          event: "thread:changed",
          callback: (event) => {
            if (!event.id || event.changes.some((change) =>
              change === "thread-created" ||
              change === "thread-deleted" ||
              change === "archived-changed"
            )) {
              throughput.invalidateThreads();
            }
            if (event.id && (
              !event.metadata?.eventTypes ||
              event.metadata.eventTypes.includes("thread/tokenUsage/updated") ||
              event.metadata.eventTypes.includes("thread/identity")
            )) throughput.markDirty(event.id);
          },
        });
      } catch (error) {
        bb.log.warn(
          `throughput thread subscription unavailable: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      signal.addEventListener("abort", () => unsubscribe?.(), { once: true });

      let previous = "";
      while (!signal.aborted) {
        try {
          const snapshot = await throughput.refresh(signal);
          // Publish only on change: an idle machine should not wake every
          // connected client every two seconds.
          const signature = `${snapshot.windowTotals.tokens}:${snapshot.windowTotals.turns}:${snapshot.activeThreads}`;
          if (signature !== previous) {
            previous = signature;
            bb.realtime.publish("throughput", { at: snapshot.nowMs });
          }
        } catch (error) {
          if (signal.aborted) break;
          bb.log.warn(
            `throughput refresh failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        if (signal.aborted) break;
        await abortableDelay(signal, throughput.intervalMs());
      }
      unsubscribe?.();
    },
  });

  bb.cli.register({
    name: "usage",
    summary: "Show provider subscription usage, remaining limits, and token totals",
    commands: [
      {
        name: "show",
        summary: "Print remaining usage, plans, and reset windows",
        usage: "bb usage [show] [--machine <id-or-name>] [--json]",
      },
      {
        name: "tokens",
        summary: "Print global token usage across providers",
        usage: "bb usage tokens [--days 7|30|90] [--force] [--json]",
      },
      {
        name: "live",
        summary: "Print live token throughput across running threads",
        usage: "bb usage live [--json]",
      },
    ],
    async run(argv) {
      const { json, hostId, help, tokens: tokensOnly, live, days, force } =
        parseCliArgs(argv);
      if (help) {
        return {
          exitCode: 0,
          stdout:
            "Usage: bb usage [show|tokens|live] [--days 7|30|90] [--machine <id-or-name>] [--force] [--json]\n",
        };
      }

      if (live) {
        const snapshot = await throughput.refresh();
        if (json) {
          return { exitCode: 0, stdout: `${JSON.stringify(snapshot, null, 2)}\n` };
        }
        return { exitCode: 0, stdout: formatThroughputText(snapshot) };
      }

      if (tokensOnly) {
        const snapshot = await tokens.get(days, force);
        if (json) {
          return { exitCode: 0, stdout: `${JSON.stringify(snapshot, null, 2)}\n` };
        }
        return { exitCode: 0, stdout: formatTokenText(snapshot) };
      }

      let resolvedHostId = hostId;
      if (hostId) {
        const hosts = await bb.sdk.hosts.list();
        const match = hosts.find(
          (host) => host.id === hostId || host.name === hostId,
        );
        if (!match) {
          return {
            exitCode: 1,
            stderr: `Unknown machine: ${hostId}\n`,
          };
        }
        resolvedHostId = match.id;
      }

      const snapshot = await loadDashboard(bb, resolvedHostId, limits, force);
      const tokenSnapshot = await tokens.get(days, force);
      if (json) {
        return {
          exitCode: 0,
          stdout: `${JSON.stringify({ ...snapshot, tokens: tokenSnapshot }, null, 2)}\n`,
        };
      }
      return {
        exitCode: 0,
        stdout: `${formatDashboardText(snapshot)}\n${formatTokenText(tokenSnapshot)}`,
      };
    },
  });

  bb.onDispose(() => {
    bb.log.info("disposed");
  });
}
