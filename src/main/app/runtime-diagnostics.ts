import * as path from 'node:path';
import { app, BrowserWindow, powerMonitor } from 'electron';
import { getObservationIngestor } from '../observation';
import { getSessionContinuityManagerIfInitialized } from '../session/session-continuity';
import { getHibernationManager } from '../process/hibernation-manager';
import { getPoolManager } from '../process/pool-manager';
import { getLogger } from '../logging/logger';
import { readPriorWatchdogReport } from '../runtime/main-process-watchdog';
import { getSystemLoadMonitor } from '../runtime/system-load-monitor';
import { getRendererHeartbeatMonitor } from '../logging/renderer-heartbeat-monitor';
import { getEventLoopLagMonitor } from '../runtime/event-loop-lag-monitor';
import { installMainProcessStallProfiler } from '../runtime/main-process-stall-profiler';
import { getContextWorkerClient } from '../instance/context-worker-client';
import { getCodemem } from '../codemem';

const logger = getLogger('RuntimeDiagnostics');
/**
 * The stall monitor checks the main process this often. A stall is the time
 * since the previous check: a freeze starts after that check, so the stall is
 * never shorter than the freeze and at most one interval longer (LT-1415).
 */
const MAIN_PROCESS_MONITOR_INTERVAL_MS = 100;
/** Stalls from one second are logged: the freeze limit the restore live check measures against (LT-1415). */
const MAIN_PROCESS_STALL_LOG_THRESHOLD_MS = 1000;
/** Stalls from two seconds also stretch the watchdogs and reach the stall profiler. */
const MAIN_PROCESS_STALL_THRESHOLD_MS = 2000;
const POST_RESUME_GRACE_PERIOD_MS = 60_000;
const CPU_SAMPLE_INTERVAL_MS = 60_000;
const CPU_BUSY_THRESHOLD_CORES = 0.5;
const CPU_BUSY_SUSTAINED_SAMPLES = 5;
const CPU_WINDOW_SAMPLES = 15;
const MAX_TOOL_NAMES_PER_CHAT = 40;
const TOOL_SUMMARY_TOP_N = 20;

let runtimeDiagnosticsInstalled = false;

type ActivityValue = number | boolean;
export type CpuActivitySnapshot = Record<string, ActivityValue>;

interface CpuSample {
  at: number;
  cores: number;
  activity: CpuActivitySnapshot;
}

function safeRead<T>(read: () => T | undefined, fallback: T): T {
  try {
    return read() ?? fallback;
  } catch {
    return fallback;
  }
}

export interface MainProcessCpuSamplerOptions {
  cpuUsage?: () => NodeJS.CpuUsage;
  now?: () => number;
  intervalMs?: number;
  thresholdCores?: number;
  sustainedSamples?: number;
  windowSamples?: number;
  /** Cheap counters describing what Harness was doing during the last sample; called once per sample. */
  readActivity?: () => CpuActivitySnapshot;
  log?: Pick<typeof logger, 'info' | 'warn'>;
}

export interface MainProcessCpuSampler {
  stop(): void;
  /** Recent samples, oldest first. */
  samples(): readonly Readonly<CpuSample>[];
}

function roundCores(cores: number): number {
  return Math.round(cores * 100) / 100;
}

/**
 * Samples the main process's own CPU once a minute and warns, once per episode,
 * when it stays above `thresholdCores` for `sustainedSamples` consecutive
 * samples. Local log only.
 */
export function startMainProcessCpuSampler(options: MainProcessCpuSamplerOptions = {}): MainProcessCpuSampler {
  const cpuUsage = options.cpuUsage ?? (() => process.cpuUsage());
  const now = options.now ?? Date.now;
  const intervalMs = options.intervalMs ?? CPU_SAMPLE_INTERVAL_MS;
  const thresholdCores = options.thresholdCores ?? CPU_BUSY_THRESHOLD_CORES;
  const sustainedSamples = options.sustainedSamples ?? CPU_BUSY_SUSTAINED_SAMPLES;
  const windowSamples = Math.max(options.windowSamples ?? CPU_WINDOW_SAMPLES, sustainedSamples);
  const log = options.log ?? logger;

  const window: CpuSample[] = [];
  let lastUsage = cpuUsage();
  let lastAt = now();
  let consecutiveBusy = 0;
  let episode: { startedAt: number; lastBusyAt: number; peakCores: number } | null = null;

  const readActivity = (): CpuActivitySnapshot => {
    try {
      return options.readActivity?.() ?? {};
    } catch {
      return {};
    }
  };

  const tick = (): void => {
    const usage = cpuUsage();
    const at = now();
    const wallMs = at - lastAt;
    const cpuMicros = (usage.user - lastUsage.user) + (usage.system - lastUsage.system);
    lastUsage = usage;
    lastAt = at;
    const activity = readActivity();
    if (wallMs <= 0) return;

    const cores = cpuMicros / 1000 / wallMs;
    window.push({ at, cores, activity });
    if (window.length > windowSamples) window.shift();

    if (cores <= thresholdCores) {
      consecutiveBusy = 0;
      if (episode) {
        log.info('Main process CPU back to normal', {
          coresNow: roundCores(cores),
          peakCores: roundCores(episode.peakCores),
          busyForMinutes: Math.round((episode.lastBusyAt - episode.startedAt) / 60_000),
          thresholdCores,
        });
        episode = null;
      }
      return;
    }

    consecutiveBusy += 1;
    if (episode) {
      episode.peakCores = Math.max(episode.peakCores, cores);
      episode.lastBusyAt = at;
      return;
    }
    if (consecutiveBusy < sustainedSamples) return;

    const busy = window.slice(-sustainedSamples);
    const peak = busy.reduce((max, sample) => (sample.cores > max.cores ? sample : max));
    const averageCores = busy.reduce((sum, sample) => sum + sample.cores, 0) / busy.length;
    episode = { startedAt: busy[0].at - intervalMs, lastBusyAt: at, peakCores: peak.cores };
    log.warn('Main process CPU stayed high', {
      averageCores: roundCores(averageCores),
      peakCores: roundCores(peak.cores),
      minutes: Math.round((busy.length * intervalMs) / 60_000),
      thresholdCores,
      busiestMinuteActivity: peak.activity,
      latestActivity: activity,
    });
  };

  const timer = setInterval(tick, intervalMs);
  timer.unref();

  return {
    stop: () => clearInterval(timer),
    samples: () => window.map((sample) => ({ ...sample })),
  };
}

/** The parts of InstanceManager runtime diagnostics reads. */
export interface RuntimeDiagnosticsInstanceSource {
  getAllInstances(): readonly { status: string }[];
  getProviderEventBusMetrics(): { emitted: number };
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

interface ToolUseEnvelopeLike {
  instanceId?: string;
  event?: {
    kind?: string;
    toolName?: string;
    toolUseId?: string;
    messageType?: string;
    metadata?: Record<string, unknown>;
  };
}

/**
 * A tool call arrives in one of two shapes: a `tool_use` event (ACP adapters) or an
 * `output` event whose message type is `tool_use` (Claude, Codex and the other CLI
 * adapters, which send no separate event). ACP sends both under one id.
 */
function toolCallOf(event: ToolUseEnvelopeLike['event']): { name: string; id?: string } | null {
  if (event?.kind === 'tool_use') {
    return event.toolName ? { name: event.toolName, id: event.toolUseId } : null;
  }
  if (event?.kind === 'output' && event.messageType === 'tool_use') {
    const name = event.metadata?.['name'];
    const id = event.metadata?.['id'] ?? event.metadata?.['toolCallId'];
    if (typeof name !== 'string' || !name) return null;
    return { name, id: typeof id === 'string' && id ? id : undefined };
  }
  return null;
}

interface ChatToolUsage {
  total: number;
  byName: Map<string, number>;
  seenToolUseIds: Set<string>;
}

const HELPER_TOOL_PATTERN = /^mcp__(.+?)__.+$/;

/**
 * Counts each chat's tool calls by name and logs a summary when the chat is
 * removed. Names and counts only; never arguments or results.
 */
export function installChatToolUsageLog(
  source: Pick<RuntimeDiagnosticsInstanceSource, 'on'>,
  log: Pick<typeof logger, 'info'> = logger,
): void {
  const usageByChat = new Map<string, ChatToolUsage>();

  source.on('provider:normalized-event', ((envelope: ToolUseEnvelopeLike) => {
    const call = toolCallOf(envelope?.event);
    if (!call || !envelope.instanceId) return;
    let usage = usageByChat.get(envelope.instanceId);
    if (!usage) {
      usage = { total: 0, byName: new Map<string, number>(), seenToolUseIds: new Set<string>() };
      usageByChat.set(envelope.instanceId, usage);
    }
    if (call.id) {
      if (usage.seenToolUseIds.has(call.id)) return;
      usage.seenToolUseIds.add(call.id);
    }
    usage.total += 1;
    const name = usage.byName.has(call.name) || usage.byName.size < MAX_TOOL_NAMES_PER_CHAT
      ? call.name
      : '(other)';
    usage.byName.set(name, (usage.byName.get(name) ?? 0) + 1);
  }) as (...args: unknown[]) => void);

  source.on('instance:removed', ((instanceId: string) => {
    const usage = usageByChat.get(instanceId);
    usageByChat.delete(instanceId);
    if (!usage) return;
    const helperServers: Record<string, number> = {};
    let helperToolCalls = 0;
    for (const [name, count] of usage.byName) {
      const server = HELPER_TOOL_PATTERN.exec(name)?.[1];
      if (!server) continue;
      helperToolCalls += count;
      helperServers[server] = (helperServers[server] ?? 0) + count;
    }
    const tools = Object.fromEntries(
      [...usage.byName].sort((a, b) => b[1] - a[1]).slice(0, TOOL_SUMMARY_TOP_N),
    );
    log.info('Chat tool use summary', {
      instanceId,
      toolCalls: usage.total,
      helperToolCalls,
      helperServers,
      tools,
    });
  }) as (...args: unknown[]) => void);
}

function roundMegabytes(bytes: number): number {
  return Math.round((bytes / (1024 * 1024)) * 10) / 10;
}

export interface MainProcessStallReportOptions {
  windowCount: () => number;
  /** Stalls of two seconds or more: they stretch the watchdogs and reach the stall profiler. */
  onLongStall: (stallMs: number) => void;
  memoryUsage?: () => NodeJS.MemoryUsage;
  log?: Pick<typeof logger, 'warn'>;
}

/**
 * Logs a main-process stall from one second. A one-to-two second stall is only
 * logged: it must not stretch the watchdogs, and kept profiles stay for the
 * longer freezes.
 */
export function reportMainProcessStall(stallMs: number, options: MainProcessStallReportOptions): void {
  if (stallMs < MAIN_PROCESS_STALL_LOG_THRESHOLD_MS) return;

  const memory = (options.memoryUsage ?? (() => process.memoryUsage()))();
  (options.log ?? logger).warn('Main process event loop stall detected', {
    stallMs,
    windowCount: options.windowCount(),
    rssMB: roundMegabytes(memory.rss),
    heapUsedMB: roundMegabytes(memory.heapUsed),
    heapTotalMB: roundMegabytes(memory.heapTotal),
    externalMB: roundMegabytes(memory.external),
    arrayBuffersMB: roundMegabytes(memory.arrayBuffers),
  });

  if (stallMs >= MAIN_PROCESS_STALL_THRESHOLD_MS) options.onLongStall(stallMs);
}

export interface MainProcessStallMonitorOptions extends MainProcessStallReportOptions {
  now?: () => number;
  /** True while the host sleeps or the screen is locked: the gap then is elapsed time, not a stall. */
  isSuspended: () => boolean;
}

export interface MainProcessStallMonitor {
  /** Starts measuring from now, so time spent asleep is not read as a stall. */
  resetClock: () => void;
  stop: () => void;
}

/**
 * Checks the main process every MAIN_PROCESS_MONITOR_INTERVAL_MS and reports
 * the time since the previous check as the stall. Measuring the check's
 * lateness instead reads up to one interval short, so a freeze just over a
 * second could go unlogged.
 */
export function startMainProcessStallMonitor(options: MainProcessStallMonitorOptions): MainProcessStallMonitor {
  // Monotonic, so a wall-clock correction is neither logged as a stall nor hides one.
  const now = options.now ?? (() => performance.now());
  let lastCheck = now();
  const timer = setInterval(() => {
    const at = now();
    const stallMs = Math.round(at - lastCheck);
    lastCheck = at;
    if (options.isSuspended()) return;
    reportMainProcessStall(stallMs, options);
  }, MAIN_PROCESS_MONITOR_INTERVAL_MS);
  timer.unref();
  return {
    resetClock: () => {
      lastCheck = now();
    },
    stop: () => clearInterval(timer),
  };
}

export function installRuntimeDiagnostics(instances?: RuntimeDiagnosticsInstanceSource): void {
  if (runtimeDiagnosticsInstalled) {
    return;
  }

  runtimeDiagnosticsInstalled = true;

  const priorReport = readPriorWatchdogReport(app.getPath('userData'));
  if (priorReport) {
    logger.warn('Prior run had a main-thread stall detected by watchdog', {
      stallDetectedAt: new Date(priorReport.stallDetectedAt).toISOString(),
      stalledForMs: priorReport.stalledForMs,
      appVersion: priorReport.appVersion,
      lastMetrics: priorReport.lastMetrics,
    });
  }

  app.on('child-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') {
      return;
    }

    const detailRecord = details as unknown as Record<string, unknown>;
    logger.error('Electron child process exited unexpectedly', undefined, {
      type: details.type,
      reason: details.reason,
      exitCode: details.exitCode,
      name: detailRecord['name'],
      serviceName: detailRecord['serviceName'],
    });
  });

  process.on('warning', (warning) => {
    logger.warn('Process warning emitted', {
      name: warning.name,
      message: warning.message,
      stack: warning.stack,
    });
  });

  let eventLoopStallsSinceCpuSample = 0;
  let lastProviderEventsEmitted = safeRead(() => instances?.getProviderEventBusMetrics().emitted, 0);
  startMainProcessCpuSampler({
    readActivity: () => {
      const providerEventsEmitted = safeRead(() => instances?.getProviderEventBusMetrics().emitted, 0);
      const lag = getEventLoopLagMonitor();
      const activity: CpuActivitySnapshot = {
        activeChats: safeRead(() => instances?.getAllInstances().filter((i) => i.status !== 'terminated').length, 0),
        providerEventsSinceLastSample: Math.max(0, providerEventsEmitted - lastProviderEventsEmitted),
        eventLoopStallsSinceLastSample: eventLoopStallsSinceCpuSample,
        eventLoopLagP95Ms: lag.isRunning ? Math.round(lag.snapshot().p95Ms) : 0,
        eventLoopLagMaxMs: lag.isRunning ? Math.round(lag.snapshot().maxMs) : 0,
        contextWorkerInFlight: safeRead(() => getContextWorkerClient().getMetrics().inFlight, 0),
        codeIndexWorkerInFlight: safeRead(() => getCodemem().indexWorkerGateway.getMetrics().inFlight, 0),
        windowCount: BrowserWindow.getAllWindows().length,
      };
      lastProviderEventsEmitted = providerEventsEmitted;
      eventLoopStallsSinceCpuSample = 0;
      return activity;
    },
  });
  if (instances) {
    installChatToolUsageLog(instances);
  }

  const stallProfiler = installMainProcessStallProfiler({
    outputDir: path.join(app.getPath('userData'), 'diagnostics', 'main-stall-profiles'),
  });

  // True between a suspend/lock-screen and the matching resume/unlock. While the
  // host is suspended the event loop is frozen, so the next (dark-)wake tick sees
  // the whole sleep as an apparent "stall" — that is elapsed wall-clock, not host
  // CPU starvation, and must not be warned on or fed into the watchdog load
  // monitor (which would scale process timeouts on phantom load).
  let systemSuspended = false;
  // Gaps while suspended are skipped, as StuckProcessDetector resets its own
  // timers on the same signal.
  const stallMonitor = startMainProcessStallMonitor({
    isSuspended: () => systemSuspended,
    windowCount: () => BrowserWindow.getAllWindows().length,
    onLongStall: (longStallMs) => {
      // Feed the stall into the load monitor so process watchdogs (stream-idle,
      // stuck detection, codex control RPCs) stretch their thresholds while the
      // host is demonstrably starved.
      getSystemLoadMonitor().reportEventLoopStall(longStallMs);
      eventLoopStallsSinceCpuSample += 1;
      stallProfiler.noteStall(longStallMs);
    },
  });
  const noteSystemSuspend = (source: 'suspend' | 'lock-screen'): void => {
    systemSuspended = true;
    logger.info('System power event observed', { source });
    getObservationIngestor().handleSystemSuspend();
    getSessionContinuityManagerIfInitialized()?.handleSystemSuspend();
    getHibernationManager().handleSystemSuspend();
    getPoolManager().handleSystemSuspend();
    getRendererHeartbeatMonitor().handleSystemSuspend();
  };
  const noteSystemResume = (source: 'resume' | 'unlock-screen'): void => {
    systemSuspended = false;
    stallMonitor.resetClock();
    logger.info('System resumed; deferring background timers', {
      source,
      graceMs: POST_RESUME_GRACE_PERIOD_MS,
    });
    getObservationIngestor().handleSystemResume(POST_RESUME_GRACE_PERIOD_MS);
    getSessionContinuityManagerIfInitialized()?.handleSystemResume(POST_RESUME_GRACE_PERIOD_MS);
    getHibernationManager().handleSystemResume(POST_RESUME_GRACE_PERIOD_MS);
    getPoolManager().handleSystemResume(POST_RESUME_GRACE_PERIOD_MS);
    getRendererHeartbeatMonitor().handleSystemResume();
  };

  powerMonitor.on('suspend', () => {
    noteSystemSuspend('suspend');
  });
  powerMonitor.on('resume', () => {
    noteSystemResume('resume');
  });
  powerMonitor.on('lock-screen', () => {
    noteSystemSuspend('lock-screen');
  });
  powerMonitor.on('unlock-screen', () => {
    noteSystemResume('unlock-screen');
  });
}
