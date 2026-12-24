import type { WorkerNodeCapabilities } from '../../shared/types/worker-node.types';

export interface QueueProcessorSample {
  /** Coordinator receive time, in milliseconds. Never compare clocks between computers. */
  at: number;
  intervalMs: number;
  percent: number;
  sustained: boolean;
}

interface ProcessorHistory {
  sampledAt: number;
  latest?: QueueProcessorSample;
}

/** One entry per registered computer. Only an incoming heartbeat can advance it. */
export class QueueProcessorSamples {
  private readonly history = new Map<string, ProcessorHistory>();

  forget(nodeId: string): void {
    this.history.delete(nodeId);
  }

  invalidate(nodeId: string): void {
    const history = this.history.get(nodeId);
    if (history) delete history.latest;
  }

  read(nodeId: string, now: number): QueueProcessorSample | undefined {
    const sample = this.history.get(nodeId)?.latest;
    if (!sample || now < sample.at || now - sample.at > 2 * sample.intervalMs) return undefined;
    return { ...sample };
  }

  record(nodeId: string, caps: WorkerNodeCapabilities, at: number, paused: boolean): void {
    const { processorSampleAt: sampledAt, heartbeatIntervalMs: intervalMs, cpuCores, busyCores } = caps;
    const previous = this.history.get(nodeId);
    // Older workers have no timing data. Keep them registered without guessing their cadence.
    if (sampledAt === undefined || !Number.isSafeInteger(sampledAt) || sampledAt < 0) {
      return this.invalidate(nodeId);
    }
    if (previous && sampledAt <= previous.sampledAt) return;

    const last = this.read(nodeId, at);
    const history: ProcessorHistory = { sampledAt };
    this.history.set(nodeId, history);
    if (paused || intervalMs === undefined || !Number.isSafeInteger(intervalMs) || intervalMs <= 0
      || !Number.isSafeInteger(cpuCores) || cpuCores <= 0 || busyCores === undefined
      || !Number.isFinite(busyCores) || busyCores < 0 || busyCores > cpuCores) return;

    const percent = (busyCores / cpuCores) * 100;
    const sustained = !!previous && !!last && last.at < at && last.intervalMs === intervalMs
      && sampledAt - previous.sampledAt <= 2 * intervalMs && last.percent >= 80 && percent >= 80;
    history.latest = { at, intervalMs, percent, sustained };
  }
}
