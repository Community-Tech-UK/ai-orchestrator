import type { ToastService } from '../../services/toast.service';
import type { OutputMessage } from './instance.types';

/**
 * Surface model-change problems as toasts: these system messages are easy to miss in the transcript, and a silently
 * degraded model is the main reason a swap can look like it "didn't work". A closest-equivalent replacement stays a
 * transcript note.
 */
export function showModelNoticeToast(
  toast: ToastService,
  instanceId: string,
  message: OutputMessage,
  openSession: (instanceId: string) => void,
): void {
  const kind = message.type === 'system' ? message.metadata?.['kind'] : undefined;
  const action = { label: 'Show session', run: () => openSession(instanceId) };
  if (kind === 'model-selection-degraded' && message.metadata?.['fallbackKind'] !== 'equivalent') {
    // One notice per unavailable model, not per session: a run that starts many sessions on the same stale model
    // folds into a single toast. Once the saved settings were moved to the fallback it is news, not an error, and
    // sessions that started alongside (and changed nothing) only add to its count rather than replace what it says.
    const key = `model-unavailable:${String(message.metadata?.['provider'])}:${String(message.metadata?.['requestedModel'])}`;
    const shown = toast.toasts().find(existing => existing.key === key);
    if (!message.metadata?.['savedSettingsUpdated'] && shown?.type === 'warning') {
      toast.show(shown.text, shown.type, { key, action });
    } else {
      toast.show(message.content, message.metadata?.['savedSettingsUpdated'] ? 'warning' : 'error', { key, action });
    }
  } else if (kind === 'pending-model-change-failed') {
    toast.show(message.content, 'error', { key: `model-change:${instanceId}`, action });
  }
}
