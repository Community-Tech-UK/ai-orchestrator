import { getNotificationService } from '../notifications/notification-service';
import type { LegacySweepSummary } from './tool-output-truncation';

const MB = 1024 * 1024;
const GB = 1024 * MB;

function describeSize(bytes: number): string {
  return bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / MB))} MB`;
}

/** Tells the user once, in plain words, that old saved tool outputs are being cleared. */
export function notifyLegacyToolOutputSweep(summary: LegacySweepSummary): void {
  const noun = summary.fileCount === 1 ? 'saved output' : 'saved outputs';
  getNotificationService().notify({
    kind: 'tool-output-cleared',
    title: 'Old saved outputs cleared',
    body: `Harness cleared ${summary.fileCount} ${noun} older than a week from the old output folder (${describeSize(summary.totalBytes)}).`,
    fingerprintFields: { summary },
  });
}
