import { presentError } from '../../../../shared/present-error';
import type { OutputMessage } from '../../../../shared/types/instance.types';
import { isUnavailableModelText } from '../../../../shared/unavailable-model';
import { generateId } from '../../../../shared/utils/id-generator';
import { detectAuthFailureSignal } from '../../../instance/instance-auth-failure-detection';
import { redactSecrets } from '../../../security/secret-detector';
import { isProviderNotice } from '../../provider-notice';
import { isProviderAuthenticationError } from '../provider-authentication-error';
import { CodexAppServerRuntimeError, isCompactTurnRejection } from './app-server-runtime-errors';

/**
 * A usage limit, a provider notice and Codex's own compaction have their own owners (limit parking, the notice row,
 * the compaction boundary the window reads from the raw words); their raw line is left as it was.
 */
function hasOwnNotice(error: Error): boolean {
  return (error instanceof CodexAppServerRuntimeError && (error.quota !== undefined || error.kind === 'provider-limit'))
    || isProviderNotice(error.message)
    || isCompactTurnRejection(error);
}

function isSignedOut(error: Error): boolean {
  return isProviderAuthenticationError(error)
    || (error instanceof CodexAppServerRuntimeError && error.kind === 'authentication')
    || (error as { errorCode?: unknown }).errorCode === 'unauthorized'
    || detectAuthFailureSignal(error.message) !== null;
}

/**
 * The transcript row for a failed Codex turn: a plain sentence with the provider's own text (`codex_error_info`
 * and all) kept, secrets hidden, under Details, plus Copy error and Try again from the presenter's action.
 * The raw error still travels on the machine channel (`turn_error` and the rejected send).
 */
export function codexErrorOutput(error: Error): Pick<OutputMessage, 'id' | 'timestamp' | 'type' | 'content' | 'metadata'> {
  const base = { id: generateId(), timestamp: Date.now(), type: 'error' as const };
  if (hasOwnNotice(error)) return { ...base, content: `Codex error: ${error.message}` };
  const code = isSignedOut(error) ? 'auth' : isUnavailableModelText(error.message) ? 'model-unavailable' : undefined;
  const presentation = presentError(
    { ...(code ? { code } : {}), message: error.message },
    { provider: 'codex' },
  );
  presentation.rawDetail = redactSecrets(presentation.rawDetail);
  return {
    ...base,
    content: `${presentation.headline} ${presentation.whatToDo}`,
    metadata: { source: 'codex-turn-error', errorPresentation: presentation },
  };
}
